"""Authorization receipts stored on client runtime."""

import json
from unittest.mock import patch

import sqlalchemy as sa
from sqlalchemy.orm import Session
from support import DomainCase, production_authorization, required_row

from app.common.errors import Invalid, NotFound
from app.models import Client, ClientRuntime, Setting
from app.schemas.authorization import LeaseSettings
from app.services.fleet import clients
from app.services.system import settings
from app.services.xray import policies as authorization


class AuthorizationTests(DomainCase):
    async def ingest(self):
        state = production_authorization(self)
        recovery = await authorization.ingest(
            state,
            "1",
            {
                "records": [],
                "generation": "a" * 32,
                "sequence": "1",
                "ledger_protocol": 1,
                "storage_error": False,
                "recovery_eligible": True,
            },
        )
        assert recovery is not None
        await authorization.ingest(
            state,
            "1",
            {
                "records": recovery["records"],
                "generation": "a" * 32,
                "sequence": recovery["sequence"],
                "recovery_id": recovery["id"],
                "ledger_protocol": 1,
                "storage_error": False,
            },
        )
        return state

    async def test_receipt_owned_by_runtime_and_deleted_with_client(self):
        await self.ingest()
        with Session(self.engine) as session:
            row = required_row(session, ClientRuntime, "1")
            self.assertEqual(row.authorization_receipt["report"]["generation"], "a" * 32)
            self.assertEqual(list(session.scalars(sa.select(Setting))), [])
        with self.engine.connect() as connection:
            raw = connection.exec_driver_sql("SELECT authorization_receipt FROM client_runtime WHERE id=1").scalar_one()
        # Receipts carry no secrets: stored as plain JSON so operators can inspect them.
        self.assertEqual(json.loads(raw)["report"]["generation"], "a" * 32)
        await clients.remove(self.clients, "1")
        with self.assertRaises(NotFound):
            async with self.db.session() as session:
                await authorization.read_report(session, "1")
        with Session(self.engine) as session:
            self.assertIsNone(session.get(ClientRuntime, "1"))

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

    async def test_invalid_ledger_persists_safe_error_on_runtime_only(self):
        state = await self.ingest()
        with self.assertRaises(Invalid):
            await authorization.ingest(state, "1", {"records": [{"secret": "never acknowledge billing"}]})
        async with self.db.session() as session:
            receipt = await authorization.read_report(session, "1")
        self.assertEqual(receipt.report["ledger_error"], "invalid_ledger_protocol")
        self.assertNotIn("secret", receipt.model_dump_json())
