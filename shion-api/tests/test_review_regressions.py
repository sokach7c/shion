"""Security and concurrency regressions from the API review; all storage is temporary."""

import asyncio
import threading
import time
from collections import deque
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI
from sqlalchemy import select
from support import SQLiteCase

from app import main
from app.api import static
from app.api.exceptions import register_exception_handlers
from app.api.v1 import clash, deps, my_subscription
from app.api.v1.system_settings import AccessResponse
from app.common.errors import Conflict, Invalid, NotFound, RateLimited
from app.core import safe_fetch, vault
from app.models import AuthSession, Client, ClientFakeSite, ClientRuntime, Log, Setting, User
from app.schemas.config import AppConfig
from app.schemas.fake_sites import Operation, SiteEntry
from app.schemas.shared_files import SharedFileCreate
from app.services.clash.builder.defaults import default_template_config
from app.services.clash.service import ClashState
from app.services.fleet import fake_sites as sites
from app.services.fleet.transport import TransportState
from app.services.identity import auth as auth_service
from app.services.identity.security import LoginBucket, SecurityState
from app.services.subscription import shared_files as shared
from app.services.system import access


class AuditRegressionTests(SQLiteCase):
    async def test_authentication_precedes_audit_and_records_real_actor(self):
        config = AppConfig.model_validate({"auth": {"secret_key": "audit-regression-" * 4}})
        security = SecurityState(self.db)
        auth = auth_service.AuthState(config.auth, self.db, security, Mock())
        app = FastAPI()
        app.state.resources = SimpleNamespace(database=self.db, auth=auth)
        app.include_router(clash.router, prefix="/api/v1")
        app.include_router(my_subscription.router, prefix="/api/v1")
        app.dependency_overrides[deps.clash_state] = lambda: ClashState(self.db)
        app.dependency_overrides[deps.subscription_resources] = lambda: Mock()
        register_exception_handlers(app)
        token = "ss1_" + "a" * 43
        async with self.db.session(write=True) as session:
            session.add(User(id="100", username="review-admin", password_hash="unused", role="admin", builtin=True))
            session.add(AuthSession(token=token, user_id="100", scope="console", expires_at=int(time.time()) + 600))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            paths = ("/api/v1/clash/templates", "/api/v1/my/subscription/reset-link")
            for path in paths:
                response = await client.post(
                    path,
                    json={"name": "review", "config": default_template_config("minimal")}
                    if path.endswith("templates")
                    else None,
                )
                self.assertIn(response.status_code, (401, 403), response.text)
            async with self.db.session() as session:
                self.assertEqual(list(await session.scalars(select(Log))), [])
            client.cookies.set("shion_session", token)
            client.headers.update({"X-Shion-Request": "1", "X-CSRF-Token": auth_service.csrf_token(auth, token)})
            with patch.object(my_subscription._subscription_personal, "ensure_link", new_callable=AsyncMock):
                for path in paths:
                    response = await client.post(
                        path,
                        json={"name": "review", "config": default_template_config("minimal")}
                        if path.endswith("templates")
                        else None,
                    )
                    self.assertIn(response.status_code, (200, 201), response.text)
            async with self.db.session() as session:
                logs = list(await session.scalars(select(Log)))
                self.assertEqual(len(logs), 2)
                self.assertTrue(all(row.actor_id == "100" and row.actor_name == "review-admin" for row in logs))

    async def test_read_session_cannot_persist_mutations(self):
        await self.seed_setting()
        async with self.db.session() as session:
            row = await session.scalar(select(Setting).where(Setting.key == "test"))
            assert row is not None
            row.value = {"count": 99}
            session.add(Setting(key="must-rollback", value={}))
            await session.flush()  # Even accidental explicit writes cannot commit.
        async with self.db.session() as session:
            row = await session.scalar(select(Setting).where(Setting.key == "test"))
            assert row is not None
            self.assertEqual(row.value, {"count": 0})
            self.assertIsNone(await session.scalar(select(Setting).where(Setting.key == "must-rollback")))

    async def test_shared_file_misses_and_not_modified_do_not_acquire_writer(self):
        row = await shared.create_file(self.db, SharedFileCreate(path="a.txt", content="hello"))
        with patch.object(self.db, "sqlite_writer", wraps=self.db.sqlite_writer) as writer:
            with self.assertRaises(NotFound):
                await shared.public_delivery(self.db, "missing", "", head=False)
            cached = await shared.public_delivery(self.db, "a.txt", f'"{row["content_sha256"]}"', head=False)
            self.assertTrue(cached.not_modified)
            writer.assert_not_called()
            delivered = await shared.public_delivery(self.db, "a.txt", "", head=False)
            self.assertEqual(delivered.content, b"hello")
            writer.assert_called_once()

    async def test_site_archive_does_not_hold_writer(self):
        async with self.db.session(write=True) as session:
            session.add(
                Client(id="1", name="site", token_hash="a" * 64, token_ciphertext="test", runtime=ClientRuntime())
            )
        state: Any = SimpleNamespace(
            db=self.db, xray=Mock(), repo_lock=asyncio.Lock(), tasks=Mock(), certificates=Mock()
        )
        state.tasks.enqueue_in_session = AsyncMock(return_value="999")
        started, released = threading.Event(), threading.Event()

        def build(*args):
            started.set()
            if not released.wait(5):
                raise TimeoutError("test did not release archive builder")
            return {"digest": "a" * 64}

        with (
            patch.object(sites, "public_url", return_value="https://example.com"),
            patch.object(sites.xray_service, "lock", return_value=asyncio.Lock()),
            patch.object(sites.repository, "get", return_value=SiteEntry(id="blog", name="Blog", dir="blog")),
            patch.object(sites.storage, "build", side_effect=build),
        ):
            task = asyncio.create_task(sites.enqueue(state, "1", Operation(action="deploy", site_id="blog")))
            try:
                self.assertTrue(await asyncio.to_thread(started.wait, 5))
                async with asyncio.timeout(1), self.db.session(write=True) as session:
                    session.add(Setting(key="independent-write", value={}))
            finally:
                released.set()
            self.assertEqual(await task, "999")
        state.tasks.enqueue_in_session.assert_awaited_once()

    async def test_site_enqueue_rejects_binding_changed_during_packaging(self):
        async with self.db.session(write=True) as session:
            session.add(
                Client(id="1", name="site", token_hash="a" * 64, token_ciphertext="test", runtime=ClientRuntime())
            )
        state: Any = SimpleNamespace(
            db=self.db, xray=Mock(), repo_lock=asyncio.Lock(), tasks=Mock(), certificates=Mock()
        )
        state.tasks.enqueue_in_session = AsyncMock()
        loop = asyncio.get_running_loop()

        async def concurrent_change():
            async with self.db.session(write=True) as session:
                session.add(ClientFakeSite(client_id="1", status="failed", result={}))

        def build(*args):
            asyncio.run_coroutine_threadsafe(concurrent_change(), loop).result(timeout=2)
            return {"digest": "a" * 64}

        with (
            patch.object(sites, "public_url", return_value="https://example.com"),
            patch.object(sites.xray_service, "lock", return_value=asyncio.Lock()),
            patch.object(sites.repository, "get", return_value=SiteEntry(id="blog", name="Blog", dir="blog")),
            patch.object(sites.storage, "build", side_effect=build),
            self.assertRaises(Conflict),
        ):
            await sites.enqueue(state, "1", Operation(action="deploy", site_id="blog"))
        state.tasks.enqueue_in_session.assert_not_awaited()


