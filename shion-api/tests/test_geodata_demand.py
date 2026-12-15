"""GEO configuration delivery is demand-driven; manual operations remain explicit."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from sqlalchemy.orm import Session
from support import DomainCase, MemoryCase, required_row

from app.common.errors import Invalid
from app.models import Task
from app.schemas.persistent_settings import GeoDataSetting
from app.services.system import geodata as geo_files
from app.services.system import settings
from app.services.xray import geodata
from app.services.xray import service as xray

CONFIG = {
    "protocol": 1,
    "revision": "99",
    "geoip_url": "https://geo.example/ip.dat",
    "geosite_url": "https://geo.example/site.dat",
    "auto_update": True,
    "interval_hours": 24,
    "refresh_id": "100",
}


class GeodataDemandTests(MemoryCase):
    async def test_exchange_only_delivers_configuration_on_demand(self):
        config, _, _ = self.exchange_mocks()
        config.return_value = CONFIG
        for kinds in ([], ["geoip"], ["geosite"], ["geoip", "geosite"]):
            with self.subTest(kinds=kinds):
                config.reset_mock()
                result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": kinds})
                self.assertEqual(result["geodata"], CONFIG if kinds else None)
                self.assertEqual(self.state.observed["1"][1]["geodata_needed"], kinds)

    async def test_reject_invalid_requested_and_reported_kinds(self):
        config, ingest, _ = self.exchange_mocks()
        for value in (None, "geoip", [True], ["city"], ["geoip", "geoip"], [{}], ["geoip", "geosite", "geoip"]):
            for payload in ({"geodata_request": {"kinds": value}}, {"state": self.status(), "geodata_needed": value}):
                with self.subTest(payload=payload), self.assertRaises(Invalid):
                    await xray.exchange(self.state, "1", payload)
        with self.assertRaises(Invalid):
            await xray.exchange(self.state, "1", {"geodata_request": {"kinds": []}})
        config.assert_not_awaited()
        ingest.assert_not_awaited()

    def manual_task(self, status="running", cid="1"):
        with Session(self.engine) as session:
            task = Task(
                id="100",
                kind=geodata.KIND,
                lock_key=f"{geodata.KIND}:{cid}",
                status=status,
                source="request",
                payload={"client_id": cid, "refresh_id": "100"},
            )
            session.add(task)
            session.commit()

    async def test_outbound_manual_download_includes_force_without_geodata_dependency(self):
        config, _, _ = self.exchange_mocks()
        config.return_value = CONFIG
        self.manual_task()
        result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": []})
        self.assertEqual(result["geodata"], {**CONFIG, "force": True})
        self.assertNotIn("force", CONFIG)
        with Session(self.engine) as session:
            required_row(session, Task, "100").status = "succeeded"
            session.commit()
        config.reset_mock()
        result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": []})
        self.assertIsNone(result["geodata"])
        config.assert_not_awaited()

    async def test_manual_task_for_other_client_does_not_enable_download(self):
        self.manual_task(cid="2")
        config, _, _ = self.exchange_mocks()
        result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": []})
        self.assertIsNone(result["geodata"])
        config.assert_not_awaited()


class GeoDownloadTests(DomainCase):
    async def test_cancelled_download_cleans_temporary_file(self):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            self.db.data_dir = Path(directory)
            state = geo_files.GeoDataState(self.db, self.tasks)
            await settings.write_setting(self.db, geo_files.KEY, GeoDataSetting())
            with patch.object(geo_files, "fetch", side_effect=asyncio.CancelledError):
                with self.assertRaises(asyncio.CancelledError):
                    await geo_files.perform(state, {})
            self.assertEqual(list(state.root.iterdir()), [])
