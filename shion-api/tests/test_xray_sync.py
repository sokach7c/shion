"""Agent ↔ master Xray exchange, observation, scheduling and WebSocket RPC."""

import asyncio
import base64
import gzip
import hashlib
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy.orm import Session
from support import DomainCase, MemoryCase, production_authorization, required_row

from app.common.errors import Conflict, Invalid
from app.models import (
    Client,
    ClientAuthorization,
    ClientRuntime,
    Task,
    XrayPublication,
    XrayVersion,
)
from app.schemas.authorization import LeaseSettings
from app.schemas.persistent_settings import GeoDataSetting
from app.services.fleet import clients, config_sync, upgrades
from app.services.system.settings import read_setting, write_setting
from app.services.xray import policies as authorization
from app.services.xray import service as xray


class ExchangeTests(MemoryCase):
    async def test_lease_only_requires_canonical_matching_revision(self):
        _, _, compile_grant = self.exchange_mocks()
        grant = {
            "revision": "42",
            "entries": [],
            "client_traffic": {"limit_bytes": "100"},
            "offline_tolerance_seconds": 900,
            "offline_action": "keep_running",
        }
        compile_grant.return_value = grant
        payload: dict[str, Any] = {"state": self.status(), "usage": {"records": []}}
        for flags in (
            {},
            *({"known_authorization_revision": rev} for rev in (42, "042", "", "41")),
        ):
            result = await xray.exchange(self.state, "1", {**payload, **flags})
            self.assertEqual(result["authorization"], grant)
        payload["known_authorization_revision"] = "42"
        result = await xray.exchange(self.state, "1", payload)
        self.assertEqual(
            result["authorization"],
            {
                "revision": "42",
                "lease_only": True,
                "offline_tolerance_seconds": 900,
                "offline_action": "keep_running",
            },
        )
        self.assertNotIn("lease_only", grant)

    async def test_ingest_does_not_mutate_grant(self):
        _, ingest, grant = self.exchange_mocks()
        payload = {"state": self.status(), "usage": {"records": []}}
        result = await xray.exchange(self.state, "1", payload)
        self.assertEqual(result["authorization"], {"revision": "g1"})
        self.assertEqual(grant.return_value, {"revision": "g1"})
        grant.reset_mock()
        for error in (Invalid("rejected"), ValueError(), TypeError(), KeyError()):
            ingest.side_effect = error
            self.assertIsNone((await xray.exchange(self.state, "1", payload))["authorization"])
        grant.assert_not_awaited()

    async def test_ingest_conflict_forces_full_grant_until_report_recovers(self):
        _, ingest, grant = self.exchange_mocks()
        grant.return_value = {
            "revision": "42",
            "entries": [],
            "offline_tolerance_seconds": 900,
            "offline_action": "keep_running",
        }
        payload = {"state": self.status(), "usage": {"records": []}, "known_authorization_revision": "42"}
        ingest.side_effect = Conflict("rejected", code="invalid_ledger_time")
        result = await xray.exchange(self.state, "1", payload)
        self.assertEqual(result["authorization"], grant.return_value)
        self.assertEqual(result["authorization_error_code"], "invalid_ledger_time")
        self.assertEqual(self.state.failures.entries["1", "agent_sync"]["stage"], "ingest_usage")
        self.assertNotIn("1", self.state.sync_success)
        ingest.side_effect = None
        result = await xray.exchange(self.state, "1", payload)
        renewal = result["authorization"]
        assert isinstance(renewal, dict)
        self.assertTrue(renewal["lease_only"])
        self.assertNotIn(("1", "agent_sync"), self.state.failures.entries)
        self.assertIn("1", self.state.sync_success)

    async def test_control_reads_back_state_over_rpc(self):
        for action in ("start", "stop", "restart"):
            running = action != "stop"
            call = AsyncMock(side_effect=[{}, self.status(running=running, stopped=not running)])
            with patch.object(self.transport, "call", call):
                result = await xray.control(self.state, {"client_id": "1", "action": action})
            self.assertEqual(result["running"], running)
            self.assertEqual(self.state.observed["1"][1]["running"], running)
            self.assertEqual(
                [c.args for c in call.await_args_list],
                [("1", "POST", f"/api/v1/xray/{action}"), ("1", "GET", "/api/v1/xray")],
            )

    async def test_busy_exchange_does_not_observe_ingest_or_mark_success(self):
        _, ingest, grant = self.exchange_mocks()
        with patch.object(xray, "observe") as observe:
            async with xray.lock(self.state, "1"):
                result = await asyncio.wait_for(xray.exchange(self.state, "1", {"state": self.status()}), 1)
        self.assertEqual(result, {"geodata": None})
        observe.assert_not_awaited()
        ingest.assert_not_awaited()
        grant.assert_not_awaited()
        self.assertNotIn("1", self.state.sync_success)

    async def test_concurrent_exchange_never_writes_ledger_twice(self):
        _, ingest, _ = self.exchange_mocks()
        entered, release = asyncio.Event(), asyncio.Event()

        async def blocked(*args):
            self.assertTrue(xray.lock(self.state, "1").locked())
            entered.set()
            await release.wait()

        ingest.side_effect = blocked
        first = asyncio.create_task(xray.exchange(self.state, "1", {"state": self.status(), "usage": {}}))
        await asyncio.wait_for(entered.wait(), 1)
        second = await asyncio.wait_for(xray.exchange(self.state, "1", {"state": self.status()}), 1)
        self.assertNotIn("authorization", second)
        self.assertNotIn("1", self.state.sync_success)
        release.set()
        result = await first
        self.assertEqual(result["authorization"], {"revision": "g1"})
        ingest.assert_awaited_once()
        self.assertIn("1", self.state.sync_success)

    async def test_failed_response_does_not_mark_grant_delivered(self):
        self.exchange_mocks()
        with patch.object(xray, "notification_in_session", side_effect=RuntimeError("db offline")):
            with self.assertRaises(RuntimeError):
                await xray.exchange(self.state, "1", {"state": self.status()})
        self.assertNotIn("1", self.state.sync_success)

    async def test_lock_acquired_during_geo_read_is_rechecked(self):
        geo, ingest, _ = self.exchange_mocks()
        operation = xray.lock(self.state, "1")

        async def configuration(*args):
            await operation.acquire()
            return {}

        geo.side_effect = configuration
        try:
            result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": ["geoip"]})
        finally:
            operation.release()
        self.assertNotIn("authorization", result)
        ingest.assert_not_awaited()