class FetchRegressionTests(IsolatedAsyncioTestCase):
    async def test_post_tries_another_ip_only_when_connection_fails(self):
        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8", "1.1.1.1"]),
            patch.object(
                httpx.AsyncClient,
                "send",
                side_effect=[httpx.ConnectError("offline"), httpx.Response(200, json={"ok": True})],
            ) as send,
        ):
            self.assertEqual(await safe_fetch.post_json("https://example.com", {}), {"ok": True})
            self.assertEqual([str(call.args[0].url.host) for call in send.call_args_list], ["8.8.8.8", "1.1.1.1"])
        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8", "1.1.1.1"]),
            patch.object(httpx.AsyncClient, "send", side_effect=httpx.ReadError("response lost")) as send,
            self.assertRaises(safe_fetch.FetchError),
        ):
            await safe_fetch.post_json("https://example.com", {})
        send.assert_awaited_once()

    async def test_redirect_credentials_are_retained_same_origin_and_stripped_cross_origin(self):
        seen = []

        async def send(request, **kwargs):
            seen.append(request.headers)
            return (
                httpx.Response(302, headers={"location": "/next"})
                if len(seen) == 1
                else httpx.Response(302, headers={"location": "https://other.example/final"})
                if len(seen) == 2
                else httpx.Response(200, content=b"ok")
            )

        headers = {
            "Authorization": "secret",
            "cOoKiE": "secret",
            "Proxy-Authorization": "secret",
            "X-API-Key": "secret",
        }
        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8"]),
            patch.object(httpx.AsyncClient, "send", side_effect=send),
        ):
            result = await safe_fetch.request_bytes("https://example.com/start", limit=100, headers=headers)
        self.assertEqual(result.body, b"ok")
        for name in headers:
            self.assertIn(name, seen[1])
            self.assertNotIn(name, seen[2])
        self.assertEqual(headers["Authorization"], "secret")


