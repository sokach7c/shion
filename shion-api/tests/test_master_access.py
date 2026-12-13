"""Master listener: HTTPS redirects, TLS switching and portal classification."""

import asyncio
import ssl
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

import uvicorn
from starlette.requests import HTTPConnection
from starlette.responses import PlainTextResponse
from support import SQLiteCase
from uvicorn.server import ServerState

import run
from app import lifecycle
from app.api.v1 import (
    deps,
)
from app.common.errors import Conflict, Invalid
from app.core import listener as listener_module
from app.core.listener import Listener, ListenerState, OriginProtocol
from app.schemas.certificates import CreateSelfSigned
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.schemas.system_settings import AccessSettings
from app.services.certificates import issuer
from app.services.certificates import service as certificates
from app.services.system import access


class AccessTests(IsolatedAsyncioTestCase):
    async def test_shutdown_drains_before_dependencies_and_continues_on_failure(self):
        state = Mock()
        state.releases.task = None
        closed = []

        async def drain():
            self.assertTrue(state.listener.closing)
            await asyncio.sleep(0)
            closed.append("listener")

        state.listener.close = drain
        state.scheduler.close = AsyncMock(side_effect=lambda: closed.append("scheduler"))
        state.tasks.close = AsyncMock(side_effect=lambda: closed.append("tasks"))
        state.transport.stop = AsyncMock(side_effect=lambda: closed.append("transport"))
        with (
            patch.object(lifecycle.backup_service, "close", side_effect=RuntimeError("backup")),
            patch.object(lifecycle.clash_service, "stop", side_effect=lambda state: closed.append("clash")),
            patch.object(lifecycle.metrics_service, "close", side_effect=lambda state: closed.append("metrics")),
            self.assertRaisesRegex(RuntimeError, "backup"),
        ):
            await lifecycle.close_resources(state)
        self.assertEqual(closed, ["listener", "scheduler", "tasks", "transport", "clash", "metrics"])

    async def test_origin_never_uses_host_fallback(self):
        connection = HTTPConnection({"type": "http", "headers": [(b"host", b"attacker.example")]})
        with patch.object(deps, "get_database", return_value=None), patch.object(deps, "public_url", return_value=""):
            with self.assertRaises(Conflict) as error:
                await deps.origin(connection)
            self.assertEqual(error.exception.code, "public_url_required")
        with (
            patch.object(deps, "get_database", return_value=None),
            patch.object(deps, "public_url", return_value="https://trusted.example"),
        ):
            self.assertEqual(await deps.origin(connection), "https://trusted.example")

    async def test_health_endpoint_is_loopback_only_and_external_gets_404(self):
        cfg = Mock()
        cfg.server.listen, cfg.server.port = "127.0.0.1", 29880
        listener = ListenerState(cfg)
        listener.app = AsyncMock()
        external_scope = {
            "type": "http",
            "method": "GET",
            "path": "/_shion_health",
            "headers": [(b"host", b"trusted.example:29880")],
            "client": ("203.0.113.5", 12345),
        }
        send = AsyncMock()
        await listener.dispatch(False, external_scope, AsyncMock(), send)
        self.assertEqual(send.await_args_list[0].args[0]["status"], 404)
        listener.closing = True
        await listener.dispatch(False, {**external_scope, "path": "/login"}, AsyncMock(), send)
        listener.app.assert_not_awaited()

        local_scope = {
            "type": "http",
            "method": "GET",
            "path": "/_shion_health",
            "headers": [(b"host", b"localhost")],
            "client": ("127.0.0.1", 12345),
        }
        await listener.dispatch(False, local_scope, AsyncMock(), AsyncMock())
        listener.app.assert_awaited_once()
        self.assertTrue(local_scope["shion.local_health"])

    async def test_stale_intent_cannot_reapply_after_import(self):
        listener = SimpleNamespace(lock=asyncio.Lock(), switching=True, changed=asyncio.Event())
        state = access.AccessState(None, listener)
        current = AccessSetting(public_url="http://new.example", revision="2").model_dump()
        with patch.object(access, "stored", return_value=current), patch.object(access, "persist") as persist:
            value = await access.apply(state, {"operation_id": "1", "revision": "1"}, {})
        self.assertEqual(value, current)
        persist.assert_not_called()
        self.assertFalse(listener.switching)

    async def test_http_public_url_update_and_persistence_rollback_never_restart(self):
        for fail in (False, True):
            with self.subTest(fail=fail):
                listener = SimpleNamespace(
                    lock=asyncio.Lock(),
                    tls_map={},
                    subscription_url="",
                    verify=AsyncMock(),
                    public_url="http://old.example",
                    closing=False,
                    switching=True,
                    changed=asyncio.Event(),
                    replace=AsyncMock(),
                )
                state = access.AccessState(None, listener)
                intent = {
                    "status": "pending",
                    "revision": "2",
                    "operation_id": "1",
                    "desired": {"subscription_url": "", "public_url": "http://new.example", "https_enabled": False},
                }
                persist = AsyncMock(side_effect=[RuntimeError("db offline"), None] if fail else None)
                with patch.object(access, "persist", persist), patch.object(access, "stored", return_value=intent):
                    result = await access.apply(state, intent, {})
                self.assertEqual(result["status"], "failed" if fail else "applied")
                self.assertEqual(listener.public_url, "http://old.example" if fail else "http://new.example")
                self.assertFalse(listener.switching)
                listener.replace.assert_not_awaited()


class TLSRecoveryTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(data_dir=str(self.db.data_dir)),
        )
        self.state = lifecycle.build_resources(config, self.db)
        self.addAsyncCleanup(lifecycle.close_resources, self.state)
        self.listener = self.state.listener
        self.listener.app = PlainTextResponse("ready")

    async def open_tls(self):
        listener = await self.listener.open(0, secure_port=True)
        self.listener.active = (listener,)
        self.listener.config.server.port = listener.socket.getsockname()[1]
        await self.listener.verify()

    async def test_expired_master_and_subscription_recover_and_renew_independently(self):
        certs = self.state.certificates
        with patch.object(issuer, "datetime") as clock:
            clock.now.return_value = datetime.now(UTC) - timedelta(days=60)
            ids = []
            for host in ("panel.example", "sub.example"):
                data = CreateSelfSigned(name=host, domains=[host], validity_days=30, issue_now=False)
                cid = (await certificates.local(certs, data))["id"]
                await certificates.run_issue(certs, {"certificate_id": cid})
                ids.append(cid)
            config = AccessSetting(
                public_url="https://panel.example",
                https_enabled=True,
                certificate_id=ids[0],
                subscription_enabled=True,
                subscription_url="https://sub.example",
                subscription_certificate_id=ids[1],
            ).model_dump()
            await access.materials(certs, config)
            await access.persist(self.db, config)
        await lifecycle.start_resources(self.state)
        self.assertTrue(self.state.scheduler.running)
        self.assertEqual(set(self.listener.tls_map), {"panel.example"})
        self.assertTrue(self.listener.tls_map["panel.example"].expired)
        self.assertEqual(self.listener.subscription_url, "https://sub.example")
        self.assertEqual(
            self.listener.select_context(Mock(), "sub.example", None), ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME
        )
        await self.open_tls()
        with self.assertRaises(Invalid):
            await access.prepare(
                self.state.access,
                AccessSettings(public_url="https://panel.example", https_enabled=True, certificate_id=ids[0]),
                None,
            )
        with self.assertRaises(Conflict):
            await issuer.material(certs, ids[0], "https://wrong.example", allow_expired=True)
        await certificates.run_issue(certs, {"certificate_id": ids[0]})
        self.assertFalse(self.listener.tls_map["panel.example"].expired)
        self.assertNotIn("sub.example", self.listener.tls_map)
        await certificates.run_issue(certs, {"certificate_id": ids[1]})
        self.assertEqual(set(self.listener.tls_map), {"panel.example", "sub.example"})
        await self.listener.verify()

    async def test_ip_san_handshake_without_sni_only_for_single_ip_origin(self):
        certs = self.state.certificates
        data = CreateSelfSigned(name="local-ip", ip_addresses=["127.0.0.1"], domains=["panel.example"], issue_now=False)
        cid = (await certificates.local(certs, data))["id"]
        await certificates.run_issue(certs, {"certificate_id": cid})
        self.listener.public_url = "https://127.0.0.1"
        _, material = await issuer.material(certs, cid, self.listener.public_url)
        self.listener.tls_map = {material.hostname: material}
        await self.open_tls()
        connection = SimpleNamespace()
        self.assertIsNone(self.listener.select_context(connection, None, None))
        self.assertEqual(connection.shion_hostname, "127.0.0.1")
        self.listener.subscription_url = "https://other.example"
        self.assertEqual(self.listener.select_context(Mock(), None, None), ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME)
        self.listener.subscription_url = ""
        self.listener.public_url = "https://panel.example"
        _, material = await issuer.material(certs, cid, self.listener.public_url)
        self.listener.tls_map = {material.hostname: material}
        self.assertEqual(self.listener.select_context(Mock(), None, None), ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME)
        with self.assertRaises(Conflict):
            await issuer.material(certs, cid, "https://127.0.0.2")


