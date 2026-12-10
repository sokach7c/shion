"""Dashboard origin: browser location from the request IP, or the controller's egress IP on its own network."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from support import MemoryCase

from app.core.safe_fetch import FetchError
from app.schemas.persistent_settings import GeoDataSetting
from app.services.system import geodata, settings

CITY_URL = "https://example.com/GeoLite2-City.mmdb"


def located(path, nodes):
    ip = nodes[0]["public_ipv4"]
    return [{"country": "日本", "city": "东京", "latitude": 35.68, "longitude": 139.69, "ip": ip}]


class LocationTests(MemoryCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.directory = TemporaryDirectory(dir=Path.cwd())
        self.db.data_dir = Path(self.directory.name)
        self.state = geodata.GeoDataState(self.db, self.tasks)
        await settings.write_setting(self.db, geodata.KEY, GeoDataSetting(geoip_city_url=CITY_URL))
        city = geodata.get_path(self.state, "geoip_city", CITY_URL)
        city.parent.mkdir(parents=True, exist_ok=True)
        city.write_bytes(b"mmdb")
        self.enterContext(patch.object(geodata, "lookup_locations", side_effect=located))

    async def asyncTearDown(self):
        self.directory.cleanup()
        await super().asyncTearDown()

    async def test_public_request_ip_is_located_directly(self):
        with patch.object(geodata, "fetch", new_callable=AsyncMock) as fetch:
            result = await geodata.locate(self.state, "1.1.1.1")
        fetch.assert_not_awaited()
        self.assertEqual(
            (result["ip"], result["source"], result["city"], result["error"]), ("1.1.1.1", "request", "东京", "")
        )

    async def test_controller_network_uses_cached_egress_ip(self):
        with patch.object(geodata, "fetch", new_callable=AsyncMock, return_value=(b"8.8.8.8\n", "text/plain")) as fetch:
            for host in ("127.0.0.1", "::1", "192.168.1.20", "::ffff:10.0.0.5"):
                result = await geodata.locate(self.state, host)
                self.assertEqual((result["ip"], result["source"], result["latitude"]), ("8.8.8.8", "egress", 35.68))
        fetch.assert_awaited_once()

    async def test_egress_skips_bad_answers_and_retries_soon_after_failure(self):
        answers = [FetchError("down"), (b"10.0.0.1", "text/plain"), (b"not an ip", "text/plain")]
        with patch.object(geodata, "fetch", new_callable=AsyncMock, side_effect=answers):
            result = await geodata.locate(self.state, "127.0.0.1")
        self.assertEqual(result["source"], "request")
        self.assertIsNone(result["latitude"])
        self.assertTrue(result["error"])
        expires, value = self.state.egress
        self.assertIsNone(value)
        self.assertLessEqual(expires - geodata.time.monotonic(), geodata.EGRESS_RETRY_SECONDS)
