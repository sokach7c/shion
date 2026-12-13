"""Offline repository snapshots, archive boundaries and deterministic Agent builds."""

import asyncio
import hashlib
import io
import json
import os
import stat
import struct
import threading
import zipfile
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest import TestCase
from unittest.mock import AsyncMock, Mock, patch

import sqlalchemy as sa
from PIL import Image
from pydantic import ValidationError
from support import SQLiteCase

from app.common.errors import Conflict, Invalid, NotFound
from app.models import Schedule, Task
from app.schemas.fake_sites import BUILTIN_FAKE_SITE_REPO_REF, BUILTIN_FAKE_SITE_REPO_URL, SiteEntry, SiteManifest
from app.schemas.system_settings import CdnSettings
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.system import cdn
from app.services.system.tasks import TaskState

SITE = {"id": "blog", "name": "极简博客", "dir": "blog"}
URL = BUILTIN_FAKE_SITE_REPO_URL


def archive_bytes(*, sites=None, extra=None, prefix="sites-main/"):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(prefix + "metadata.json", json.dumps({"sites": [SITE] if sites is None else sites}))
        archive.writestr(prefix + "blog/index.html", "<h1>Shion</h1>")
        for path, value in (extra or {}).items():
            archive.writestr(prefix + path, value)
    return output.getvalue()


def png_bytes():
    buffer = io.BytesIO()
    Image.new("RGB", (2, 2)).save(buffer, format="PNG")
    return buffer.getvalue()