class ObserveTests(MemoryCase):
    async def test_retired_pending_does_not_confirm_unapplied_revision(self):
        status = self.status(desired_revision="10", retired_revision="10", publication_stage="retired")
        await xray.observe(self.state, "1", status)
        with Session(self.engine) as session:
            publication = required_row(session, XrayPublication, "10")
            self.assertTrue(publication.report["delivery_retired"])
            self.assertEqual(publication.status, "superseded")

    async def test_reject_invalid_receipts_and_recover_from_contradiction(self):
        for changes in (
            {"authorization_until": {}},
            {"authorization_until": "2030-01-01T00:00:00"},
            {"core_version": ["test"]},
            {"core_version": "a" * 65},
            {"sync_status": "applying"},
            {"sync_status": "failed", "publication_stage": "failed", "received_hash": "b" * 64},
            {"sync_status": "applying", "publication_stage": "failed", "received_hash": "a" * 64},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                await xray.observe(self.state, "1", self.status(desired_revision="10", **changes))
        with Session(self.engine) as session:
            publication = required_row(session, XrayPublication, "10")
            self.assertEqual(publication.status, "pending")
            publication.status, publication.report = "failed", {"publication_stage": "failed"}
            session.commit()
        await xray.observe(
            self.state,
            "1",
            self.status(
                desired_revision="10",
                cached_revision="10",
                applied_revision="10",
                running=True,
                stopped=False,
                sync_status="applied",
                publication_stage="applied",
                config_hash="a" * 64,
                received_hash="a" * 64,
            ),
        )
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").status, "applied")

    async def test_unchanged_and_volatile_heartbeats_only_open_read_sessions(self):
        status = self.status(authorization_until="2030-01-01T08:00:00+08:00")
        await xray.observe(self.state, "1", status)
        self.sessions.clear()
        for _ in range(5):
            await xray.observe(self.state, "1", status)
        await xray.observe(self.state, "1", {**status, "authorization_until": "2030-01-02T00:00:00Z"})
        self.assertEqual(self.sessions, [(False, None)] * 6)
        self.assertEqual(self.state.observed["1"][1]["authorization_until"], "2030-01-02T00:00:00.000Z")
        with Session(self.engine) as session:
            self.assertEqual(
                required_row(session, XrayPublication, "10").report["runtime"]["authorization_until"],
                "2030-01-01T00:00:00.000Z",
            )

    async def test_stable_change_and_expired_interval_persist(self):
        await xray.observe(self.state, "1", self.status(authorization_until="2030-01-01T00:00:00Z"))
        for status in (
            self.status(core_version="26.11.9"),
            self.status(core_version="26.11.9", authorization_until="2030-01-02T00:00:00Z"),
        ):
            self.state.persisted_reports["1"] = ("10", time.monotonic() - 61)
            self.sessions.clear()
            await xray.observe(self.state, "1", status)
            self.assertEqual(self.sessions, [(False, None), (True, "client:1")])
        with Session(self.engine) as session:
            self.assertEqual(
                required_row(session, XrayPublication, "10").report["runtime"]["authorization_until"],
                "2030-01-02T00:00:00.000Z",
            )

    async def test_publication_is_revalidated_under_write_transaction(self):
        original = xray._observed_publication
        calls = 0

        async def reread(session, cid, clean, data):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise ValueError("target changed; invalid confirmation")
            return await original(session, cid, clean, data)

        with patch.object(xray, "_observed_publication", side_effect=reread), self.assertRaises(ValueError):
            await xray.observe(self.state, "1", self.status())
        self.assertEqual(calls, 2)
        self.assertNotIn("1", self.state.persisted_reports)
        self.assertNotIn("1", self.state.observed)
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").report, {})

    async def test_failed_commit_does_not_advance_persistence_clock(self):
        self.fail_commit = True
        with self.assertRaises(RuntimeError):
            await xray.observe(self.state, "1", self.status())
        self.assertNotIn("1", self.state.persisted_reports)


class SchedulingTests(MemoryCase):
    async def test_wake_relays_before_caller_and_retry_failed_wake_on_next_scan(self):
        with Session(self.engine) as session:
            required_row(session, XrayVersion, "101").editor = {
                "outbounds": [{"enabled": True, "target": {"kind": "inbound", "clientId": "2", "resourceId": "in"}}]
            }
            session.commit()
        self.clients.seen["1"] = self.clients.seen["2"] = time.monotonic()
        order = []
        caller = AsyncMock(side_effect=lambda *args: order.append(("1", *args)))
        relay = AsyncMock(side_effect=lambda *args: order.append(("2", *args)))
        self.transport.peers.update({"1": Mock(send=caller), "2": Mock(send=relay)})
        self.transport.call = AsyncMock()
        await xray.notify_published(self.state, "1")
        self.assertEqual(order, [("2", "xray_wake", {}), ("1", "xray_wake", {})])
        self.transport.call.assert_not_awaited()
        caller.side_effect = ConnectionError()
        await xray.notify_publication(self.state, "1")
        self.transport.call.assert_not_awaited()
        caller.side_effect = None
        await xray.notify_publication(self.state, "1")
        self.clients.seen["1"] = time.monotonic() - 91
        await xray.notify_publication(self.state, "1")
        self.assertEqual(caller.await_count, 3)
        self.assertFalse(await self.transport.xray_wake("offline"))

    async def test_force_sync_waits_for_fresh_exchange_after_wake(self):
        self.clients.seen["1"] = time.monotonic()
        send = AsyncMock()
        self.transport.peers["1"] = Mock(send=send)
        report = {}
        self.state.authorization.provider.receipt = AsyncMock(return_value=SimpleNamespace(report=report, revision="1"))

        async def exchange_arrived(seconds):
            self.state.observed["1"] = time.monotonic(), self.status(offline_protection=False)
            self.state.sync_success["1"] = time.monotonic()
            report["reported_at"] = datetime.now(UTC).isoformat()

        with (
            patch("app.services.xray._commands.asyncio.sleep", side_effect=exchange_arrived) as wait,
        ):
            result = await asyncio.wait_for(xray.force_authorization_sync(self.state, "1"), 1)
        self.assertTrue(result["confirmed"])
        wait.assert_awaited_once_with(2)
        send.assert_awaited_with("xray_wake", {})
        self.assertEqual(send.await_count, 2)

    async def test_background_scan_only_wakes_online_pending_clients(self):
        send = AsyncMock()
        self.transport.peers["1"] = Mock(send=send)
        self.transport.call = AsyncMock()
        self.clients.seen["1"] = time.monotonic()
        await config_sync.synchronize(self.state)
        send.assert_awaited_once_with("xray_wake", {})
        self.state.observed["1"] = time.monotonic(), self.status(desired_revision="10")
        await config_sync.synchronize(self.state)
        send.assert_awaited_once()
        self.transport.call.assert_not_awaited()

    async def test_inbound_geoip_drives_first_sync_and_diagnosis(self):
        await write_setting(self.db, "geodata.config", GeoDataSetting(revision="initialized"))
        with Session(self.engine) as session:
            target = required_row(session, XrayVersion, "101")
            target.editor = {
                "inbounds": [
                    {"enable": True, "ipFilter": {"mode": "allow", "entries": ["geoip:cn", "192.0.2.1/32"]}},
                    {"enable": True, "ipFilter": {"mode": "deny", "entries": ["geoip:jp", "geoip:cn"]}},
                    {"enable": False, "ipFilter": {"mode": "deny", "entries": ["geoip:us"]}},
                ]
            }
            session.commit()
        geo, _, _ = self.exchange_mocks()
        result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": ["geoip"]})
        geo.assert_awaited_once_with(self.db, "1")
        self.assertEqual(result["geodata"], geo.return_value)
        state = await xray.get_state(self.state, "1")
        self.assertEqual(state["geodata_required"], {"geoip": ["CN", "JP"]})
        self.assertFalse(state["geodata_ready"])

    async def test_get_state_preserves_overdue_error_code(self):
        self.clients.seen["1"] = time.monotonic()
        with Session(self.engine) as session:
            required_row(session, XrayPublication, "10").created_at = "2020-01-01T00:00:00.000Z"
            session.commit()
        with patch.object(xray._geodata_service, "agent_configuration_in_session", return_value={}):
            result = await xray.get_state(self.state, "1")
        self.assertTrue(result["confirmation_overdue"])
        self.assertEqual(result["error_code"], "publication_unconfirmed")

    async def test_notify_published_syncs_relay_targets_before_notifying_caller(self):
        with Session(self.engine) as session:
            session.add(
                Client(
                    id="3",
                    name="relay-offline",
                    token_hash="3" * 64,
                    token_ciphertext="c",
                    runtime=ClientRuntime(id="3"),
                )
            )
            target = required_row(session, XrayVersion, "101")
            target.editor = {
                "outbounds": [
                    {"enabled": True, "target": {"kind": "inbound", "clientId": "2", "resourceId": "in-b"}},
                ],
                "rules": [
                    {"enabled": True, "outboundTarget": {"kind": "inbound", "clientId": "3", "resourceId": "in-c"}},
                ],
            }
            session.commit()
        self.clients.seen["2"] = time.monotonic()
        self.transport.peers["2"] = cast(Any, object())
        order: list[tuple[str, str]] = []

        async def fake_wake(cid):
            order.append(("wake", cid))
            return True

        async def fake_notify(state, cid):
            order.append(("notify", cid))

        with (
            patch.object(self.transport, "xray_wake", side_effect=fake_wake),
            patch.object(xray, "notify_publication", side_effect=fake_notify),
        ):
            await xray.notify_published(self.state, "1")
        self.assertEqual(order, [("wake", "2"), ("notify", "1")])


class PublicationRecoveryTests(MemoryCase):
    async def test_pull_gzip_is_opt_in_and_uses_utf8_byte_threshold(self):
        for size in (4096, 4097):
            text = '"界' + "a" * (size - 5) + '"'
            raw = text.encode()
            digest = hashlib.sha256(raw).hexdigest()
            with Session(self.engine) as session:
                version = required_row(session, XrayVersion, "101")
                version.config, version.digest = text, digest
                session.commit()
            for flags in ({}, {"encoding": "gzip"}):
                result = await xray.exchange(self.state, "1", {"revision": "10", **flags})
                publication = result["publication"]
                assert isinstance(publication, dict)
                self.assertEqual(publication["config_hash"], digest)
                if flags and size > 4096:
                    self.assertNotIn("config", publication)
                    self.assertEqual(gzip.decompress(base64.b64decode(publication["config_gzip"], validate=True)), raw)
                else:
                    self.assertNotIn("config_gzip", publication)
                    self.assertEqual(publication["config"], text)
        for flags in ({"encoding": "br"}, {"unexpected": True}):
            with self.assertRaises(Invalid):
                await xray.pull_publication(self.state, "1", {"revision": "10", **flags})
        with patch("app.services.xray._synchronization.LIMIT", 100), self.assertRaises(Invalid):
            await xray.pull_publication(self.state, "1", {"revision": "10", "encoding": "gzip"})

    async def test_unknown_publication_notifies_pulls_and_accepts_progress(self):
        with Session(self.engine) as session:
            required_row(session, XrayPublication, "10").status = "unknown"
            session.commit()
        async with self.db.session() as session:
            notice = await xray.notification_in_session(session, "1", {"desired_revision": "10"})
        self.assertEqual(notice, {"revision": "10", "config_hash": "a" * 64})
        result = await xray.pull_publication(self.state, "1", {"revision": "10"})
        publication = result["publication"]
        assert isinstance(publication, dict)
        self.assertEqual(publication["revision"], "10")
        await xray.observe(
            self.state,
            "1",
            self.status(
                desired_revision="10",
                sync_status="applying",
                publication_stage="received",
                received_hash="a" * 64,
            ),
        )
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").status, "applying")

    async def test_unknown_does_not_revive_superseded_or_retired_publications(self):
        for status, report in (("superseded", {}), ("unknown", {"delivery_retired": True})):
            with self.subTest(status=status, report=report):
                with Session(self.engine) as session:
                    publication = required_row(session, XrayPublication, "10")
                    publication.status, publication.report = status, report
                    session.commit()
                async with self.db.session() as session:
                    self.assertIsNone(await xray.notification_in_session(session, "1", None))
                self.assertEqual(
                    await xray.pull_publication(self.state, "1", {"revision": "10"}), {"publication": None}
                )


class AuthorizationFreshnessTests(DomainCase):
    async def test_compile_without_receipt_and_with_stale_storage_error(self):
        state = production_authorization(self)
        first = await authorization.authorization(state, "1")
        with Session(self.engine) as session:
            row = required_row(session, ClientAuthorization, "1")
            row.report = {
                "reported_at": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
                "ledger_error": "ledger_storage_error",
            }
            session.commit()
        self.assertEqual(await authorization.authorization(state, "1"), first)

    async def test_explicit_stop_survives_partial_lease_update(self):
        from app.api.v1.system_settings import save_lease_settings

        state = production_authorization(self)
        default_grant = await authorization.authorization(state, "1")
        self.assertEqual(default_grant["offline_action"], "keep_running")

        await write_setting(
            self.db,
            "xray.lease",
            LeaseSettings(offline_tolerance_seconds=900, maintenance_grace_seconds=60, offline_action="stop"),
        )
        # A partial lease update must preserve the offline action.
        response = await save_lease_settings(
            self.db,
            LeaseSettings.model_validate({"offline_tolerance_seconds": 1200, "maintenance_grace_seconds": 60}),
        )
        assert response.data is not None
        self.assertEqual(response.data["offline_action"], "stop")
        self.assertEqual((await read_setting(self.db, "xray.lease", LeaseSettings)).offline_action, "stop")

        strict_grant = await authorization.authorization(state, "1")
        self.assertEqual(strict_grant["offline_action"], "stop")
        self.assertEqual(strict_grant["offline_tolerance_seconds"], 1200)


class VersionReportHookTests(MemoryCase):
    def seed_upgrade(self):
        with Session(self.engine) as session:
            session.add(
                Task(
                    id="900",
                    kind="agent.upgrade",
                    source="system",
                    status="interrupted",
                    payload={"client_id": "1", "version": "v1.2.3"},
                    result={},
                    lock_key="agent.upgrade:1",
                    finished_at="2020-01-01T00:00:00.000Z",
                )
            )
            session.commit()
        upgrades.UpgradeState(self.db, self.clients, self.transport, Mock(), Mock(), self.tasks)
        self.assertEqual(self.clients.version_listeners, [upgrades.confirm_reported_version])

    async def test_report_without_upgrade_subscriber_still_updates_runtime(self):
        await clients.ingest(self.clients, "1", "system", {"agent_version": "v1.2.3"})
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, ClientRuntime, "1").agent_version, "v1.2.3")

    async def test_upgrade_confirmation_shares_report_transaction(self):
        self.seed_upgrade()
        for kind in ("system", "heartbeat"):
            with self.subTest(kind=kind):
                self.sessions.clear()
                await clients.ingest(self.clients, "1", kind, {"agent_version": "v1.2.3"})
                self.assertEqual(self.sessions, [(True, "client:1")])
                with Session(self.engine) as session:
                    runtime = required_row(session, ClientRuntime, "1")
                    task = required_row(session, Task, "900")
                    self.assertEqual(runtime.agent_version, "v1.2.3")
                    self.assertEqual(task.status, "interrupted")
                    self.assertEqual(task.result["version_confirmation"]["version"], "v1.2.3")

    async def test_hook_failure_rolls_back_runtime_and_confirmation(self):
        self.seed_upgrade()

        async def reject(session, cid, version, observed_at):
            task = await session.get(Task, "900")
            self.assertEqual(task.result["version_confirmation"]["version"], version)
            raise RuntimeError("reject report")

        clients.on_version_report(self.clients, reject)
        with self.assertRaisesRegex(RuntimeError, "reject report"):
            await clients.ingest(self.clients, "1", "heartbeat", {"agent_version": "v1.2.3"})
        with Session(self.engine) as session:
            self.assertIsNone(required_row(session, ClientRuntime, "1").agent_version)
            self.assertEqual(required_row(session, Task, "900").result, {})
        self.assertNotIn("1", self.clients.seen)
        self.assertNotIn("1", self.clients.persisted)

    async def test_reports_without_version_do_not_invoke_hook(self):
        callback = AsyncMock()
        clients.on_version_report(self.clients, callback)
        await clients.ingest(self.clients, "1", "heartbeat", {"hostname": "node"})
        await clients.ingest(self.clients, "1", "traffic", {"agent_version": "v1.2.3"})
        callback.assert_not_awaited()
