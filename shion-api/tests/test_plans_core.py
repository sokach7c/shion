"""Offline Batch 3 tests: real SQLite transactions and isolated HTTP applications."""

import asyncio
import itertools
import json
import warnings
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import quote

import pytest
from pydantic import ValidationError
from sqlalchemy import Table, event, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.schema import CreateTable

from app.api.v1 import deps
from app.common.errors import Conflict, Invalid, NotFound, ServiceError, Unauthorized
from app.core import database, ids, vault
from app.core import portal as portal_origin
from app.core.database import Database
from app.models import (
    AuthSession,
    Client,
    ClientRuntime,
    InboundIdentity,
    Log,
    Setting,
    User,
    XrayPublication,
    XrayVersion,
)
from app.models import plans as models
from app.models.subscription_links import SubscriptionLink
from app.schemas.config import DatabaseConfig
from app.schemas.plans import Assignment, DirectInbound, PlanPatch, PlanPayload, ReleaseSource, Reset
from app.schemas.subscription import SubscriptionTemplateSettings
from app.schemas.users import UserUpdate
from app.services.identity import auth, users
from app.services.identity.auth import AuthState
from app.services.identity.security import SecurityState
from app.services.plans import direct, ledger, service
from app.services.plans.authorization import check_payloads, configuration
from app.services.plans.ledger_recovery import baseline_digest
from app.services.subscription import portal
from app.services.subscription import short_links as link_origin


def test_agent_baseline_digest():
    recovery = dict(
        id="42",
        generation="a" * 32,
        sequence="100",
        stopped=True,
        client_traffic_days={"20000": {"rx": "200", "tx": "50", "legacy": "123"}},
        records=[
            dict(
                user_uuid="test-user",
                inbound_id="2",
                uplink="80",
                downlink="40",
                billed_bytes="150",
                remainder="5000",
                period_start="2026-01-01T00:00:00.123Z",
                next_reset="0001-01-01T00:00:00Z",
                reset_sequence="7",
                connections=0,
                state="revoked",
            )
        ],
    )
    assert baseline_digest(recovery) == "1c88c03bc2655578accb849df0eb8eb9fa0f095b94e84ad72e85aaaeb927339b"


with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore", message="Using `httpx` with `starlette.testclient` is deprecated.*", category=UserWarning
    )
    from fastapi.testclient import TestClient

INBOUND = {
    "id": "in1",
    "tag": "Proxy",
    "enable": True,
    "protocol": "trojan",
    "port": 443,
    "listen": "0.0.0.0",
    "transport": {"network": "tcp"},
    "security": "none",
}


def period():
    now = datetime.now(UTC)
    return {
        "starts_at": (now - timedelta(days=1)).isoformat(),
        "expires_at": (now + timedelta(days=30)).isoformat(),
        "is_reset": False,
        "reset_day": 1,
    }


def plan_models():
    return [
        value
        for value in vars(models).values()
        if isinstance(value, type) and value.__module__ == models.__name__ and hasattr(value, "__table__")
    ]


@pytest.mark.parametrize("dialect", [sqlite.dialect(), postgresql.dialect()])
def test_model_ddl(dialect):
    for model in [*plan_models(), SubscriptionLink]:
        table = model.__table__
        assert isinstance(table, Table)
        ddl = str(CreateTable(table).compile(dialect=dialect))
        assert "CREATE TABLE" in ddl
        assert " ~ " not in ddl
        if model is models.RetiredLedger:
            assert [column.name for column in table.primary_key] == ["client_id", "generation"]
            continue
        # 1:1 rows are keyed by their owner; everything else uses a snowflake ID.
        assert [c.name for c in table.primary_key.columns] in (["id"], ["user_id"], ["client_id"])
        assert table.columns[0].name == table.primary_key.columns[0].name
        assert [c.name for c in list(table.columns)[-2:]] == ["created_at", "updated_at"]


def test_inbound_filter_authorization_capabilities():
    editor = {"inbounds": [dict(INBOUND)]}

    def compile_entry(**report):
        return configuration("10", editor, [], {}, {}, set(), b"", report)[0]

    assert "ip_filter" not in compile_entry()
    inbound = editor["inbounds"][0]
    inbound["ip_filter"] = {"mode": "off", "entries": []}
    assert "ip_filter" not in compile_entry()
    inbound["ip_filter"] = {"mode": "deny", "entries": ["192.0.2.1"]}
    assert compile_entry(inbound_ip_filter=True)["ip_filter"] == {"mode": "deny", "entries": ["192.0.2.1/32"]}
    inbound["ipFilter"] = {"mode": "allow", "entries": ["GeoIP:CN", "192.0.2.1"]}
    for capabilities in ({}, {"source_geoip": True}, {"inbound_ip_filter": True}):
        with pytest.raises(Conflict) as exc:
            compile_entry(**capabilities)
        assert exc.value.code == "agent_upgrade_required"
    assert compile_entry(inbound_ip_filter=True, source_geoip=True)["ip_filter"] == {
        "mode": "allow",
        "entries": ["geoip:cn", "192.0.2.1/32"],
    }