class HeaderDeadlineTests(IsolatedAsyncioTestCase):
    def setUp(self):
        config = uvicorn.Config(PlainTextResponse("ok"), log_config=None, access_log=False)
        self.protocol = OriginProtocol(config, ServerState(), {})
        self.transport = Mock(spec=asyncio.Transport)
        self.transport.get_extra_info.return_value = None
        self.transport.is_closing.return_value = False
        self.addCleanup(self.protocol.connection_lost, None)

    async def test_partial_headers_do_not_extend_deadline(self):
        with patch.object(listener_module, "HEADER_TIMEOUT", 0.01):
            self.protocol.connection_made(self.transport)
            timer = self.protocol.header_timer
            self.protocol.data_received(b"GET / HTTP/1.1\r\nHo")
            self.protocol.data_received(b"st: example")
            self.assertIs(self.protocol.header_timer, timer)
            await asyncio.sleep(0.03)
            self.transport.close.assert_called_once()

    async def test_completed_headers_cancel_timer_and_keepalive_rearms(self):
        self.protocol.connection_made(self.transport)
        for _ in range(2):
            timer = self.protocol.header_timer
            assert timer is not None
            self.protocol.data_received(b"GET / HTTP/1.1\r\nHost: example\r\n\r\n")
            self.assertTrue(timer.cancelled())
            self.assertIsNone(self.protocol.header_timer)
            await asyncio.gather(*self.protocol.tasks)
        self.assertIsNotNone(self.protocol.header_timer)
        self.transport.close.assert_not_called()

    async def test_upgrade_cancels_header_deadline(self):
        self.protocol.connection_made(self.transport)
        timer = self.protocol.header_timer
        assert timer is not None
        with patch.object(self.protocol, "handle_websocket_upgrade") as upgrade:
            self.protocol.data_received(
                b"GET / HTTP/1.1\r\nHost: example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
            )
        upgrade.assert_called_once()
        self.assertTrue(timer.cancelled())
        self.assertIsNone(self.protocol.header_timer)


