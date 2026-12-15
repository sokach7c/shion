"""Agent ↔ master Xray exchange, observation, scheduling and WebSocket RPC."""

import asyncio
import base64
import gzip
import hashlib
import json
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
    XrayPublication,
    XrayVersion,
)
from app.schemas.authorization import AuthorizationReceipt, LeaseSettings
from app.schemas.persistent_settings import GeoDataSetting
from app.services.fleet import clients
from app.services.system import settings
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


class SchedulingTests(MemoryCase):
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
            patch("app.services.xray._commands.asyncio.sleep", side_effect=exchange_arrived),
        ):
            result = await asyncio.wait_for(xray.force_authorization_sync(self.state, "1"), 1)
        self.assertTrue(result["confirmed"])
        send.assert_awaited_with("xray_wake", {})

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


class AuthorizationTests(DomainCase):
    async def ingest(self):
        state = production_authorization(self)
        await authorization.ingest(state, "1", {"records": [], "ledger_protocol": 1, "storage_error": False})
        return state

    async def test_receipt_reads_authority_and_is_deleted_with_client(self):
        state = await self.ingest()
        grant = await authorization.authorization(state, "1")
        with self.engine.connect() as connection:
            payload, report = connection.exec_driver_sql(
                "SELECT payload, report FROM client_authorizations WHERE client_id=1"
            ).one()
        self.assertTrue(payload.startswith("shion:v1:plans.authorization:"))
        self.assertEqual(json.loads(report)["ledger_protocol"], 1)
        async with self.db.session() as session:
            receipt = await authorization.read_report(session, "1")
            self.assertEqual(receipt.revision, grant["revision"])
            self.assertEqual(receipt.report, json.loads(report))
            self.assertEqual(await authorization.read_report(session, "2"), AuthorizationReceipt())
        await clients.remove(self.clients, "1")
        with Session(self.engine) as session:
            self.assertIsNone(session.get(ClientRuntime, "1"))
            self.assertIsNone(session.get(ClientAuthorization, "1"))

    async def test_only_latest_publication_supplies_entries(self):
        state = await self.ingest()
        with Session(self.engine) as session:
            session.delete(required_row(session, XrayPublication, "10"))
            session.commit()
        self.assertEqual((await authorization.authorization(state, "1"))["entries"], [])
        with Session(self.engine) as session:
            for number, tag in enumerate(("running", "cached", "target"), start=2):
                editor = {"inbounds": [{"enable": True, "id": tag, "tag": tag, "protocol": "trojan"}]}
                session.add(
                    XrayVersion(
                        client_id="1",
                        version=number,
                        editor=editor,
                        config="{}",
                        digest="a" * 64,
                        actor="test",
                        description="",
                    )
                )
                session.add(XrayPublication(id=str(number), client_id="1", version=number, status="pending", report={}))
            session.commit()
        grant = await authorization.authorization(state, "1")
        self.assertEqual([entry["key"] for entry in grant["entries"]], ["1:target"])
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, ClientAuthorization, "1").payload["entries"], grant["entries"])

    async def test_lower_interface_counters_receive_full_grant_on_same_revision(self):
        self.state.authorization = await self.ingest()
        day = str(int(datetime.now(UTC).timestamp()) // 86400)
        usage = {
            "records": [],
            "ledger_protocol": 1,
            "storage_error": False,
            "client_traffic_days": {day: {"rx": "50", "tx": "25"}},
        }
        payload = {"state": self.status(), "usage": usage}
        first = (await xray.exchange(self.state, "1", payload))["authorization"]
        assert isinstance(first, dict)
        payload["known_authorization_revision"] = first["revision"]
        payload["usage"] = {**usage, "client_traffic_days": {}, "client_traffic_sample_error": True}
        again = (await xray.exchange(self.state, "1", payload))["authorization"]
        self.assertEqual(again, first)
        async with self.db.session() as session:
            receipt = await authorization.read_report(session, "1")
            self.assertTrue(receipt.report["client_traffic_sample_error"])

    async def test_maintenance_grace_only_applies_in_maintenance(self):
        state = await self.ingest()
        await settings.write_setting(
            self.db, "xray.lease", LeaseSettings(offline_tolerance_seconds=900, maintenance_grace_seconds=7200)
        )
        with patch("app.services.plans.authorization.new_id", side_effect=["501", "502", "503"]):
            normal = await authorization.authorization(state, "1")
            same = await authorization.authorization(state, "1")
            self.assertEqual(normal["revision"], same["revision"])
            with Session(self.engine) as session:
                required_row(session, Client, "1").maintenance = True
                session.commit()
            maintenance = await authorization.authorization(state, "1")
            with Session(self.engine) as session:
                required_row(session, Client, "1").maintenance = False
                session.commit()
            restored = await authorization.authorization(state, "1")
        self.assertEqual([v["offline_tolerance_seconds"] for v in (normal, maintenance, restored)], [900, 7200, 900])
        self.assertNotEqual(normal["revision"], maintenance["revision"])

    async def test_invalid_ledger_persists_safe_error(self):
        state = await self.ingest()
        with self.assertRaises(Invalid):
            await authorization.ingest(state, "1", {"records": [{"secret": "never acknowledge billing"}]})
        async with self.db.session() as session:
            receipt = await authorization.read_report(session, "1")
        self.assertEqual(receipt.report["ledger_error"], "invalid_ledger_protocol")
        self.assertNotIn("secret", receipt.model_dump_json())