class PlansCoreCase(IsolatedAsyncioTestCase):
    async def test_inbound_filter_payload_without_grants(self):
        entries = [f"geoip:{index}" + "a" * 195 for index in range(256)]
        inbound = {**INBOUND, "ipFilter": {"mode": "allow", "entries": entries}}
        target = SimpleNamespace(client_id="10", editor={"inbounds": [inbound]})
        async with self.db.session() as session:
            await check_payloads(session, ["10"], target=target)
            target.editor["inbounds"] = [{**inbound, "id": str(index), "tag": str(index)} for index in range(42)]
            with self.assertRaises(Conflict) as error:
                await check_payloads(session, ["10"], target=target)
            self.assertEqual(error.exception.code, "authorization_payload_limit")

    async def test_invalid_grants_never_export_credentials(self):
        from app.services.subscription import personal

        _, aid = await self.assigned()
        runtime = personal.SubscriptionResources(self.db, self.state, self.clients)
        now = datetime.now(UTC)
        for case in ("user", "disabled", "expired", "future", "quota", "client", "inbound"):
            async with self.db.session(write=True) as session:
                user = await session.get(User, "1")
                assignment = await session.get(models.UserPlan, aid)
                client = await session.get(Client, "10")
                version = await session.get(XrayVersion, "20")
                override = await session.scalar(select(models.UserPlanOverride))
                assert user and assignment and client and version and override
                user.enabled = case != "user"
                assignment.enabled = case != "disabled"
                assignment.starts_at = (now + timedelta(days=1 if case == "future" else -3)).isoformat()
                assignment.expires_at = (now + timedelta(days=-1 if case == "expired" else 3)).isoformat()
                override.traffic_limit_bytes = 100 if case == "quota" else 0
                usage = await service.get_usage(session, "1", "40")
                usage.billed_bytes = 100
                client.enabled = case != "client"
                version.editor = {"inbounds": [{**INBOUND, "enable": case != "inbound"}]}
            for target in ("base64", "clash", "singbox"):
                with self.subTest(case=case, target=target), self.assertRaises(ServiceError):
                    await personal.download_by_user(runtime, "1", target)
            if case in {"client", "inbound"}:
                self.assertFalse((await personal.export(runtime, "1"))["nodes"])
            else:
                with self.assertRaises(ServiceError):
                    await personal.export(runtime, "1")

    async def test_mixed_grants_and_head(self):
        from app.services.subscription import personal

        _, aid = await self.assigned()
        await service.set_assignment_enabled(self.state, aid, False)
        async with self.db.session(write=True) as session:
            version = await session.get(XrayVersion, "20")
            assert version
            version.editor = {"inbounds": [INBOUND, {**INBOUND, "id": "direct", "tag": "direct", "port": 8443}]}
        await direct.save(self.state, "1", DirectInbound.model_validate({"key": "10:direct", **period()}))
        runtime = personal.SubscriptionResources(self.db, self.state, self.clients)
        nodes = (await personal.export(runtime, "1"))["nodes"]
        self.assertEqual([node["key"] for node in nodes], ["10:direct:trojan"])
        for target in ("base64", "clash", "singbox"):
            content, _, _ = await personal.download_by_user(runtime, "1", target)
            body, _, headers = await personal.download_by_user(runtime, "1", target, head=True)
            self.assertEqual((body, headers["content-length"]), (b"", str(len(content))))

    async def test_personal_export_only_decrypts_granted_clients(self):
        from app.services.subscription import personal

        await self.assigned()
        async with self.db.session(write=True) as session:
            session.add(
                Client(
                    id="11", name="unrelated", token_hash="b" * 64, token_ciphertext="unused", runtime=ClientRuntime()
                )
            )
            session.add(
                XrayVersion(
                    id="21",
                    client_id="11",
                    version=1,
                    editor={"inbounds": [INBOUND]},
                    config="{}",
                    digest="b" * 64,
                    actor="test",
                    description="",
                )
            )
            session.add(XrayPublication(id="31", client_id="11", version=1, status="applied", report={}))
        loaded = []

        def observe(version, context):
            loaded.append(version.client_id)

        event.listen(XrayVersion, "load", observe)
        try:
            runtime = personal.SubscriptionResources(self.db, self.state, self.clients)
            await personal.download_by_user(runtime, "1", "base64")
        finally:
            event.remove(XrayVersion, "load", observe)
        self.assertEqual(loaded, ["10"])

    async def test_bigint_and_millisecond_boundaries(self):
        key = "9223372036854775808:in1"
        for model in (Reset, ReleaseSource):
            with self.assertRaises(ValidationError):
                model.model_validate({"key": key, **({"binding": "a" * 32} if model is ReleaseSource else {})})
        dates = {**period(), "starts_at": "2026-01-01T00:00:00.000100Z", "expires_at": "2026-01-01T00:00:00.000800Z"}
        with self.assertRaises(ValidationError):
            DirectInbound.model_validate({"key": "10:in1", **dates})
        with self.assertRaises(ValidationError):
            Assignment.model_validate({"plan_id": "1", **dates})
        _, aid = await self.assigned()
        async with self.db.session(write=True) as session:
            assignment = await session.get(models.UserPlan, aid)
            assert assignment
            assignment.expires_at = "9999-12-31T23:59:59Z"
        with self.assertRaises(Invalid):
            await service.renew_assignment(self.state, aid, 1)

    async def test_user_reenable_serialized_capacity_rolls_back(self):
        pid, _ = await self.assigned()
        await users.update_user(self.db, "1", UserUpdate(enabled=False))
        async with self.db.session(write=True) as session:
            rule = await session.scalar(select(models.PlanInbound))
            assert rule
            rule.ip_filter = {"mode": "allow", "entries": [f"geoip:{index}" + "a" * 195 for index in range(256)]}
            for index in range(3, 43):
                session.add(User(id=str(index), username=f"user{index}", password_hash="unused"))
                session.add(models.UserPlan(user_id=str(index), plan_id=pid, enabled=True, **period()))
        with self.assertRaises(Conflict) as error:
            await users.update_user(self.db, "1", UserUpdate(enabled=True))
        self.assertEqual(error.exception.code, "authorization_payload_limit")
        async with self.db.session() as session:
            user = await session.get(User, "1")
            assert user and not user.enabled

    async def test_recovery_chunks_retired_watermark_and_legacy_traffic(self):
        day = str(int(datetime.now(UTC).timestamp()) // 86400)
        fresh = dict(
            generation="b" * 32,
            ledger_protocol=1,
            storage_error=False,
            sequence="1",
            records=[],
            recovery_eligible=True,
            client_traffic_days={},
            client_traffic_source="interface",
            recovery_chunks=True,
        )
        async with self.db.session(write=True) as session:
            session.add(
                models.ClientAuthorization(
                    client_id="10",
                    revision="50",
                    digest="a" * 64,
                    payload={},
                    report={
                        "generation": "a" * 32,
                        "retired_generations": [f"{index:032x}" for index in range(128)],
                        "client_traffic_days": {day: {"bytes": "123"}},
                    },
                )
            )
            for index in range(4097):
                iid = str(10000 + index)
                session.add(InboundIdentity(id=iid, client_id="10", editor_id=f"archived{index}"))
                usage = service.new_usage("1", iid)
                usage.billed_bytes = index
                session.add(usage)
        first = await ledger.ingest(self.state, "10", fresh)
        assert first
        self.assertEqual(len(first["records"]), 4096)
        self.assertEqual(first["client_traffic_days"][day], {"rx": "0", "tx": "0", "legacy": "123"})
        last = await ledger.ingest(
            self.state, "10", {**fresh, "recovery_cursor": 4096, "recovery_cursor_id": first["id"]}
        )
        assert last
        self.assertEqual((last["offset"], last["total"], last["digest"]), (4096, 4097, first["digest"]))
        self.assertEqual(last["records"][0]["billed_bytes"], "4096")
        ack = {
            **fresh,
            "recovery_eligible": False,
            "sequence": first["sequence"],
            "recovery_id": first["id"],
            "client_traffic_days": first["client_traffic_days"],
        }
        with self.assertRaises(Conflict):
            await ledger.ingest(self.state, "10", {**ack, "recovery_digest": "bad"})
        await ledger.ingest(self.state, "10", {**ack, "recovery_digest": first["digest"]})
        with self.assertRaises(Conflict) as error:
            await ledger.ingest(self.state, "10", {**fresh, "generation": "0" * 32})
        self.assertEqual(error.exception.code, "ledger_generation_retired")

    async def test_fault_snapshot_monotonic_days_and_error_time(self):
        day = str(int(datetime.now(UTC).timestamp()) // 86400)
        async with self.db.session(write=True) as session:
            session.add(
                models.ClientAuthorization(
                    client_id="10",
                    revision="50",
                    digest="a" * 64,
                    payload={},
                    report={"generation": "a" * 32, "sequence": "1"},
                )
            )
            user = await session.get(User, "1")
            assert user
            uuid = user.uuid
            for index in range(41, 101):
                session.add(InboundIdentity(id=str(index), client_id="10", editor_id=f"entry{index}"))
        record = dict(
            user_uuid=uuid,
            uplink="10",
            downlink="2",
            billed_bytes="12",
            period_start="2025-01-01T00:00:00Z",
            next_reset="0001-01-01T00:00:00Z",
            connections=0,
            reset_sequence="0",
            state="active",
        )
        data = dict(
            generation="a" * 32,
            sequence="2",
            ledger_protocol=1,
            storage_error=True,
            client_traffic_source="interface",
            client_traffic_days={day: {"rx": "11", "tx": "22"}},
            records=[{**record, "inbound_id": str(index)} for index in range(40, 101)],
        )
        statements = []

        def track(conn, cursor, sql, *args):
            if sql.startswith("SELECT") and "plan_usage" in sql:
                statements.append(sql)

        event.listen(self.db.engine.sync_engine, "before_cursor_execute", track)
        try:
            await ledger.ingest(self.state, "10", data)
        finally:
            event.remove(self.db.engine.sync_engine, "before_cursor_execute", track)
        self.assertEqual(len(statements), 1)
        async with self.db.session() as session:
            usage = await session.scalar(select(models.PlanUsage))
            assert usage and usage.state == "storage_error" and usage.billed_bytes == 12
        await ledger.ingest(self.state, "10", {**data, "storage_error": False})
        async with self.db.session() as session:
            auth = await session.get(models.ClientAuthorization, "10")
            assert auth
            reported_at = auth.report["reported_at"]
        for days in ({}, {day: {"rx": "10", "tx": "23"}}, {day: {"rx": "12", "tx": "21"}}):
            with self.assertRaises(Conflict):
                await ledger.ingest(self.state, "10", {**data, "sequence": "3", "client_traffic_days": days})
        async with self.db.session() as session:
            auth = await session.get(models.ClientAuthorization, "10")
            assert auth
            self.assertEqual(auth.report["reported_at"], reported_at)
            self.assertTrue(auth.report["ledger_error_at"])
            self.assertEqual(await ledger.monthly_totals(session, {"10": await session.get(Client, "10")}), {})

    async def test_counter_reset_requires_authorized_month_boundary(self):
        usage = service.new_usage("1", "40")
        usage.period_start = "2024-01-31T00:00:00.000Z"
        usage.next_reset = "2024-02-29T00:00:00.000Z"
        usage.billed_bytes = 30
        row = dict(
            uplink="0",
            downlink="0",
            billed_bytes="0",
            period_start="2024-02-29T00:00:00Z",
            next_reset="2024-03-31T00:00:00Z",
            connections=0,
            reset_sequence="0",
            state="active",
        )
        policy = {"monthly_reset": True, "reset_day": 31}
        for changes in (
            {"period_start": "2024-02-28T00:00:00Z"},
            {"next_reset": "2024-03-30T00:00:00Z"},
            {"period_start": "9999-01-01T00:00:00Z"},
        ):
            with self.assertRaises(Conflict):
                await ledger.apply_usage(usage, {**row, **changes}, "3", False, policy)
        with self.assertRaises(Conflict):
            await ledger.apply_usage(usage, {**row, "next_reset": "0001-01-01T00:00:00Z"}, "3", False)
        await ledger.apply_usage(usage, row, "3", False, policy)
        self.assertEqual(usage.billed_bytes, 0)
        usage.billed_bytes = 15
        usage.next_reset = "2024-03-15T00:00:00.000Z"
        changed = {**row, "period_start": "2024-03-15T00:00:00Z", "next_reset": "2024-03-20T00:00:00Z"}
        with self.assertRaises(Conflict):
            await ledger.apply_usage(
                usage,
                {**changed, "period_start": "2024-03-16T00:00:00Z"},
                "4",
                False,
                {"monthly_reset": True, "reset_day": 20},
            )
        await ledger.apply_usage(usage, changed, "4", False, {"monthly_reset": True, "reset_day": 20})
        self.assertEqual(usage.billed_bytes, 0)

    async def asyncSetUp(self):
        generator = Mock(spec=ids.Snowflake)
        sequence = itertools.count(1000)
        generator.next.side_effect = lambda: str(next(sequence))
        self.enterContext(patch.object(ids, "_generator", generator))
        self.enterContext(patch.object(vault, "_root", "plans-offline-test-key-" * 4))
        vault.cipher.cache_clear()
        self.addCleanup(vault.cipher.cache_clear)
        self.db = Database(DatabaseConfig(path="unused.db"), str(Path.cwd() / "app/services/plans"))
        await self.db.engine.dispose()
        self.db.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(self.db.close)
        self.tables = [
            Log,
            User,
            AuthSession,
            Client,
            ClientRuntime,
            InboundIdentity,
            XrayVersion,
            XrayPublication,
            Setting,
            *plan_models(),
            SubscriptionLink,
        ]
        async with self.db.engine.begin() as connection:
            for model in self.tables:
                table = model.__table__
                assert isinstance(table, Table)
                await connection.run_sync(table.create)
        self.clients = Mock()
        self.clients.database = self.db
        self.clients.seen = {}
        self.clients.operation_locks = {}
        self.state = service.PlanResources(self.db, self.clients)
        async with self.db.session(write=True) as session:
            session.add_all(
                [
                    User(id="1", username="first", password_hash="unused"),
                    User(id="2", username="second", password_hash="unused"),
                ]
            )
            session.add(
                Client(
                    id="10",
                    name="Japan",
                    domain="proxy.example.com",
                    token_hash="a" * 64,
                    token_ciphertext="unused",
                    runtime=ClientRuntime(id="10", authorization_receipt={}),
                )
            )
            session.add(
                XrayVersion(
                    id="20",
                    client_id="10",
                    version=1,
                    editor={"inbounds": [INBOUND]},
                    config="{}",
                    digest="a" * 64,
                    actor="test",
                    description="test",
                )
            )
            session.add(XrayPublication(id="30", client_id="10", version=1, status="applied", report={}))
            session.add(InboundIdentity(id="40", client_id="10", editor_id="in1"))
        self.auth = Mock(spec=AuthState)
        self.auth.database = self.db
        self.auth.config = SimpleNamespace(token_ttl=timedelta(hours=1), secret_key="test-csrf-secret")

    async def assigned(self, uid="1"):
        pid = await service.save_plan(
            self.state,
            PlanPayload.model_validate(
                {
                    "name": "Plan " + uid,
                    "inbounds": [{"key": "10:in1", "traffic_limit_gb": "1.50", "speed_limit_mbps": "20.25"}],
                }
            ),
        )
        aid = await service.assign(
            self.state,
            uid,
            Assignment.model_validate(
                {
                    "plan_id": pid,
                    **period(),
                    "limit_overrides": {"10:in1": {"traffic_limit_gb": "0", "speed_limit_mbps": None}},
                }
            ),
        )
        return pid, aid

    async def test_plan_assignment_limits_reset_and_crud(self):
        pid, aid = await self.assigned()
        data = await service.list_items(self.state)
        self.assertEqual(data["plans"][0]["inbounds"][0]["traffic_limit_gb"], "1.50")
        assignment = data["userPlans"][0]
        self.assertEqual(assignment["limit_overrides"]["10:in1"]["traffic_limit_gb"], "0.00")
        self.assertIsNone(assignment["limit_overrides"]["10:in1"]["speed_limit_mbps"])
        with self.assertRaises(Conflict):
            await service.delete_plan(self.state, pid)
        await service.reset_usage(self.state, aid, "10:in1")
        data = await service.list_items(self.state)
        usage = data["userPlans"][0]["usage"]["10:in1"]
        self.assertNotEqual(usage["requested_reset_sequence"], usage["reset_sequence"])
        before = usage["requested_reset_sequence"]
        await service.reset_usage(self.state, aid, "10:in1")
        self.assertEqual(
            (await service.list_items(self.state))["userPlans"][0]["usage"]["10:in1"]["requested_reset_sequence"],
            before,
        )
        await service.set_assignment_enabled(self.state, aid, False)
        self.assertFalse((await service.list_items(self.state))["userPlans"][0]["enabled"])
        await service.renew_assignment(self.state, aid, 1)
        stamp = data["plans"][0]["updated_at"]
        await service.save_plan(self.state, PlanPatch(name="Renamed", expected_updated_at=stamp), pid, partial=True)
        with self.assertRaises(Conflict):
            await service.save_plan(self.state, PlanPatch(name="Stale", expected_updated_at=stamp), pid, partial=True)
        await service.remove_assignment(self.state, aid)
        await service.delete_plan(self.state, pid)
        self.assertEqual((await service.list_items(self.state))["plans"], [])
        async with self.db.session() as session:
            self.assertIsNotNone(await session.scalar(select(models.PlanUsage)))

    async def test_direct_binding_exclusivity_and_rotation(self):
        _, aid = await self.assigned()
        payload = DirectInbound.model_validate({"key": "10:in1", **period()})
        with self.assertRaises(Conflict):
            await direct.save(self.state, "1", payload)
        await service.remove_assignment(self.state, aid)
        created = await direct.save(self.state, "1", payload)
        row = (await direct.listing(self.db))["bindings"][0]
        self.assertEqual(created["id"], row["id"])
        self.assertEqual((await direct.rotate(self.db, "1", 0))["version"], 1)
        with self.assertRaises(Conflict):
            await direct.rotate(self.db, "1", 0)
        with self.assertRaises(NotFound):
            await direct.remove(self.db, "2", row["id"], row["updated_at"])
        await direct.remove(self.db, "1", row["id"], row["updated_at"])
        self.assertEqual((await direct.listing(self.db))["bindings"], [])

    async def test_portal_links_sessions_rotation_and_scope(self):
        with patch.object(link_origin, "subscription_origin", AsyncMock(return_value="https://shion.example.com")):
            url = await portal.user_link(self.db, "1", rotate=False)
            token = url.split("token=")[1]
            self.assertIsNone(await portal.enter(self.auth, token, issue=False))
            entered = await portal.enter(self.auth, token, issue=True)
            assert entered
            session_token, _ = entered
            claims = await portal.verify(self.auth, session_token)
            self.assertEqual(claims["sub"], "1")
            from app.services.identity.auth import verify

            with self.assertRaises(Unauthorized):
                await verify(self.auth, session_token)
            replacement = await portal.user_link(self.db, "1", rotate=True)
            self.assertNotEqual(replacement, url)
            with self.assertRaises(Unauthorized):
                await portal.verify(self.auth, session_token)
            with self.assertRaises(NotFound):
                await portal.enter(self.auth, token, issue=True)
            await portal.revoke(self.db, "1")
            with self.assertRaises(NotFound):
                await portal.enter(self.auth, replacement.split("token=")[1], issue=True)

    async def test_portal_issue_and_session_revocation_share_advisory_lock(self):
        with patch.object(link_origin, "subscription_origin", return_value="https://shion.example.com"):
            token = (await portal.user_link(self.db, "1")).split("token=")[1]
        with patch.object(database, "write_lock_keys", wraps=database.write_lock_keys) as locks:
            issued = await portal.enter(self.auth, token, issue=True)
            assert issued
            await users.reset_password(self.db, "1", "FirstPassword123!")
            with self.assertRaises(Unauthorized):
                await portal.verify(self.auth, issued[0])
            await auth.change_password(self.auth, "1", "FirstPassword123!", "SecondPassword123!")
            await users.update_user(self.db, "1", UserUpdate(enabled=False))
        keys = [database.write_lock_keys(call.args[0]) for call in locks.call_args_list]
        self.assertEqual(keys[0], [database.advisory_key("portal")])
        self.assertEqual(keys[1:3], [sorted([database.WRITE_LOCK, database.advisory_key("portal")])] * 2)
        self.assertEqual(keys[3], database.write_lock_keys(("default", "portal", "plans")))

    async def test_queued_portal_issue_rechecks_enabled_after_disable(self):
        with patch.object(link_origin, "subscription_origin", return_value="https://shion.example.com"):
            token = (await portal.user_link(self.db, "1")).split("token=")[1]
        self.assertIsNone(await portal.enter(self.auth, token, issue=False))
        async with self.db.session(write=True, lock_key=("default", "portal")) as session:
            user = await session.get(User, "1")
            assert user
            user.enabled = False
            pending = asyncio.create_task(portal.enter(self.auth, token, issue=True))
            await asyncio.sleep(0)
            self.assertFalse(pending.done())
        with self.assertRaises(NotFound):
            await pending
        async with self.db.session() as session:
            self.assertIsNone(await session.scalar(select(AuthSession.id)))

    async def test_portal_origin_isolation(self):
        listener = SimpleNamespace(public_url="https://shion.example.com", subscription_url="")
        scope = {
            "type": "http",
            "path": "/api/v1/my/subscription",
            "headers": [(b"host", b"shion.example.com"), (b"x-shion-portal", b"1")],
            "state": {"tls_hostname": "shion.example.com"},
        }
        send = AsyncMock()
        self.assertTrue(await portal_origin.classify(listener, True, scope, send))
        self.assertTrue(scope["shion.portal"])
        scope["path"] = "/api/v1/plans"
        self.assertFalse(await portal_origin.classify(listener, True, scope, send))
        self.assertEqual(send.await_args_list[0].args[0]["status"], 404)

    async def test_authorization_recovery_compile_ingest(self):
        from app.schemas.authorization import AuthorizationReceipt
        from app.services.plans.authorization import PlansAuthorizationProvider
        from app.services.xray.policies import AuthorizationProvider

        await self.assigned()
        provider: AuthorizationProvider = PlansAuthorizationProvider(self.state)
        fresh = {
            "ledger_protocol": 1,
            "storage_error": False,
            "generation": "a" * 32,
            "sequence": "1",
            "records": [],
            "client_traffic_days": {},
            "authorization_revision": "",
            "recovery_id": "",
            "recovery_eligible": True,
            "keys": [],
            "source_geoip": True,
            "inbound_ip_filter": True,
            "ip_policy_version": 1,
        }
        baseline = await provider.ingest("10", fresh)
        self.assertIsNotNone(baseline)
        assert baseline is not None
        ack = {
            **fresh,
            "recovery_eligible": False,
            "sequence": baseline["sequence"],
            "records": baseline["records"],
            "recovery_id": baseline["id"],
        }
        await provider.ingest("10", ack)
        from app.services.plans.ledger import monthly_totals

        async with self.db.session() as session:
            client = await session.get(Client, "10")
            assert client
            self.assertTrue((await provider.receipt(session, "10")).report["inbound_ip_filter"])
            totals = await monthly_totals(session, {"10": client})
            self.assertEqual(totals["10"][0], "0")
        authorization = await provider.compile("10", set())
        self.assertIn("30", authorization["configurations"])
        self.assertTrue(authorization["configurations"]["30"][0]["clients"])
        self.assertNotIn("route_client", authorization["configurations"]["30"][0])
        async with self.db.session(write=True) as session:
            ref = {"kind": "inbound", "clientId": "10", "resourceId": "in1"}
            session.add(
                Client(
                    id="11",
                    name="caller",
                    token_hash="b" * 64,
                    token_ciphertext="unused",
                    runtime=ClientRuntime(id="11"),
                )
            )
            session.add(
                XrayVersion(
                    id="21",
                    client_id="11",
                    version=1,
                    editor={"rules": [], "outbounds": [{"enabled": True, "target": ref}]},
                    config="{}",
                    digest="b" * 64,
                    actor="test",
                    description="",
                )
            )
            session.add(XrayPublication(id="31", client_id="11", version=1, status="applied", report={}))
        authorization = await provider.compile("10", set())
        self.assertIn("route_client", authorization["configurations"]["30"][0])
        async with self.db.session() as session:
            user = await session.get(User, "1")
            assert user
            uuid = user.uuid
            receipt = await provider.receipt(session, "10")
            self.assertIsInstance(receipt, AuthorizationReceipt)
            self.assertEqual(receipt.revision, authorization["revision"])
        record = {
            "user_uuid": uuid,
            "inbound_id": "40",
            "uplink": "100",
            "downlink": "200",
            "billed_bytes": "300",
            "remainder": "1234",
            "reset_sequence": "0",
            "period_start": "2026-01-01T00:00:00Z",
            "next_reset": "0001-01-01T00:00:00Z",
            "connections": 1,
            "state": "active",
        }
        report = {
            **ack,
            "sequence": str(int(ack["sequence"]) + 1),
            "records": [record],
            "inbound_ip_filter": False,
            "authorization_revision": authorization["revision"],
        }
        await provider.ingest("10", report)
        await provider.ingest("10", report)
        async with self.db.session() as session:
            usage = await session.scalar(select(models.PlanUsage))
            assert usage
            self.assertEqual(usage.billed_bytes, 300)
            self.assertFalse((await provider.receipt(session, "10")).report["inbound_ip_filter"])
            self.assertEqual(usage.remainder, 1234)
        await provider.ingest("10", {**report, "storage_error": True})
        with self.assertRaises(Conflict):
            await provider.compile("10", set())
        async with self.db.session() as session:
            usage = await session.scalar(select(models.PlanUsage))
            assert usage
            self.assertEqual(usage.state, "storage_error")
        # Health-only recovery can reuse the exact acknowledged snapshot/sequence.
        await provider.ingest("10", report)
        await provider.compile("10", set())
        async with self.db.session() as session:
            usage = await session.scalar(select(models.PlanUsage))
            assert usage
            self.assertEqual(usage.state, "active")
            auth = await session.scalar(select(models.ClientAuthorization))
            assert auth
            self.assertFalse(auth.report["ledger_error"])
            self.assertFalse(auth.report["client_traffic_fault"])
        with self.assertRaises(Conflict):
            await provider.ingest("10", {**report, "records": [{**record, "uplink": "999"}]})
        with self.assertRaises(Conflict):
            await provider.ingest(
                "10", {**report, "sequence": str(int(report["sequence"]) + 1), "records": [{**record, "uplink": "1"}]}
            )

        # Reinstallation must restore charged usage and retain an unacknowledged reset.
        aid = (await service.list_items(self.state))["userPlans"][0]["id"]
        await service.reset_usage(self.state, aid, "10:in1")
        replacement = await provider.ingest("10", {**fresh, "generation": "b" * 32})
        assert replacement
        self.assertEqual(replacement["records"][0]["billed_bytes"], "300")
        self.assertEqual(replacement["records"][0]["remainder"], "1234")
        self.assertEqual(replacement["records"][0]["reset_sequence"], "0")
        await provider.ingest(
            "10",
            {
                **fresh,
                "generation": "b" * 32,
                "sequence": replacement["sequence"],
                "records": replacement["records"],
                "recovery_id": replacement["id"],
                "recovery_eligible": False,
            },
        )
        async with self.db.session() as session:
            usage = await session.scalar(select(models.PlanUsage))
            assert usage
            self.assertEqual(usage.billed_bytes, 300)
            self.assertIsNotNone(usage.reset_sequence)
            self.assertIsNone(usage.applied_reset_sequence)
        with self.assertRaises(Conflict):
            await provider.ingest("10", report)

    async def test_subscription_export_settings_and_link_expiry(self):
        from app.services.subscription import personal, settings

        await self.assigned()
        state = personal.SubscriptionResources(self.db, self.state, self.clients)
        with patch.object(link_origin, "subscription_origin", AsyncMock(return_value="https://shion.example.com")):
            first = await personal.links(state, "1")
            second = await personal.links(state, "1")
            self.assertEqual(first, second)
            token = first["formats"][0]["url"].split("/s/")[1].split("?")[0]
            self.assertEqual(await personal.resolve(state, token), "1")
            output = await personal.export(state, "1")
            self.assertEqual(len(output["nodes"]), 1, output)
            self.assertTrue(output["nodes"][0]["link"].startswith("trojan://"))
            for target in ["base64", "clash", "singbox"]:
                content, kind, _ = await personal.download_by_user(state, "1", target)
                self.assertTrue(content)
                self.assertTrue(kind)
            content, kind, headers = await personal.download_by_user(state, "1", "singbox", attachment=True)
            self.assertEqual(kind, "application/json")
            self.assertIn(".json", headers["content-disposition"])
            singbox = json.loads(content)
            self.assertTrue(any(item["type"] == "trojan" for item in singbox["outbounds"]))
            await personal.ensure_link(state, "1", rotate=True)
            with self.assertRaises(NotFound):
                await personal.resolve(state, token)
            async with self.db.session(write=True) as session:
                link = await session.scalar(select(SubscriptionLink))
                assert link
                token = link.token_secret
                link.expires_at = "2020-01-01T00:00:00Z"
            with self.assertRaises(NotFound):
                await personal.resolve(state, token)
            await personal.renew_link(state, "1")
            self.assertEqual(await personal.resolve(state, token), "1")
            payload = await settings.read(self.db)
            self.assertEqual(payload.link_minutes, 30)
            with self.assertRaises(ValidationError):
                SubscriptionTemplateSettings(link_minutes=-1)
            await settings.update(self.db, payload.model_copy(update={"link_minutes": 0}))
            async with self.db.session(write=True) as session:
                link = await session.scalar(select(SubscriptionLink))
                assert link
                link.expires_at = "2020-01-01T00:00:00Z"
            await personal.renew_link(state, "1")
            unlimited = await personal.links(state, "1")
            self.assertIsNone(unlimited["links_expires_at"])
            self.assertEqual(await personal.resolve(state, token), "1")
            await personal.ensure_link(state, "1", rotate=True)
            rotated = await personal.links(state, "1")
            self.assertIsNone(rotated["links_expires_at"])
            rotated_token = rotated["formats"][0]["url"].split("/s/")[1].split("?")[0]
            self.assertEqual(await personal.resolve(state, rotated_token), "1")
        payload = await settings.read(self.db)
        config = await settings.update(self.db, payload)
        self.assertEqual(config["template"], payload.template)
        self.assertTrue((await settings.preview_names(self.db, config["node_name_default_template"]))["examples"])

    async def test_router_end_to_end(self):
        from fastapi import FastAPI

        from app.api.audit import audit_intent
        from app.api.exceptions import register_exception_handlers
        from app.api.v1 import links as short_api
        from app.api.v1 import my_subscription, plans
        from app.api.v1.deps import require_admin
        from app.services.subscription import personal

        async with self.db.session(write=True) as session:
            session.add(
                models.ClientAuthorization(
                    client_id="10",
                    revision="50",
                    digest="a" * 64,
                    payload={},
                    report={"ip_policy_version": 1, "source_geoip": True},
                )
            )
        app = FastAPI()
        register_exception_handlers(app)
        subscription = personal.SubscriptionResources(self.db, self.state, self.clients)
        transport = SimpleNamespace(
            peers={"10": object()},
            call=AsyncMock(
                return_value={"status": "confirmed", "applied_revision": "50", "count": 0, "more": False, "items": []}
            ),
        )
        app.state.resources = SimpleNamespace(
            database=self.db,
            plans=self.state,
            subscription=subscription,
            clash=None,
            xray=SimpleNamespace(clients=self.clients, transport=transport),
            auth=self.auth,
            security=SecurityState(self.db),
        )
        app.dependency_overrides[require_admin] = lambda: {"sub": "1", "user": {"username": "first"}}
        app.dependency_overrides[audit_intent] = lambda: None
        app.dependency_overrides[deps.authenticate] = lambda: {"sub": "1"}
        app.include_router(plans.router, prefix="/api/v1")
        app.include_router(my_subscription.router, prefix="/api/v1")
        app.include_router(short_api.router)
        with (
            patch.object(link_origin, "subscription_origin", AsyncMock(return_value="https://shion.example.com")),
            TestClient(app) as client,
        ):

            def call(method, path, data=None, expected=200):
                response = client.request(method, path, json=data)
                self.assertEqual(response.status_code, expected, response.text)
                return response.json()["data"]

            self.assertEqual(client.head("/s/invalid").status_code, 404)
            schema = client.get("/openapi.json").json()
            self.assertNotIn("/api/v1/plans/settings/xray-authorization", schema["paths"])
            self.assertNotIn("/api/v1/plans/assignments/{assignment_id}/subscription", schema["paths"])
            payload = {"name": "HTTP", "inbounds": [{"key": "10:in1"}]}
            pid = call("POST", "/api/v1/plans", payload, 201)["id"]
            listed = call("GET", "/api/v1/plans")
            call("PUT", "/api/v1/plans/" + pid, {**payload, "expected_updated_at": listed["plans"][0]["updated_at"]})
            stamp = call("GET", "/api/v1/plans")["plans"][0]["updated_at"]
            call("PATCH", "/api/v1/plans/" + pid, {"description": "changed", "expected_updated_at": stamp})
            assignment = {"plan_id": pid, **period()}
            aid = call("PUT", "/api/v1/plans/users/1", assignment)["id"]
            call("GET", "/api/v1/plans/users/1/source-ips?key=10:in1")
            self.assertEqual(
                client.get("/api/v1/plans/users/1/source-ips?key=9223372036854775808:in1").status_code, 422
            )
            transport.call.assert_awaited_once()
            args = transport.call.await_args.args
            self.assertEqual(args[:3], ("10", "POST", "/api/v1/operations/source_ips"))
            transport.call.return_value = {"status": "confirmed", "binding": "a" * 32}
            call("POST", "/api/v1/plans/users/1/source-ips/release", {"key": "10:in1", "binding": "a" * 32})
            stamp = call("GET", "/api/v1/plans")["userPlans"][0]["updated_at"]
            call("PUT", f"/api/v1/plans/users/1/{aid}", {**assignment, "expected_updated_at": stamp})
            call("PATCH", f"/api/v1/plans/assignments/{aid}/enabled", {"enabled": False})
            call("POST", f"/api/v1/plans/assignments/{aid}/renew", {"days": 1})
            call("POST", f"/api/v1/plans/assignments/{aid}/usage/reset", {"key": "10:in1"})
            for path in ["/api/v1/plans/users/1/subscription/links", "/api/v1/my/subscription"]:
                call("GET", path)
            for prefix in ["/api/v1/plans/users/1/subscription", "/api/v1/my/subscription"]:
                call("POST", prefix + "/reset-link")
                call("POST", prefix + "/renew-link")
            self.assertEqual(client.post("/api/v1/my/subscription/export").status_code, 409)
            url = call("GET", "/api/v1/plans/users/1/subscription/links")["formats"][0]["url"]
            path = url.split("shion.example.com")[1]
            self.assertNotIn("?", path)
            self.assertEqual(len(path.rsplit("/", 1)[1]), 16)
            self.assertNotEqual(client.get(path).status_code, 200)
            call("PATCH", f"/api/v1/plans/assignments/{aid}/enabled", {"enabled": True})
            self.assertTrue(call("POST", "/api/v1/my/subscription/export")["nodes"])
            for ua, query, media in [
                ("Mihomo", "", "application/yaml"),
                ("Stash", "", "application/yaml"),
                ("curl", "", "text/plain"),
                ("curl", "?target=clash", "application/yaml"),
                ("Clash", "?target=base64", "text/plain"),
                ("SFA/1.14.8 (Android 15; sing-box 1.14.8)", "", "application/json"),
                ("curl", "?target=singbox", "application/json"),
            ]:
                delivered = client.get(path + query, headers={"User-Agent": ua}, follow_redirects=False)
                self.assertEqual(delivered.status_code, 200, delivered.text)
                self.assertIn(media, delivered.headers["content-type"])
                self.assertIn("profile-update-interval", delivered.headers)
            delivered = client.get(path)
            self.assertIn("expire=", delivered.headers["subscription-userinfo"])
            self.assertIn("total=", delivered.headers["subscription-userinfo"])
            response = client.get(path)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(client.head(url.split("shion.example.com")[1]).status_code, 200)
            async with self.db.session(write=True) as session:
                link = await session.scalar(select(SubscriptionLink))
                assert link
                link.expires_at = "2020-01-01T00:00:00Z"
            self.assertEqual(client.get(path).status_code, 404)
            call("POST", "/api/v1/my/subscription/renew-link")
            self.assertEqual(client.get(path).status_code, 200)
            call("POST", "/api/v1/my/subscription/reset-link")
            self.assertEqual(client.get(path).status_code, 404)
            call("DELETE", f"/api/v1/plans/assignments/{aid}")
            binding = call("PUT", "/api/v1/plans/users/1/inbounds", {"key": "10:in1", **period()})
            direct_url = call("GET", "/api/v1/my/subscription")["formats"][0]["url"]
            direct_response = client.get(direct_url.split("shion.example.com")[1])
            self.assertEqual(direct_response.status_code, 200)
            self.assertNotIn("subscription-userinfo", direct_response.headers)
            row = call("GET", "/api/v1/plans/direct-bindings")["bindings"][0]
            call("POST", "/api/v1/plans/users/1/rotate-credentials", {"expected_version": 0})
            call(
                "DELETE",
                f"/api/v1/plans/users/1/inbounds/{binding['id']}?expected_updated_at={quote(row['updated_at'])}",
            )
            call("DELETE", "/api/v1/plans/" + pid)

    async def test_portal_http_cookie_csrf_and_session_isolation(self):
        from fastapi import FastAPI

        from app.api.audit import audit_intent
        from app.api.exceptions import register_exception_handlers
        from app.api.v1 import my_subscription
        from app.services.subscription import personal

        await self.assigned()
        with patch.object(link_origin, "subscription_origin", AsyncMock(return_value="https://shion.example.com")):
            url = await portal.user_link(self.db, "1")
        entered = await portal.enter(self.auth, url.split("token=")[1], issue=True)
        assert entered
        token, _ = entered
        claims = await portal.verify(self.auth, token)
        app = FastAPI()
        register_exception_handlers(app)
        app.state.resources = SimpleNamespace(
            database=self.db,
            auth=self.auth,
            security=SecurityState(self.db),
            subscription=personal.SubscriptionResources(self.db, self.state, self.clients),
        )
        app.dependency_overrides[audit_intent] = lambda: None
        app.include_router(my_subscription.router, prefix="/api/v1")
        headers = {
            "x-shion-portal": "1",
            "x-shion-session": claims["session_id"],
            "x-shion-request": "1",
            "x-csrf-token": claims["csrf_token"],
            "origin": "http://testserver",
        }
        with (
            patch.object(link_origin, "subscription_origin", AsyncMock(return_value="https://shion.example.com")),
            TestClient(app) as client,
        ):
            client.cookies.set("shion_portal_http_session", token)
            response = client.get("/api/v1/my/subscription", headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            denied = client.post("/api/v1/my/subscription/reset-link", headers={**headers, "x-csrf-token": "bad"})
            self.assertEqual(denied.status_code, 403)
            self.assertEqual(
                client.post(
                    "/api/v1/my/subscription/reset-link", headers={**headers, "origin": "https://evil.example"}
                ).status_code,
                403,
            )
            accepted = client.post("/api/v1/my/subscription/reset-link", headers=headers)
            self.assertEqual(accepted.status_code, 200, accepted.text)
            self.assertEqual(
                client.get("/api/v1/my/subscription", headers={**headers, "x-shion-session": "wrong"}).status_code, 403
            )
            self.assertEqual(client.get("/api/v1/my/subscription").status_code, 401)
        await portal.revoke(self.db, "1")
        with self.assertRaises(Unauthorized):
            await portal.verify(self.auth, token)

    async def test_export_rejects_concurrent_credential_rotation(self):
        from app.services.subscription import personal

        await self.assigned()
        state = personal.SubscriptionResources(self.db, self.state, self.clients)
        original = personal.generate_subscription

        async def rotate_after_generation(*args, **kwargs):
            result = await original(*args, **kwargs)
            await direct.rotate(self.db, "1", 0)
            return result

        with patch.object(personal, "generate_subscription", rotate_after_generation):
            with self.assertRaises(Conflict):
                await personal.export(state, "1")


@pytest.mark.parametrize(
    "changes,record_changes",
    [
        ({"sequence": True}, {}),
        ({"sequence": "-1"}, {}),
        ({}, {"state": []}),
        ({}, {"period_start": "2026-01-01T00:00:00"}),
        ({}, {"uplink": "-1"}),
        ({}, {"connections": True}),
    ],
)
def test_ledger_invalid_boundary(changes, record_changes):
    from app.common.errors import Invalid
    from app.services.plans.ledger import validate_report

    row = {
        "user_uuid": "test-user",
        "inbound_id": "40",
        "uplink": "0",
        "downlink": "0",
        "billed_bytes": "0",
        "reset_sequence": "0",
        "remainder": "0",
        "connections": 0,
        "state": "active",
        "period_start": "2026-01-01T00:00:00Z",
        "next_reset": "2026-02-01T00:00:00Z",
        **record_changes,
    }
    data = {
        "ledger_protocol": 1,
        "storage_error": False,
        "generation": "a" * 32,
        "sequence": "1",
        "records": [row],
        **changes,
    }
    with pytest.raises(Invalid):
        validate_report(data)