class RepoFormatTests(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))

    def extract(self, data):
        archive = self.root / "repo.zip"
        archive.write_bytes(data)
        return storage.extract_archive(archive, self.root / "content")

    def test_build_file_limit_after_excluding_cover(self):
        db = SimpleNamespace(data_dir=self.root)
        directory = storage.snapshot(db, "a" * 64) / "blog"
        directory.mkdir(parents=True)
        index = directory / "index.html"
        index.write_text("page")
        with patch.object(Path, "rglob", return_value=[index] * 10001), self.assertRaisesRegex(Invalid, "10,000"):
            storage.build(db, SiteEntry.model_validate(SITE), "a" * 64)

    def test_archive_urls(self):
        for url, ref, expected in (
            (URL + ".git/", "main", URL + "/archive/main.zip"),
            (URL, "release/v1", URL + "/archive/release%2Fv1.zip"),
            ("https://gitlab.com/team/sub/repo.git", "v1", "https://gitlab.com/team/sub/repo/-/archive/v1/repo-v1.zip"),
            (
                "https://code.example/team/repo/-/tree/main",
                "dev",
                "https://code.example/team/repo/-/archive/dev/repo-dev.zip",
            ),
            ("https://codeberg.org/team/repo", "main", "https://codeberg.org/team/repo/archive/main.zip"),
            ("https://gitee.com/team/repo", "main", "https://gitee.com/team/repo/archive/main.zip"),
            ("https://example.com/repo.zip?download=1", "unused", "https://example.com/repo.zip?download=1"),
        ):
            with self.subTest(url=url):
                self.assertEqual(repository.archive_url(url, ref), expected)
        self.assertEqual(
            repository.BUILTIN_ARCHIVE_URL,
            f"{BUILTIN_FAKE_SITE_REPO_URL}/archive/{BUILTIN_FAKE_SITE_REPO_REF}.zip",
        )

    def test_metadata_strict_version_ids_and_lengths(self):
        self.assertEqual(SiteManifest.model_validate({"sites": [SITE]}).version, 1)
        for changes in (
            {"version": 2},
            {"version": True},
            {"sites": [SITE, SITE]},
            {"sites": [SITE] * 257},
            {"sites": [{"name": "n", "dir": "blog"}]},
            {"sites": [{**SITE, "id": "Bad/id"}]},
            {"sites": [{**SITE, "name": ""}]},
            {"sites": [{**SITE, "description": "x" * 501}]},
            {"sites": [{**SITE, "category": "x" * 61}]},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                SiteManifest.model_validate({"sites": [SITE], **changes})

    def test_strip_wrapper_validate_relative_cover_and_deterministic_build(self):
        site = {**SITE, "cover": "images/cover.png"}
        directory, catalog = self.extract(
            archive_bytes(sites=[site], extra={"blog/images/cover.png": png_bytes(), "blog/assets/app.js": b"test"})
        )
        self.assertEqual(directory.name, "sites-main")
        path, media = storage.cover_file(directory, catalog.sites[0])
        self.assertEqual(path.relative_to(directory).as_posix(), "blog/images/cover.png")
        self.assertEqual(media, "image/png")
        db = SimpleNamespace(data_dir=self.root)
        storage.root(db).mkdir()
        os.replace(directory, storage.snapshot(db, "a" * 64))
        first = storage.build(db, catalog.sites[0], "a" * 64)
        html = storage.snapshot(db, "a" * 64) / "blog/index.html"
        os.utime(html, (123456789, 123456789))
        html.chmod(0o600)
        self.assertEqual(first, storage.build(db, catalog.sites[0], "a" * 64))
        archive = storage.build_path(db, first["digest"])
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), first["digest"])
        self.assertEqual(archive.stat().st_size, first["size"])
        with zipfile.ZipFile(archive) as zipped:
            self.assertEqual(zipped.namelist(), ["assets/app.js", "index.html"])
            for info in zipped.infolist():
                self.assertEqual(info.date_time, (2020, 1, 1, 0, 0, 0))
                self.assertEqual(stat.S_IMODE(info.external_attr >> 16), 0o644)
                self.assertEqual(info.compress_type, zipfile.ZIP_DEFLATED)
        with self.assertRaises(Invalid):
            storage.build(db, SiteEntry(**{**site, "cover": "index.html"}), "a" * 64)

    def test_optional_cover_and_unwrapped_archive(self):
        directory, catalog = self.extract(archive_bytes(prefix=""))
        self.assertEqual(directory.name, "content")
        self.assertEqual(catalog.sites[0].cover, "")
        with self.assertRaises(NotFound):
            storage.cover_file(directory, catalog.sites[0])

    def test_invalid_archive_paths_and_metadata_never_escape_staging(self):
        cases = [
            archive_bytes(extra={path: b"bad"})
            for path in ("../escape", "/absolute", "blog/../../escape", "blog\\escape")
        ]
        cases += [
            archive_bytes(sites=[{**SITE, **changes}])
            for changes in (
                {"dir": "../blog"},
                {"dir": "/blog"},
                {"dir": "missing"},
                {"cover": "../metadata.json"},
                {"cover": "missing.png"},
                {"cover": "index.html"},
            )
        ]
        cases += [b"not zip", archive_bytes(sites=[{**SITE, "cover": "fake.gif"}], extra={"blog/fake.gif": b"GIF89a"})]
        for index, data in enumerate(cases):
            with self.subTest(index=index):
                archive = self.root / f"{index}.zip"
                archive.write_bytes(data)
                with self.assertRaises(Invalid):
                    storage.extract_archive(archive, self.root / f"content-{index}")
        self.assertFalse((self.root / "escape").exists())

    def test_symlink_encrypted_entries_and_extraction_limits(self):
        link = zipfile.ZipInfo("blog/link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(link, "../../outside")
        encrypted = bytearray(archive_bytes())
        central = encrypted.index(b"PK\x01\x02")
        struct.pack_into("<H", encrypted, central + 8, 1)
        for index, data in enumerate((buffer.getvalue(), bytes(encrypted))):
            path = self.root / f"unsafe-{index}.zip"
            path.write_bytes(data)
            with self.assertRaises(Invalid):
                storage.extract_archive(path, self.root / f"unsafe-{index}")
        path = self.root / "large.zip"
        path.write_bytes(archive_bytes())
        item = zipfile.ZipInfo("large")
        item.file_size = 500 * 1024 * 1024 + 1
        with patch.object(zipfile.ZipFile, "infolist", return_value=[item]), self.assertRaisesRegex(Invalid, "500 MiB"):
            storage.extract_archive(path, self.root / "large")
        with (
            patch.object(zipfile.ZipFile, "infolist", return_value=[item] * 20001),
            self.assertRaisesRegex(Invalid, "20000"),
        ):
            storage.extract_archive(path, self.root / "many")

    def test_cover_format_size_and_pixels(self):
        folder = self.root / "blog"
        folder.mkdir()
        cover = folder / "cover.png"
        site = SiteEntry(**SITE, cover="cover.png")
        cover.write_bytes(png_bytes())
        with patch.object(Image, "open") as opened:
            opened.return_value.__enter__.return_value = Mock(format="PNG", width=5001, height=5000)
            with self.assertRaisesRegex(Invalid, "2500"):
                storage.cover_file(self.root, site)
        with cover.open("wb") as output:
            output.truncate(5 * 1024 * 1024 + 1)
        with self.assertRaisesRegex(Invalid, "5 MiB"):
            storage.cover_file(self.root, site)
        cover.unlink()
        cover.symlink_to(self.root / "outside")
        with self.assertRaisesRegex(Invalid, "符号链接"):
            storage.cover_file(self.root, site)


class RepoSyncTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.tasks = TaskState(self.db)
        self.addAsyncCleanup(self.tasks.close)
        self.state: Any = SimpleNamespace(db=self.db, tasks=self.tasks, repo_lock=asyncio.Lock())
        self.tasks.register("fake_sites.sync", partial(repository.run, self.state), settle=repository.settle)

    async def sync(self, content, *, expected_url=None):
        async def fetch(url, *, sink, limit, timeout):
            self.assertEqual(url, expected_url or repository.BUILTIN_ARCHIVE_URL)
            self.assertEqual(limit, 200 * 1024 * 1024)
            self.assertEqual(timeout, 180)
            sink.write(content)

        task = await repository.enqueue(self.state, None, None)
        with patch.object(repository, "fetch", side_effect=fetch):
            await self.tasks.execute(task)
        return task

    async def test_manual_sync_snapshot_and_failed_replacement(self):
        self.assertEqual(await repository.listing(self.state), [])
        content = archive_bytes(extra={"blog/cover.png": png_bytes()}, sites=[{**SITE, "cover": "cover.png"}])
        task = await self.sync(content)
        result = await repository.status(self.state)
        self.assertEqual(result["revision"], hashlib.sha256(content).hexdigest())
        self.assertEqual(result["site_count"], 1)
        self.assertTrue(result["synced_at"])
        self.assertFalse(result["syncing"])
        self.assertEqual(result["last_error"], "")
        catalog = await repository.listing(self.state)
        self.assertTrue(catalog[0]["has_cover"])
        self.assertEqual((await repository.cover(self.state, "blog")), (png_bytes(), "image/png"))
        self.assertFalse((storage.root(self.db) / "builds").exists())
        async with self.db.session() as session:
            job = await session.get(Task, task)
            assert job
            self.assertEqual(job.status, "succeeded")
            self.assertIsNone(await session.scalar(sa.select(Schedule.id)))
        await self.sync(archive_bytes(sites=[{**SITE, "dir": "missing"}]))
        failed = await repository.status(self.state)
        self.assertEqual(failed["revision"], result["revision"])
        self.assertEqual(failed["synced_at"], result["synced_at"])
        self.assertIn("index.html", failed["last_error"])
        self.assertEqual(await repository.listing(self.state), catalog)
        self.assertEqual(list(storage.root(self.db).glob(".staging-*")), [])
        await self.sync(archive_bytes(sites=[]))
        self.assertEqual(await repository.listing(self.state), [])
        self.assertEqual((await repository.status(self.state))["last_error"], "")

    async def test_busy_sync_rejected_and_cdn_rewrites_archive_url(self):
        await self.sync(archive_bytes())
        task = await repository.enqueue(self.state, None, None)
        self.assertTrue((await repository.status(self.state))["syncing"])
        with self.assertRaises(Conflict):
            await repository.enqueue(self.state, None, None)
        await self.tasks.finish(task, "interrupted", {})
        self.assertIn("中断", (await repository.status(self.state))["last_error"])

        await cdn.update(self.db, CdnSettings(enabled=True, base_url="https://gh-proxy.org/"))
        await self.sync(archive_bytes(), expected_url="https://gh-proxy.org/" + repository.BUILTIN_ARCHIVE_URL)
        self.assertEqual((await repository.status(self.state))["last_error"], "")

    async def test_recovery_keeps_only_committed_revision(self):
        await self.sync(archive_bytes())
        before = await repository.listing(self.state)
        orphan = storage.snapshot(self.db, "0" * 64)
        staging = storage.root(self.db) / ".staging-orphan"
        orphan.mkdir()
        staging.mkdir()
        await repository.recover(self.state)
        self.assertEqual(await repository.listing(self.state), before)
        self.assertFalse(orphan.exists() or staging.exists())

    async def test_database_failure_restores_previous_directory(self):
        await self.sync(archive_bytes())
        before = await repository.listing(self.state)

        async def fetch(url, *, sink, **options):
            sink.write(archive_bytes(sites=[]))

        with (
            patch.object(repository, "fetch", side_effect=fetch),
            patch.object(repository, "write_in_session", AsyncMock(side_effect=RuntimeError("write failed"))),
        ):
            with self.assertRaisesRegex(RuntimeError, "write failed"):
                await repository.run(self.state, {})
        self.assertEqual(await repository.listing(self.state), before)
        self.assertTrue((storage.snapshot(self.db, before[0]["revision"]) / "blog/index.html").is_file())

    async def test_cancel_waits_for_extraction_before_cleanup(self):
        started, release = threading.Event(), threading.Event()
        original = storage.extract_archive

        def extract(*args):
            started.set()
            release.wait(5)
            return original(*args)

        async def fetch(url, *, sink, **options):
            sink.write(archive_bytes())

        with (
            patch.object(repository, "fetch", side_effect=fetch),
            patch.object(storage, "extract_archive", side_effect=extract),
        ):
            task = asyncio.create_task(repository.run(self.state, {}))
            self.assertTrue(await asyncio.to_thread(started.wait, 5))
            task.cancel()
            await asyncio.sleep(0)
            self.assertFalse(task.done())
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertFalse((storage.root(self.db) / "repo").exists())
        self.assertEqual(list(storage.root(self.db).glob(".staging-*")), [])
