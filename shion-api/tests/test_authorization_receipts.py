"""Authorization receipts and encrypted grants share one authoritative row."""

import json
from datetime import UTC, datetime
from unittest.mock import patch

from sqlalchemy.orm import Session
from support import DomainCase, production_authorization, required_row

from app.common.errors import Invalid
from app.models import Client, ClientRuntime, XrayPublication, XrayVersion
from app.models.plans import ClientAuthorization
from app.schemas.authorization import AuthorizationReceipt, LeaseSettings
from app.services.fleet import clients
from app.services.plans.authorization import PlansAuthorizationProvider
from app.services.system import settings
from app.services.xray import policies as authorization
from app.services.xray import service as xray


class AuthorizationTests(DomainCase):
    async def ingest(self):
        state = production_authorization(self)
        await authorization.ingest(state, "1", {"records": [], "ledger_protocol": 1, "storage_error": False})
        return state

    async def test_receipt_reads_authority_and_is_deleted_with_client(self):
        state = await self.ingest()
        grant = await authorization.authorization(state, "1")
        assert isinstance(state.provider, PlansAuthorizationProvider)
        self.assertIn("1", state.provider.state.compiled_auth)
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
        self.assertNotIn("1", state.provider.state.compiled_auth)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(ClientRuntime, "1"))
            self.assertIsNone(session.get(ClientAuthorization, "1"))

    async def test_cached_authorization_is_read_only(self):
        state = await self.ingest()
        first = await authorization.authorization(state, "1")
        self.sessions.clear()
        with (
            patch("app.services.plans.authorization.configuration", side_effect=AssertionError("recompiled")),
            patch("app.services.plans.authorization.encode", side_effect=AssertionError("serialized")),
        ):
            self.assertEqual(await authorization.authorization(state, "1"), first)
        self.assertEqual(self.sessions, [(False, None)])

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

    async def test_exchange_renews_without_second_plan_write_and_reloads_after_sql_change(self):
        self.state.authorization = await self.ingest()
        usage = {
            "records": [],
            "ledger_protocol": 1,
            "storage_error": False,
            "client_traffic_days": {},
        }
        payload = {"state": self.status(), "usage": usage}
        first = (await xray.exchange(self.state, "1", payload))["authorization"]
        assert isinstance(first, dict)
        self.assertIn("entries", first)
        payload["known_authorization_revision"] = first["revision"]
        self.sessions.clear()
        lease = (await xray.exchange(self.state, "1", payload))["authorization"]
        assert isinstance(lease, dict)
        self.assertTrue(lease["lease_only"])
        self.assertNotIn("entries", lease)
        self.assertNotIn("client_traffic", lease)
        self.assertEqual(self.sessions.count((True, ("plans", "client:1"))), 1)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE clients SET traffic_limit_bytes=1234 WHERE id=1")
        changed = (await xray.exchange(self.state, "1", payload))["authorization"]
        assert isinstance(changed, dict)
        self.assertNotEqual(first["revision"], changed["revision"])
        self.assertNotIn("lease_only", changed)
        self.assertIn("entries", changed)
        self.assertEqual(changed["client_traffic"]["limit_bytes"], "1234")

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
