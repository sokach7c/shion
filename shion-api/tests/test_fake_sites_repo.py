"""Offline repository snapshots, archive boundaries and deterministic Agent builds."""

import asyncio
import hashlib
import io
import json
import stat
import struct
import zipfile
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest import TestCase
from unittest.mock import patch

import sqlalchemy as sa
from PIL import Image
from support import SQLiteCase

from app.common.errors import Invalid
from app.models import Schedule, Task
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.system.tasks import TaskState

SITE = {"id": "blog", "name": "极简博客", "dir": "blog"}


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
        with patch.object(zipfile.ZipFile, "infolist", return_value=[item]), self.assertRaises(Invalid):
            storage.extract_archive(path, self.root / "large")
        with (
            patch.object(zipfile.ZipFile, "infolist", return_value=[item] * 20001),
            self.assertRaises(Invalid),
        ):
            storage.extract_archive(path, self.root / "many")


class RepoSyncTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.tasks = TaskState(self.db)
        self.addAsyncCleanup(self.tasks.close)
        self.state: Any = SimpleNamespace(db=self.db, tasks=self.tasks, repo_lock=asyncio.Lock())
        self.tasks.register("fake_sites.sync", partial(repository.run, self.state), settle=repository.settle)

    async def sync(self, content):
        async def fetch(url, *, sink, limit, timeout):
            self.assertEqual(url, repository.BUILTIN_ARCHIVE_URL)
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
        self.assertTrue(failed["last_error"])
        self.assertEqual(await repository.listing(self.state), catalog)
        self.assertEqual(list(storage.root(self.db).glob(".staging-*")), [])
        await self.sync(archive_bytes(sites=[]))
        self.assertEqual(await repository.listing(self.state), [])
        self.assertEqual((await repository.status(self.state))["last_error"], "")
