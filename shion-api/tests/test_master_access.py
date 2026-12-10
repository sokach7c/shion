"""Master listener: HTTPS redirects, TLS switching and portal classification."""

import asyncio
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

from starlette.requests import HTTPConnection

import run
from app.api.v1 import (
    deps,
)
from app.common.errors import Conflict
from app.core import listener as listener_module
from app.core.listener import Listener, ListenerState
from app.schemas.persistent_settings import AccessSetting
from app.schemas.system_settings import AccessSettings
from app.services.system import access


class AccessTests(IsolatedAsyncioTestCase):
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
                    "operation_id": "1",
                    "desired": {"subscription_url": "", "public_url": "http://new.example", "https_enabled": False},
                }
                persist = AsyncMock(side_effect=[RuntimeError("db offline"), None] if fail else None)
                with patch.object(access, "persist", persist):
                    result = await access.apply(state, intent, {})
                self.assertEqual(result["status"], "failed" if fail else "applied")
                self.assertEqual(listener.public_url, "http://old.example" if fail else "http://new.example")
                self.assertFalse(listener.switching)
                listener.replace.assert_not_awaited()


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

    async def test_single_port_access_change_keeps_listener_alive(self):
        await self.listener.start()
        active = self.listener.active
        state = access.AccessState(None, self.listener)
        with (
            patch.object(access, "stored", return_value=AccessSetting().model_dump()),
            patch.object(access, "persist", new_callable=AsyncMock),
            patch.object(access, "new_id", side_effect=["1", "2"]),
            patch.object(self.listener, "replace", new_callable=AsyncMock) as replace,
        ):
            _, intent, tls = await access.prepare(state, AccessSettings(public_url="http://new.example"), None)
            self.assertTrue(self.listener.switching)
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