class BoundaryTests(IsolatedAsyncioTestCase):
    async def test_docs_are_not_published_but_schema_is_available_offline(self):
        config = AppConfig.model_validate({"auth": {"secret_key": "docs-regression-" * 4}})
        with patch.object(main, "setup_logger"), patch.object(main, "configure"):
            app = main.create_app(config)
        self.assertTrue(app.openapi()["paths"])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for path in ("/docs", "/redoc", "/openapi.json"):
                self.assertEqual((await client.get(path)).status_code, 404)

    async def test_portal_token_login_does_not_require_spa_files(self):
        app = FastAPI()
        static.mount_portal(app)
        auth = SimpleNamespace(security=Mock())
        with (
            patch.object(static, "get_auth_state", return_value=auth),
            patch.object(static, "enter", return_value=("session", "2030-01-01T00:00:00+00:00")),
            patch.object(
                static, "frontend_index", return_value=SimpleNamespace(is_file=lambda: False, parent=Path("/tmp"))
            ),
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.get("/portal/?token=credential")
        self.assertEqual(response.status_code, 303)
        self.assertIn("shion_portal_http_session=session", response.headers["set-cookie"])
        auth.security.external.assert_called_once()

    async def test_console_html_has_csp_and_documentation_never_falls_back_to_spa(self):
        with TemporaryDirectory() as directory:
            index = Path(directory).resolve() / "index.html"
            index.write_text("<html>console</html>")
            app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
            register_exception_handlers(app)
            with patch.object(static, "frontend_index", return_value=index):
                static.mount_frontend(app)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.get("/dashboard")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["content-security-policy"], "frame-ancestors 'none'")
                for path in ("/docs", "/redoc", "/openapi.json"):
                    self.assertEqual((await client.get(path)).status_code, 404)

    async def test_response_send_failure_still_launches_listener_switch(self):
        response = AccessResponse({}, Mock(), {}, {})
        with patch.object(access, "launch", new_callable=AsyncMock) as launch:
            with self.assertRaises(OSError):
                await response({"type": "http"}, AsyncMock(), AsyncMock(side_effect=OSError("disconnected")))
        launch.assert_awaited_once()

    async def test_push_rejects_mixed_encryption_headers_before_auth(self):
        transport = object.__new__(TransportState)
        request = SimpleNamespace(headers={"x-key-exchange": "", "x-encrypted": "1"})
        with self.assertRaises(Invalid) as caught:
            await transport.report(request, "heartbeat")
        self.assertEqual(caught.exception.status_code, 400)

    async def test_disconnect_waits_for_pull_channel_lock(self):
        with patch.object(vault, "_root", "transport-regression-" * 4):
            state = TransportState(Mock())
        lock = asyncio.Lock()
        state.http_locks["1"] = lock
        cached = Mock()
        state.pull_channels["1"] = cached
        with patch("app.services.fleet.transport._clients_service.mark_offline"):
            async with lock:
                task = asyncio.create_task(state.disconnect("1"))
                await asyncio.sleep(0)
                self.assertFalse(task.done())
                self.assertIs(state.pull_channels["1"], cached)
            await task
        self.assertNotIn("1", state.pull_channels)


class LimiterRegressionTests(TestCase):
    def test_login_capacity_evicts_oldest_unblocked_bucket_and_preserves_active(self):
        state = SecurityState(Mock())
        now = time.monotonic()
        blocked = LoginBucket(failures=deque([now]), blocked_until=now + 900)
        pending = LoginBucket(pending=1)
        state.login_buckets["blocked"] = blocked
        state.login_buckets["pending"] = pending
        for index in range(9998):
            state.login_buckets[f"old:{index}"] = LoginBucket(failures=deque([now]))
        state.login_entries = 10000
        state.last_cleanup = now
        attempt = state.begin_login("192.0.2.1", "new-user")
        self.assertIsNotNone(attempt)
        self.assertIs(state.login_buckets["blocked"], blocked)
        self.assertIs(state.login_buckets["pending"], pending)
        self.assertNotIn("old:0", state.login_buckets)
        state.finish_login(attempt, "success")
        self.assertEqual(state.login_entries, sum(len(b.failures) + b.pending for b in state.login_buckets.values()))

    def test_external_capacity_preserves_blocked_keys_but_accepts_new_source(self):
        state = SecurityState(Mock())
        now = time.monotonic()
        state.hits["blocked"] = deque([now] * state.config.external_link_requests)
        for index in range(9999):
            state.hits[f"old:{index}"] = deque([now])
        state.hit_entries = sum(map(len, state.hits.values()))
        state.external("192.0.2.1", "short", "new-token")
        self.assertIn("blocked", state.hits)
        self.assertNotIn("old:0", state.hits)
        self.assertEqual(state.hit_entries, sum(map(len, state.hits.values())))
        with self.assertRaises(RateLimited):
            state._hit("blocked", state.config.external_link_requests, now)
