"""Dashboard origin: derived from the configured network probe province, defaulting to Shanghai."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from support import MemoryCase

from app.schemas.metrics import ProbeSetting
from app.schemas.system_settings import GeoLocation
from app.services.observability.registry import PROVINCE_LOCATIONS, PROVINCES
from app.services.system import geodata, settings


class LocationTests(MemoryCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.directory = TemporaryDirectory(dir=Path.cwd())
        self.db.data_dir = Path(self.directory.name)
        self.state = geodata.GeoDataState(self.db, self.tasks)

    async def asyncTearDown(self):
        self.directory.cleanup()
        await super().asyncTearDown()

    async def test_default_probe_province_is_shanghai_and_unset_falls_back_to_shanghai(self):
        with patch.object(geodata, "fetch", new_callable=AsyncMock) as fetch:
            result = GeoLocation.model_validate(await geodata.locate(self.state))
            self.assertEqual(
                (result.source, result.province, result.province_name, result.country, result.city),
                ("probe", "sh", "上海市", "中国", "上海"),
            )
            self.assertEqual((result.latitude, result.longitude), (31.23, 121.47))

            await settings.write_setting(self.db, "monitoring.probes", ProbeSetting(province=None))
            fallback = GeoLocation.model_validate(await geodata.locate(self.state))
            self.assertEqual(
                (fallback.source, fallback.province, fallback.province_name, fallback.country, fallback.city),
                ("default", None, "", "中国", "上海"),
            )
            self.assertEqual((fallback.latitude, fallback.longitude), (31.23, 121.47))
        fetch.assert_not_awaited()

    async def test_configured_probe_province_returns_city_coordinates(self):
        with patch.object(geodata, "fetch", new_callable=AsyncMock) as fetch:
            await settings.write_setting(self.db, "monitoring.probes", ProbeSetting(province="gd"))
            result = GeoLocation.model_validate(await geodata.locate(self.state))
            self.assertEqual(
                (result.source, result.province, result.province_name, result.country, result.city),
                ("probe", "gd", "广东省", "中国", "广州"),
            )
            self.assertEqual((result.latitude, result.longitude), (23.13, 113.26))

            await settings.write_setting(self.db, "monitoring.probes", ProbeSetting(province="bj"))
            beijing = GeoLocation.model_validate(await geodata.locate(self.state))
            self.assertEqual((beijing.source, beijing.province, beijing.city), ("probe", "bj", "北京"))

            await settings.write_setting(self.db, "monitoring.probes", ProbeSetting(province=None))
            fallback = GeoLocation.model_validate(await geodata.locate(self.state))
            self.assertEqual((fallback.source, fallback.province, fallback.city), ("default", None, "上海"))
        fetch.assert_not_awaited()

    def test_every_probe_province_has_valid_geo_coordinates(self):
        self.assertEqual(set(PROVINCE_LOCATIONS), {item["code"] for item in PROVINCES})
        for code, entry in PROVINCE_LOCATIONS.items():
            with self.subTest(province=code):
                parsed = GeoLocation.model_validate({"source": "probe", **entry})
                self.assertTrue(parsed.city)
                self.assertTrue(parsed.province_name)
                self.assertTrue(15 <= parsed.latitude <= 55)
                self.assertTrue(70 <= parsed.longitude <= 140)