class ListenerTests(IsolatedAsyncioTestCase):
    def setUp(self):
        cfg = Mock()
        cfg.server.listen, cfg.server.port = "127.0.0.1", 29880
        self.listener = ListenerState(cfg)
        self.listener.app = Mock()
        self.listener.public_url = "http://example.com"
        self.open = AsyncMock(
            side_effect=lambda *args, **kwargs: Listener(Mock(), asyncio.create_task(asyncio.Event().wait()), Mock())
        )
        self.listener.open = self.open
        self.probe = self.enterContext(patch.object(listener_module, "probe", new_callable=AsyncMock))
        self.running = []

    async def asyncTearDown(self):
        for task in self.running + [entry.task for entry in self.listener.active]:
            task.cancel()
        await asyncio.gather(*self.running, *(entry.task for entry in self.listener.active), return_exceptions=True)

    async def test_http_only_binds_and_probes_one_port(self):
        await self.listener.start()
        self.open.assert_awaited_once_with(29880, secure_port=False)
        self.probe.assert_awaited_once_with("127.0.0.1", 29880)
        self.assertEqual(len(self.listener.active), 1)
        self.assertEqual(self.listener.expected_count, 1)
        self.assertFalse(hasattr(self.listener, "health_manifest"))

    async def test_tls_reuses_single_port_and_probes_tls(self):
        self.listener.tls_map = {"example.com": Mock()}
        self.listener.public_url = "https://example.com:29880"
        await self.listener.start()
        self.open.assert_awaited_once_with(29880, secure_port=True)
        self.probe.assert_awaited_once_with("127.0.0.1", 29880, self.listener.tls_map["example.com"])
        self.assertEqual(len(self.listener.active), 1)
        self.assertEqual(self.listener.expected_count, 1)

    async def test_only_startup_isolates_invalid_subscription_tls_handshake(self):
        self.listener.public_url = "https://panel.example"
        self.listener.subscription_url = "https://sub.example"
        self.listener.tls_map = {"panel.example": Mock(), "sub.example": Mock()}
        self.probe.side_effect = [None, ssl.SSLCertVerificationError(), None, ssl.SSLCertVerificationError()]
        with self.assertRaises(ssl.SSLCertVerificationError):
            await self.listener.verify()
        await self.listener.start()
        self.assertEqual(set(self.listener.tls_map), {"panel.example"})
        self.open.assert_awaited_once_with(29880, secure_port=True)

    async def test_single_port_access_change_keeps_listener_alive(self):
        await self.listener.start()
        active = self.listener.active
        state = access.AccessState(None, self.listener)
        with (
            patch.object(access, "stored", return_value=AccessSetting().model_dump()) as stored,
            patch.object(access, "persist", new_callable=AsyncMock),
            patch.object(access, "new_id", side_effect=["1", "2"]),
            patch.object(self.listener, "replace", new_callable=AsyncMock) as replace,
        ):
            _, intent, tls = await access.prepare(state, AccessSettings(public_url="http://new.example"), None)
            self.assertTrue(self.listener.switching)
            stored.return_value = intent
            await access.apply(state, intent, tls)
        self.assertFalse(self.listener.switching)
        self.assertIs(self.listener.active, active)
        self.assertEqual(self.listener.public_url, "http://new.example")
        replace.assert_not_awaited()

    async def test_event_wait_stops_on_signal_without_cancelling_server(self):
        await self.listener.start()
        stop = asyncio.Event()
        wait = asyncio.create_task(run.wait_for_exit(self.listener, stop))
        self.running.append(wait)
        await asyncio.sleep(0)
        stop.set()
        await asyncio.wait_for(wait, 1)
        self.assertFalse(self.listener.active[0].task.done())

    async def test_event_wait_reports_unexpected_listener_exit(self):
        await self.listener.start()
        wait = asyncio.create_task(run.wait_for_exit(self.listener, asyncio.Event()))
        self.running.append(wait)
        await asyncio.sleep(0)
        # Normal but unexpected server exit must still fail the process supervisor.
        task = asyncio.create_task(asyncio.sleep(0))
        self.running.append(self.listener.active[0].task)
        self.listener.active = (Listener(Mock(), task, Mock()),)
        self.listener.changed.set()
        with self.assertRaisesRegex(RuntimeError, "监听意外退出"):
            await asyncio.wait_for(wait, 1)

    async def test_event_wait_follows_listener_replacement(self):
        await self.listener.start()
        stop = asyncio.Event()
        wait = asyncio.create_task(run.wait_for_exit(self.listener, stop))
        self.running.append(wait)
        await asyncio.sleep(0)
        self.listener.switching = True
        self.listener.changed.set()
        previous = self.listener.active[0].task
        previous.cancel()
        self.running.append(previous)
        self.listener.active = ()
        await asyncio.sleep(0)
        self.assertFalse(wait.done())
        await self.listener.start()
        self.listener.switching = False
        self.listener.changed.set()
        await asyncio.sleep(0)
        self.assertFalse(wait.done())
        stop.set()
        await asyncio.wait_for(wait, 1)
