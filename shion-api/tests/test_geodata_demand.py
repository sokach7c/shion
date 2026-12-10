"""GEO configuration delivery is demand-driven; manual operations remain explicit."""

import time
from unittest.mock import AsyncMock, patch

from sqlalchemy.orm import Session
from support import MemoryCase, required_row

from app.common.errors import Invalid
from app.models import Client, Task, XrayVersion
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
                self.assertEqual(config.await_count, int(bool(kinds)))
                self.assertEqual(self.state.observed["1"][1]["geodata_needed"], kinds)

    async def test_dedicated_request_does_not_touch_usage_or_wait_for_operation_lock(self):
        config, ingest, grant = self.exchange_mocks()
        config.return_value = CONFIG
        async with xray.lock(self.state, "1"):
            result = await xray.exchange(self.state, "1", {"geodata_request": {"kinds": ["geoip"]}})
        self.assertEqual(result, {"geodata": CONFIG})
        config.assert_awaited_once_with(self.db, "1")
        ingest.assert_not_awaited()
        grant.assert_not_awaited()
        self.assertNotIn("1", self.state.observed)
        self.assertNotIn("1", self.state.sync_success)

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

    async def test_fallback_skips_geodata_without_required_assets(self):
        config, _, _ = self.exchange_mocks()
        self.transport.call = AsyncMock(return_value=self.status())
        await xray.sync(self.state, "1")
        config.assert_not_awaited()
        self.assertNotIn("/api/v1/operations/geodata", [call.args[2] for call in self.transport.call.await_args_list])
        self.assertIn("/api/v1/xray/authorization", [call.args[2] for call in self.transport.call.await_args_list])

    async def test_fallback_checks_publication_and_authorization_observations(self):
        config, _, _ = self.exchange_mocks()
        config.return_value = CONFIG
        for source in ("publication", "observation"):
            with self.subTest(source=source):
                self.transport.call = AsyncMock(return_value=self.status())
                self.state.geodata_sent.clear()
                with Session(self.engine) as session:
                    required_row(session, XrayVersion, "101").config = (
                        '{"routing":{"rules":[{"ip":["geoip:cn"]}]}}' if source == "publication" else "{}"
                    )
                    session.commit()
                self.state.observed["1"] = (
                    time.monotonic(),
                    {"geodata_needed": ["geoip"] if source == "observation" else []},
                )
                await xray.sync(self.state, "1")
                calls = [
                    call for call in self.transport.call.await_args_list if call.args[2] == "/api/v1/operations/geodata"
                ]
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0].args[3], {"action": "configure", "config": CONFIG})

    async def test_download_rpc_is_explicitly_forced(self):
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = "https://agent.example"
            session.commit()
        report = self.status(
            geodata={"files": {kind: {"refresh_id": "100", "state": "ready"} for kind in ("geoip", "geosite")}}
        )
        self.transport.call = AsyncMock(return_value=report)
        with (
            patch.object(geodata.geodata_service, "agent_configuration", return_value=CONFIG),
            patch.object(geodata.geodata_service, "agent_ready", return_value=True),
            patch.object(xray, "observe", AsyncMock()),
        ):
            self.state.observed["1"] = (time.monotonic(), report)
            result = await geodata.download(self.state, {"client_id": "1", "refresh_id": "100"})
        self.assertTrue(result["confirmed"])
        self.assertEqual(
            self.transport.call.await_args_list[0].args[2:],
            ("/api/v1/operations/geodata", {"action": "configure", "config": CONFIG, "force": True}),
        )

    async def test_state_without_geodata_is_ready_even_without_initialized_sources(self):
        with patch.object(
            xray._geodata_service, "agent_configuration_in_session", side_effect=AssertionError("unnecessary GEO read")
        ):
            result = await xray.get_state(self.state, "1")
        self.assertEqual(result["geodata_required"], {})
        self.assertTrue(result["geodata_ready"])
