"""GEO data and release settings persistence."""

import asyncio
import hashlib
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from pydantic import ValidationError
from sqlalchemy.orm import Session
from support import DomainCase, MemoryCase, required_row

from app.models import (
    Client,
)
from app.schemas.persistent_settings import (
    AgentReleaseSetting,
    FakeSiteRepoSetting,
    GeoDataSetting,
    GeoFileStatus,
    ReleaseSnapshot,
)
from app.schemas.storage import StorageUpdate
from app.schemas.system_settings import AgentUpdateSettings, CdnSettings, GeoSettings
from app.services.fleet import clients, releases
from app.services.system import cdn, geodata, settings, storage
from app.services.xray import geodata as xray_geodata
from app.services.xray import service as xray


class GeoTests(MemoryCase):
    async def test_geodata_rpc_is_locked_but_polling_sleep_is_unlocked(self):
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = "http://agent"
            session.commit()
        operation = clients.operation_lock(self.clients, "1")
        sleeps = 0

        async def call(*args, **kwargs):
            self.assertTrue(operation.locked())
            return self.status()

        async def sleep(delay):
            nonlocal sleeps
            self.assertFalse(operation.locked())
            sleeps += 1

        async def observe(*args):
            self.state.observed["1"] = (
                time.monotonic(),
                {
                    "geodata": {
                        "files": {
                            "geoip": {
                                "refresh_id": "99",
                                "state": "ready" if sleeps else "downloading",
                            }
                        }
                    }
                },
            )

        self.transport.call = AsyncMock(side_effect=call)
        with (
            patch.object(
                xray_geodata.geodata_service,
                "agent_configuration",
                return_value={"geoip_url": "url", "geosite_url": ""},
            ),
            patch.object(xray_geodata.geodata_service, "agent_ready", return_value=True),
            patch.object(xray, "observe", side_effect=observe),
            patch.object(xray_geodata.asyncio, "sleep", side_effect=sleep),
        ):
            result = await xray_geodata.download(self.state, {"client_id": "1", "refresh_id": "99"})
        self.assertTrue(result["confirmed"])
        self.assertEqual(sleeps, 1)
        self.assertEqual(self.transport.call.await_count, 4)


