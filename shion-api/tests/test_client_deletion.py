"""Client and user deletion: guards, cascades and rollback."""

import asyncio
import time
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session
from support import MemoryCase, SQLiteCase

from app.common.errors import Conflict, Forbidden, NotFound, ServiceError
from app.lifecycle import build_resources, close_resources
from app.main import create_app
from app.models import (
    AuthSession,
    CertificateExecution,
    CertificateTarget,
    Client,
    ClientRuntime,
    InboundIdentity,
    Log,
    Setting,
    Task,
    User,
    WarpAccount,
    WarpOperation,
    WarpProfile,
    XrayPublication,
    XrayVersion,
)
from app.models.fake_sites import ClientFakeSite
from app.models.plans import (
    ClientAuthorization,
    Plan,
    PlanInbound,
    PlanUsage,
    PortalCredential,
    UserCredential,
    UserInbound,
    UserPlan,
    UserPlanOverride,
)
from app.models.subscription_links import SubscriptionLink
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.services.clash.builder.validation import ClashError
from app.services.fleet import clients
from app.services.identity import auth, users
from app.services.identity.security import PUBLIC_HEADERS
from app.services.plans.usage import new_usage
from app.services.system.settings import write_setting
from app.services.xray import service as xray
from app.services.xray.references import validate_drafts

PERIOD = {
    "starts_at": "2026-01-01T00:00:00.000Z",
    "expires_at": "2099-01-01T00:00:00.000Z",
    "enabled": False,
    "is_reset": False,
    "reset_day": 1,
}


LIMITS = {
    "traffic_limit_bytes": 0,
    "speed_limit_mbps": Decimal(0),
    "connection_limit": 0,
    "multiplier": Decimal(1),
    "traffic_direction": "total",
}


class DeletionTests(MemoryCase):
    async def test_cascade_and_all_registered_memory_cleanup_preserve_other_clients(self):
        maps = [
            self.clients.seen,
            self.clients.persisted,
            self.state.observed,
            self.state.persisted_reports,
            self.state.sync_success,
        ]
        for mapping in maps:
            mapping.update({"1": object(), "2": object()})
        retained = asyncio.Lock()
        for mapping in (
            self.clients.operation_locks,
            self.transport.connect_locks,
        ):
            mapping.update({"1": asyncio.Lock(), "2": retained})
            maps.append(mapping)
        self.state.manual_syncs.update({"1", "2"})
        self.state.failures.entries.update({("1", "agent_sync"): {}, ("2", "agent_sync"): {}})
        pending = asyncio.get_running_loop().create_future()
        peer = Mock(workers=[], pending={"r": pending}, socket=SimpleNamespace(close=AsyncMock()))
        self.transport.peers["1"] = peer
        await clients.remove(self.clients, "1")
        self.assertIsNone(await pending)
        peer.socket.close.assert_awaited_once()
        for mapping in maps:
            self.assertNotIn("1", mapping)
            self.assertIn("2", mapping)
        for collection in (
            self.state.manual_syncs,
            self.transport.peers,
        ):
            self.assertNotIn("1", collection)
        self.assertEqual(self.state.failures.entries, {("2", "agent_sync"): {}})
        with Session(self.engine) as session:
            for model in (Client, ClientRuntime):
                self.assertIsNone(session.get(model, "1"))
                self.assertIsNotNone(session.get(model, "2"))
            for model in (XrayVersion, XrayPublication, InboundIdentity):
                self.assertEqual(list(session.scalars(select(model.client_id))), ["2"])
            self.assertEqual(list(session.scalars(select(Setting.key))), [])
        self.assertEqual(self.sessions, [(True, ("resources", "plans", "monitoring", "alerts", "client:1"))])

    async def test_delete_commit_failure_preserves_rows_and_does_not_call_hooks(self):
        hook = AsyncMock()
        clients.on_delete(self.clients, hook)
        self.clients.seen["1"] = time.monotonic()
        self.fail_commit = True
        with self.assertRaises(RuntimeError):
            await clients.remove(self.clients, "1")
        hook.assert_not_awaited()
        self.assertIn("1", self.clients.seen)
        with Session(self.engine) as session:
            for model, key in (
                (Client, "1"),
                (ClientRuntime, "1"),
                (XrayPublication, "10"),
                (XrayVersion, "101"),
                (InboundIdentity, "102"),
            ):
                self.assertIsNotNone(session.get(model, key))

    async def test_late_exchange_after_delete_cannot_recreate_ledger(self):
        _, ingest, _ = self.exchange_mocks()
        await clients.remove(self.clients, "1")
        with self.assertRaises(NotFound):
            await xray.exchange(self.state, "1", {"state": self.status()})
        ingest.assert_not_awaited()

    async def test_delete_preserves_one_operation_lock_until_existing_waiters_drain(self):
        operation = clients.operation_lock(self.clients, "1")
        await operation.acquire()
        removing = asyncio.create_task(clients.remove(self.clients, "1"))
        await asyncio.sleep(0)
        entered, release = asyncio.Event(), asyncio.Event()

        async def waiter():
            async with clients.operation_lock(self.clients, "1"):
                entered.set()
                await release.wait()

        waiting = asyncio.create_task(waiter())
        await asyncio.sleep(0)
        operation.release()
        await asyncio.wait_for(removing, 1)
        await asyncio.wait_for(entered.wait(), 1)
        self.assertIs(clients.operation_lock(self.clients, "1"), operation)
        release.set()
        await waiting
        del operation
        self.assertNotIn("1", self.clients.operation_locks)


class CleanupTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4), server=ServerConfig(data_dir=str(self.db.data_dir))
        )
        self.resources = build_resources(self.config, self.db)
        self.addAsyncCleanup(close_resources, self.resources)
        async with self.db.session(write=True) as session:
            for uid in ("1", "2"):
                session.add(
                    User(id=uid, username=f"user{uid}", password_hash="unused", role="admin" if uid == "2" else "user")
                )
            for cid, iid in (("10", "40"), ("11", "41")):
                session.add(
                    Client(
                        id=cid,
                        name=f"client{cid}",
                        token_hash=cid * 32,
                        token_ciphertext="secret",
                        runtime=ClientRuntime(),
                    )
                )
                session.add(InboundIdentity(id=iid, client_id=cid, editor_id="in1"))
                session.add(
                    XrayVersion(
                        client_id=cid,
                        version=1,
                        editor={
                            "inbounds": [{"id": "in1", "tag": "in", "enable": True}],
                            "outbounds": [],
                            "rules": [],
                            "settings": {"defaultOutbound": ""},
                        },
                        config="{}",
                        digest="a" * 64,
                        actor="test",
                        description="test",
                    )
                )
            session.add(
                Plan(
                    id="50",
                    name="Protected plan",
                    description="",
                    group_name="",
                    is_favorite=False,
                    cycle_days=30,
                    is_reset=False,
                    reset_day=1,
                    traffic_mode="oneway",
                )
            )
        await write_setting(self.db, "system.access", AccessSetting(public_url="https://panel.example.com"))
        with patch("app.main.setup_logger"), patch("app.main.mount_frontend"):
            self.app = create_app(self.config)
        self.app.state.resources = self.resources
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(self.app), base_url="https://panel.example.com")
        self.addAsyncCleanup(self.http.aclose)

    async def seed_user_relations(self, uid, iid):
        async with self.db.session(write=True) as session:
            assignment = UserPlan(user_id=uid, plan_id="50", **PERIOD)
            session.add(assignment)
            await session.flush()
            session.add_all(
                [
                    UserPlanOverride(assignment_id=assignment.id, inbound_id=iid),
                    UserInbound(user_id=uid, inbound_id=iid, traffic_mode="oneway", **PERIOD, **LIMITS),
                    new_usage(uid, iid),
                    UserCredential(user_id=uid, version=1),
                    PortalCredential(user_id=uid, token="pt1_" + uid * 43, token_hash=uid * 64),
                    SubscriptionLink(kind="personal", target_id=uid, token_digest=uid * 64, token_secret=uid),
                    AuthSession(user_id=uid, token="ss1_" + uid * 43, expires_at=int(time.time()) + 3600),
                    AuthSession(
                        user_id=uid,
                        token="ss1_" + ("a" if uid == "1" else "b") * 43,
                        scope="portal_link",
                        expires_at=int(time.time()) + 3600,
                    ),
                    Task(kind="test", source="request", status="succeeded", actor_id=uid),
                ]
            )

    async def count(self, model):
        async with self.db.session() as session:
            return await session.scalar(select(func.count()).select_from(model))

    async def test_delete_user_cascades_all_seven_tables_and_preserves_other_user(self):
        await self.seed_user_relations("1", "40")
        await self.seed_user_relations("2", "41")
        with patch.object(self.db, "session", wraps=self.db.session) as sessions:
            await users.delete_user(self.db, "1")
        self.assertEqual(set(sessions.call_args.kwargs["lock_key"]), {"default", "plans", "portal", "user:1"})
        async with self.db.session() as session:
            self.assertIsNone(await session.get(User, "1"))
            self.assertIsNotNone(await session.get(User, "2"))
            for model in (UserPlan, UserInbound, PlanUsage, UserCredential, PortalCredential, SubscriptionLink):
                rows = list(await session.scalars(select(model)))
                self.assertEqual(
                    [row.target_id if isinstance(row, SubscriptionLink) else row.user_id for row in rows],
                    ["2"],
                    model.__name__,
                )
            overrides = list(await session.scalars(select(UserPlanOverride)))
            self.assertEqual(len(overrides), 1)
            owner = await session.get(UserPlan, overrides[0].assignment_id)
            assert owner is not None
            self.assertEqual(owner.user_id, "2")
            self.assertEqual([s.user_id for s in await session.scalars(select(AuthSession))], ["2", "2"])
            self.assertCountEqual([t.actor_id for t in await session.scalars(select(Task))], [None, "2"])

    async def test_builtin_delete_keeps_related_records(self):
        await self.seed_user_relations("1", "40")
        async with self.db.session(write=True) as session:
            user = await session.get(User, "1")
            assert user is not None
            user.role = "admin"
            user.builtin = True
        with self.assertRaises(Forbidden):
            await users.delete_user(self.db, "1")
        self.assertEqual(await self.count(UserPlanOverride), 1)
        self.assertEqual(await self.count(AuthSession), 2)

    async def seed_client_cleanup(self):
        async with self.db.session(write=True) as session:
            for cid, iid in (("10", "40"), ("11", "41")):
                session.add(ClientAuthorization(client_id=cid, revision="60", digest="a" * 64, payload={}, report={}))
                session.add(new_usage("1", iid))
                session.add(ClientFakeSite(client_id=cid, status="failed"))
            assignment = UserPlan(user_id="1", plan_id="50", **PERIOD)
            session.add(assignment)
            await session.flush()
            session.add(UserPlanOverride(assignment_id=assignment.id, inbound_id="40"))

    async def test_client_guards_and_cleanup_run_before_identity_deletion(self):
        await self.seed_client_cleanup()
        async with self.db.session(write=True) as session:
            session.add(PlanInbound(plan_id="50", inbound_id="40", **LIMITS))
        with self.assertRaisesRegex(Conflict, "套餐或用户直绑"):
            await clients.remove(self.resources.clients, "10")
        async with self.db.session(write=True) as session:
            await session.execute(delete(PlanInbound))
            session.add(UserInbound(user_id="1", inbound_id="40", traffic_mode="oneway", **PERIOD, **LIMITS))
        with self.assertRaisesRegex(Conflict, "套餐或用户直绑"):
            await clients.remove(self.resources.clients, "10")
        async with self.db.session(write=True) as session:
            await session.execute(delete(UserInbound))
        await clients.remove(self.resources.clients, "10")
        async with self.db.session() as session:
            self.assertIsNone(await session.get(Client, "10"))
            self.assertIsNone(await session.get(InboundIdentity, "40"))
            self.assertEqual(list(await session.scalars(select(ClientAuthorization.client_id))), ["11"])
            self.assertEqual(list(await session.scalars(select(PlanUsage.inbound_id))), ["41"])
            self.assertEqual(list(await session.scalars(select(ClientFakeSite.client_id))), ["11"])
            self.assertEqual(list(await session.scalars(select(UserPlanOverride))), [])
            self.assertEqual(list(await session.scalars(select(XrayVersion.client_id))), ["11"])
            self.assertEqual(await session.scalar(select(func.count()).select_from(ClientRuntime)), 1)

    async def test_client_cleanup_failure_rolls_back_all_deletions(self):
        await self.seed_client_cleanup()
        self.resources.clients.delete_in_session.append(AsyncMock(side_effect=Conflict("rollback")))
        with self.assertRaisesRegex(Conflict, "rollback"):
            await clients.remove(self.resources.clients, "10")
        for model, expected in (
            (ClientAuthorization, 2),
            (PlanUsage, 2),
            (ClientFakeSite, 2),
            (UserPlanOverride, 1),
            (InboundIdentity, 2),
            (Client, 2),
        ):
            self.assertEqual(await self.count(model), expected, model.__name__)

    async def test_active_fake_site_operation_blocks_client_removal(self):
        for values in (
            {"status": "pending"},
            {"status": "running"},
        ):
            with self.subTest(values=values):
                async with self.db.session(write=True) as session:
                    await session.execute(delete(ClientFakeSite))
                    session.add(ClientFakeSite(client_id="10", **values))
                with self.assertRaisesRegex(Conflict, "伪装站"):
                    await clients.remove(self.resources.clients, "10")
                self.assertEqual(await self.count(Client), 2)

    async def test_offline_client_removal_cleans_managed_targets_and_registered_warp(self):
        async with self.db.session(write=True) as session:
            session.add_all(
                [
                    ClientFakeSite(id="70", client_id="10", status="confirmed", site_id="blog"),
                    CertificateTarget(
                        id="71",
                        certificate_id="72",
                        client_id="10",
                        managed_site_id="70",
                        cert_path="/cert.pem",
                        private_key_path="/key.pem",
                    ),
                    CertificateExecution(
                        id="73", client_id="10", target_id="71", version_id="74", snapshot={}, status="running"
                    ),
                    WarpAccount(client_id="10", status="registered", device_id="test", current_profile_id="75"),
                    WarpProfile(id="75", client_id="10", device_id="test", digest="a" * 64, material=[]),
                    WarpOperation(id="76", client_id="10", action="register", payload={}, status="running"),
                ]
            )
        with self.assertRaises(Conflict):
            await clients.remove(self.resources.clients, "10")
        async with self.db.session(write=True) as session:
            execution = await session.get(CertificateExecution, "73")
            assert execution
            execution.status = "unknown"
        with self.assertRaisesRegex(Conflict, "WARP"):
            await clients.remove(self.resources.clients, "10")
        async with self.db.session(write=True) as session:
            op = await session.get(WarpOperation, "76")
            assert op
            op.status = "unknown"
        await clients.remove(self.resources.clients, "10")
        for model in (ClientFakeSite, CertificateTarget, WarpAccount, WarpProfile, WarpOperation):
            self.assertEqual(await self.count(model), 0)
        self.assertEqual(await self.count(CertificateExecution), 1)

    async def test_draft_removal_reports_plan_and_disabled_direct_binding_references(self):
        async with self.db.session(write=True) as session:
            session.add(PlanInbound(plan_id="50", inbound_id="40", **LIMITS))
            session.add(UserInbound(user_id="1", inbound_id="40", traffic_mode="oneway", **PERIOD, **LIMITS))
        editor = {"inbounds": [], "outbounds": [], "rules": [], "settings": {"defaultOutbound": ""}}
        async with self.db.session() as session:
            with self.assertRaises(Conflict) as caught:
                await validate_drafts(session, {"10": editor})
        self.assertIn("套餐 Protected plan", str(caught.exception))
        self.assertIn("用户 1 的直绑", str(caught.exception))
        async with self.db.session(write=True) as session:
            await session.execute(delete(PlanInbound))
            with self.assertRaisesRegex(Conflict, "直绑"):
                await validate_drafts(session, {"10": editor})
            await session.execute(delete(UserInbound))
            await validate_drafts(session, {"10": editor})

    async def session_headers(self, uid="1", *, portal=False):
        token = "ss1_" + ("p" if portal else "c") * 43
        async with self.db.session(write=True) as session:
            session.add(
                AuthSession(
                    user_id=uid,
                    token=token,
                    scope="portal_link" if portal else "console",
                    expires_at=int(time.time()) + 3600,
                )
            )
        claims = await auth.verify(self.resources.auth, token, "portal_link" if portal else "console")
        return {
            "Cookie": f"{'shion_portal_session' if portal else 'shion_session'}={token}",
            "X-Shion-Request": "1",
            "X-CSRF-Token": claims["csrf_token"],
            "X-Shion-Session": claims["session_id"],
            **({"X-Shion-Portal": "1"} if portal else {}),
        }

    async def test_my_subscription_uses_shared_portal_auth_csrf_and_session_guards(self):
        headers = await self.session_headers(portal=True)
        self.assertEqual((await self.http.get("/api/v1/my/subscription", headers=headers)).status_code, 200)
        forbidden = await self.http.get("/api/v1/clash/editor/my-inbounds", headers=headers)
        self.assertEqual(forbidden.status_code, 403)
        changed = await self.http.get("/api/v1/my/subscription", headers={**headers, "X-Shion-Session": "other"})
        self.assertEqual(changed.status_code, 403)
        self.assertEqual(changed.headers["X-Shion-Session-Changed"], "1")
        for path in ("reset-link", "renew-link", "export"):
            with self.subTest(path=path):
                response = await self.http.post(
                    f"/api/v1/my/subscription/{path}", headers={**headers, "X-CSRF-Token": "wrong"}
                )
                self.assertEqual(response.status_code, 403)
        # A valid portal mutation goes through the same dependency and reaches the service.
        with patch(
            "app.services.subscription.personal.export", AsyncMock(return_value={"nodes": [], "warnings": []})
        ) as export:
            response = await self.http.post("/api/v1/my/subscription/export", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        export.assert_awaited_once_with(self.resources.subscription, "1")
        # Portal cookies cannot authenticate the console scope without the portal header.
        response = await self.http.get(
            "/api/v1/my/subscription", headers={k: v for k, v in headers.items() if k != "X-Shion-Portal"}
        )
        self.assertEqual(response.status_code, 401)

    def assert_public_error(self, response, code):
        self.assertEqual(response.status_code, code, response.text)
        self.assertEqual(set(response.json()), {"msg", "error_code"})
        self.assertNotIn("detail", response.json())
        for name, value in PUBLIC_HEADERS.items():
            self.assertEqual(response.headers[name], value)

    async def test_public_errors_and_rate_limits_use_service_errors_with_security_headers(self):
        self.assertTrue(issubclass(ClashError, ServiceError))
        self.assert_public_error(await self.http.get("/s/missing"), 404)
        with (
            patch(
                "app.services.subscription.short_links.resolve",
                AsyncMock(return_value={"kind": "clash", "target_id": "1"}),
            ),
            patch(
                "app.services.clash.subscriptions.generate_public_delivery",
                AsyncMock(side_effect=ClashError("conflict", 409)),
            ),
        ):
            self.assert_public_error(await self.http.get("/s/token"), 409)
        with (
            patch(
                "app.services.subscription.short_links.resolve",
                AsyncMock(return_value={"kind": "personal", "target_id": "1"}),
            ),
            patch("app.services.subscription.personal.download_by_user", AsyncMock(side_effect=Conflict("changed"))),
        ):
            response = await self.http.head("/s/changed")
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
        self.resources.security.config.external_link_requests = 1
        await self.http.get("/s/limited")
        response = await self.http.get("/s/limited")
        self.assert_public_error(response, 429)
        self.assertIn("Retry-After", response.headers)

    async def test_cdn_settings_are_authenticated_written_and_audited(self):
        data = {"enabled": True, "base_url": "https://ghfast.top"}
        response = await self.http.put("/api/v1/settings/cdn", json=data)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(await self.count(Log), 0)
        headers = await self.session_headers("2")
        response = await self.http.put("/api/v1/settings/cdn", headers=headers, json=data)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["data"]["base_url"], "https://ghfast.top/")
        self.assertTrue(response.json()["data"]["enabled"])
        async with self.db.session() as session:
            log = (await session.scalars(select(Log))).one()
            self.assertEqual((log.action, log.actor_id, log.status), ("settings.cdn.update", "2", "succeeded"))
        response = await self.http.put(
            "/api/v1/settings/cdn", headers=headers, json={"enabled": True, "base_url": "http://example.com"}
        )
        self.assertEqual(response.status_code, 422)
        async with self.db.session() as session:
            self.assertEqual(
                (await session.scalars(select(Log).order_by(Log.id.desc()).limit(1))).one().status, "failed"
            )
        # Built-in fake-sites repository URL is no longer writable.
        self.assertEqual(
            (await self.http.put("/api/v1/settings/fake-sites", headers=headers, json={})).status_code,
            405,
        )