class DomainSettingsTests(DomainCase):
    async def test_release_settings_keep_snapshot_and_do_not_expose_it(self):
        state = releases.ReleaseState(self.db, storage.StorageState(self.db), self.tasks)
        await settings.write_setting(
            self.db,
            releases.CONFIG_KEY,
            AgentReleaseSetting(snapshot=ReleaseSnapshot(source="source", status="success", latest_version="0.2")),
        )
        await releases.update(state, AgentUpdateSettings(interval_minutes=120))
        self.assertEqual(await releases.settings(state), {"interval_minutes": 120})
        persisted = await settings.read_setting(self.db, releases.CONFIG_KEY, AgentReleaseSetting)
        self.assertEqual(persisted.snapshot.latest_version, "0.2")
        self.assertEqual((await releases.status(state))["status"], "unconfigured")

    async def test_release_result_is_discarded_if_storage_changes_during_fetch(self):
        store = storage.StorageState(self.db)
        original = StorageUpdate.model_validate(
            {"endpoint": "https://s3.example", "bucket": "agents", "access_key_id": "a", "secret_access_key": "b"}
        )
        await storage.update(store, original)
        state = releases.ReleaseState(self.db, store, self.tasks)

        async def fetch(*args):
            await storage.update(store, original.model_copy(update={"prefix": "changed"}))
            return None, None, {"version": "0.2", "published_at": "2026-01-01T00:00:00Z"}

        with patch.object(releases, "release", side_effect=fetch):
            await releases.perform(state)
        saved = await settings.read_setting(self.db, releases.CONFIG_KEY, AgentReleaseSetting)
        self.assertIsNone(saved.snapshot.latest_version)

    async def test_geo_settings_keep_revision_status_and_public_dto(self):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            self.db.data_dir = Path(directory)
            state = geodata.GeoDataState(self.db, self.tasks)
            with patch.object(geodata, "new_id", side_effect=["801", "802"]):
                await geodata.initialize(state)
                config = await settings.read_setting(self.db, geodata.KEY, GeoDataSetting)
                config.files["geoip"] = GeoFileStatus(source="old", error="old error")
                await settings.write_setting(self.db, geodata.KEY, config)
                await geodata.update(state, GeoSettings(geo_auto_sync=True, geo_sync_hours=12))
                await geodata.update(state, GeoSettings(geo_auto_sync=True, geo_sync_hours=12))
            stored = await settings.read_setting(self.db, geodata.KEY, GeoDataSetting)
            self.assertEqual(stored.revision, "802")
            self.assertEqual(stored.files["geoip"].error, "old error")
            self.assertEqual(set((await geodata.settings(state)).model_dump()), set(GeoSettings.model_fields))
            agent = await geodata.agent_configuration(self.db, "1")
            self.assertEqual(agent["revision"], "802")
            self.assertEqual(agent["geoip_url"], geodata.BUILTIN_URLS["geoip"])
            self.assertEqual(agent["geosite_url"], geodata.BUILTIN_URLS["geosite"])
            self.assertNotIn("files", agent)

    async def test_cdn_settings_rewrite_master_and_agent_geodata_and_preserve_local_files(self):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            self.db.data_dir = Path(directory)
            state = geodata.GeoDataState(self.db, self.tasks)
            await geodata.initialize(state)
            before = await geodata.agent_configuration(self.db, "1")
            self.assertEqual(before["geoip_url"], geodata.BUILTIN_URLS["geoip"])

            for bad in (
                {"enabled": True, "base_url": ""},
                {"enabled": True, "base_url": "http://gh-proxy.org"},
                {"enabled": True, "base_url": "https://gh-proxy.org/?x=1"},
                {"enabled": True, "base_url": "https://user:pass@gh-proxy.org/"},
            ):
                with self.subTest(bad=bad), self.assertRaises(ValidationError):
                    CdnSettings.model_validate(bad)

            saved = await cdn.update(self.db, CdnSettings(enabled=True, base_url="https://ghfast.top"))
            self.assertEqual(saved["base_url"], "https://ghfast.top/")
            self.assertEqual(
                [item["prefix"] for item in saved["presets"]],
                [
                    "https://gh-proxy.org/",
                    "https://ghfast.top/",
                    "https://v4.gh-proxy.org/",
                    "https://v6.gh-proxy.org/",
                    "https://cdn.gh-proxy.org/",
                ],
            )

            after = await geodata.agent_configuration(self.db, "1")
            self.assertNotEqual(after["revision"], before["revision"])
            self.assertEqual(after["geoip_url"], "https://ghfast.top/" + geodata.BUILTIN_URLS["geoip"])
            self.assertEqual(after["geosite_url"], "https://ghfast.top/" + geodata.BUILTIN_URLS["geosite"])

            fetched: list[str] = []

            async def fake_fetch(url, *, sink, **kwargs):
                fetched.append(url)
                sink.write(b"fake-data")

            with (
                patch.object(geodata, "fetch", side_effect=fake_fetch),
                patch.object(geodata, "validate", return_value=["CN"]),
            ):
                await geodata.perform(state, {})
            self.assertEqual(
                fetched,
                ["https://ghfast.top/" + geodata.BUILTIN_URLS[kind] for kind in geodata.KINDS],
            )
            # Turning CDN off keeps existing downloaded files valid and reverts Agent URLs to direct.
            await cdn.update(self.db, CdnSettings(enabled=False, base_url="https://ghfast.top/"))
            with patch.object(geodata, "validate", return_value=["CN"]):
                cat = await geodata.catalogue(state)
            self.assertTrue(all(item["updated_at"] is not None for item in cat["files"]))
            direct = await geodata.agent_configuration(self.db, "1")
            self.assertEqual(direct["geoip_url"], geodata.BUILTIN_URLS["geoip"])

            # agent_ready accepts both canonical source_hash (new Agent, CDN-independent) and legacy URL hash.
            cdn_agent_cfg = {
                "geoip_url": "https://ghfast.top/" + geodata.BUILTIN_URLS["geoip"],
                "geosite_url": "https://ghfast.top/" + geodata.BUILTIN_URLS["geosite"],
            }
            canonical_runtime = {
                "geodata": {
                    "files": {
                        kind: {
                            "ready": True,
                            "matches_source": True,
                            "state": "ready",
                            "source_hash": geodata.source_hash(kind),
                        }
                        for kind in ("geoip", "geosite")
                    }
                }
            }
            legacy_runtime = {
                "geodata": {
                    "files": {
                        kind: {
                            "ready": True,
                            "matches_source": True,
                            "state": "ready",
                            "source_hash": hashlib.sha256(cdn_agent_cfg[f"{kind}_url"].encode()).hexdigest(),
                        }
                        for kind in ("geoip", "geosite")
                    }
                }
            }
            self.assertTrue(geodata.agent_ready(canonical_runtime, cdn_agent_cfg))
            self.assertTrue(geodata.agent_ready(legacy_runtime, cdn_agent_cfg))

            # Legacy stored URL keys in existing databases are ignored cleanly on read.
            legacy_geo = GeoDataSetting.model_validate(
                {"geoip_url": "https://old.example/geoip.dat", "geo_auto_sync": True, "geo_sync_hours": 12}
            )
            self.assertEqual((legacy_geo.geo_auto_sync, legacy_geo.geo_sync_hours), (True, 12))
            legacy_sites = FakeSiteRepoSetting.model_validate(
                {"repo_url": "https://old.example/repo", "ref": "main", "site_count": 3}
            )
            self.assertEqual(legacy_sites.site_count, 3)

    async def test_cancelled_geo_download_cleans_temporary_file_without_writing_database(self):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            self.db.data_dir = Path(directory)
            state = geodata.GeoDataState(self.db, self.tasks)
            await settings.write_setting(self.db, geodata.KEY, GeoDataSetting())
            self.sessions.clear()
            with patch.object(geodata, "fetch", side_effect=asyncio.CancelledError):
                with self.assertRaises(asyncio.CancelledError):
                    await geodata.perform(state, {})
            self.assertTrue(all(not write for write, _ in self.sessions))
            self.assertEqual(list(state.root.iterdir()), [])
