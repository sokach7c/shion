import asyncio
import os
import sqlite3
import tarfile
import threading
from contextlib import closing
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import select
from support import SQLiteCase

from app.common.errors import AgentResponseError, Invalid
from app.core.blocking import run_blocking
from app.models import Log, Schedule, Task
from app.schemas.history import HistorySettings
from app.services.fleet import installation, master_migration, transport, upgrades
from app.services.system import backups, geodata, history, notifications, scheduler, setup
from app.services.system.tasks import TaskFailure, TaskState


class OperationsSafetyTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.tasks = TaskState(self.db)
        self.addAsyncCleanup(self.tasks.close)

    def test_replacement_failure_immediately_restores_previous_directory(self):
        target, source, previous = (self.root / name for name in ("sites", "extracted", "old"))
        target.mkdir()
        source.mkdir()
        (target / "kept").touch()
        replace = os.replace

        def fail_install(origin, destination):
            if origin == source:
                raise OSError("install failed")
            replace(origin, destination)

        with patch.object(setup.os, "replace", side_effect=fail_install), self.assertRaises(OSError):
            setup._replace_directory(target, source, previous)
        self.assertTrue((target / "kept").exists())
        self.assertFalse(previous.exists())

    def test_rollback_snapshot_includes_uncheckpointed_wal(self):
        source, copy = self.root / "live", self.root / "copy"
        with closing(sqlite3.connect(source)) as database:
            database.execute("PRAGMA journal_mode=WAL")
            database.execute("PRAGMA wal_autocheckpoint=0")
            database.execute("CREATE TABLE sample (value INTEGER)")
            database.execute("INSERT INTO sample VALUES(42)")
            database.commit()
            setup._snapshot(source, copy)
            with closing(sqlite3.connect(copy)) as snapshot:
                self.assertEqual(snapshot.execute("SELECT value FROM sample").fetchone(), (42,))

    async def test_cancelled_restore_joins_worker_before_rollback(self):
        started, release = threading.Event(), threading.Event()

        def worker():
            started.set()
            release.wait(5)

        task = asyncio.create_task(run_blocking(worker))
        self.assertTrue(await asyncio.to_thread(started.wait, 2))
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        self.assertFalse(task.done())
        release.set()
        with self.assertRaises(asyncio.CancelledError):
            await task

    def test_archive_small_files_and_cumulative_limits_apply_before_copy(self):
        for name, size in (("data/1.json", 65537), ("config.yml", 1048577), ("data/acme/1/staging.vault", 1048577)):
            member = tarfile.TarInfo(name)
            member.size = size
            with self.assertRaises(ValueError):
                backups.ArchiveLimits().check(member)
        with patch.object(backups, "LIMIT", 8):
            limits = backups.ArchiveLimits()
            member = tarfile.TarInfo("shion.db")
            member.size = 8
            limits.check(member)
            member = tarfile.TarInfo("config.yml")
            member.size = 1
            with self.assertRaises(ValueError):
                limits.check(member)
        with patch.object(backups, "MAX_ENTRIES", 1):
            limits = backups.ArchiveLimits()
            limits.check(tarfile.TarInfo("config.yml"))
            with self.assertRaises(ValueError):
                limits.check(tarfile.TarInfo("manifest.json"))

    async def test_schedule_enqueue_failure_rolls_back_and_does_not_block_next(self):
        scanner = scheduler.SchedulerState(self.db, self.tasks)
        for kind in ("bad", "good", "busy"):
            self.tasks.register(
                kind, AsyncMock(), attach=AsyncMock(side_effect=RuntimeError()) if kind == "bad" else None
            )
            await scheduler.ensure_schedule(self.db, kind, kind, kind, 3600, first_run_seconds=-5)
        await self.tasks.enqueue("busy", "request")
        with patch.object(self.tasks, "launch") as launch:
            await scanner.scan()
            launch.assert_called_once()
        async with self.db.session() as session:
            rows = {row.key: row for row in await session.scalars(select(Schedule))}
            self.assertIsNone(rows["bad"].last_run_at)
            self.assertIsNotNone(rows["good"].last_run_at)
            self.assertLess(str(rows["bad"].next_run_at), str(rows["busy"].next_run_at))
            self.assertCountEqual(list(await session.scalars(select(Task.kind))), ["good", "busy"])

    async def test_geo_watermark_ignores_queued_cancel_and_survives_history_cleanup(self):
        with patch.object(geodata, "perform", return_value={}):
            state = geodata.GeoDataState(self.db, self.tasks)
        await geodata.initialize(state)
        cancelled = await self.tasks.enqueue("geodata.sync", "request")
        self.assertEqual((await geodata.agent_configuration(self.db))["refresh_id"], "")
        await self.tasks.cancel(cancelled)
        self.assertEqual((await geodata.agent_configuration(self.db))["refresh_id"], "")
        running = await self.tasks.enqueue("geodata.sync", "request")
        await self.tasks.execute(running)
        async with self.db.session(write=True) as session:
            row = await session.get(Task, running)
            assert row
            await session.delete(row)
        self.assertEqual((await geodata.agent_configuration(self.db, "1"))["refresh_id"], running)

    async def test_bark_disabled_has_business_error(self):
        state = notifications.NotificationState(self.db, self.tasks)
        with self.assertRaises(Invalid):
            await notifications.send_test(state)

    async def test_maintenance_history_retires_only_confirmed_cancellations(self):
        old = "2020-01-01T00:00:00.000Z"
        self.tasks.register("example", AsyncMock())
        async with self.db.session(write=True) as session:
            session.add(
                Log(id="21", actor_name="admin", action="test", resource="test", status="pending", created_at=old)
            )
            session.add(
                Task(
                    id="22",
                    kind="example",
                    source="request",
                    status="interrupted",
                    finished_at=old,
                    error_code="process_interrupted",
                )
            )
        task_id = await self.tasks.enqueue("example", "request", log="21")
        await self.tasks.cancel(task_id)
        async with self.db.session(write=True) as session:
            task = await session.get(Task, task_id)
            assert task
            task.finished_at = old
        for _ in range(2):
            await history.retire(history.HistoryState(self.db), HistorySettings())
        async with self.db.session() as session:
            self.assertIsNone(await session.get(Log, "21"))
            self.assertIsNone(await session.get(Task, task_id))
            self.assertIsNotNone(await session.get(Task, "22"))

    async def test_leading_dash_token_is_one_argument(self):
        with (
            patch.object(installation.clients_service, "get", return_value=SimpleNamespace(enabled=True)),
            patch.object(installation.clients_service, "agent_token", return_value="-valid_token"),
            patch.object(installation._system_storage, "configuration"),
            patch.object(installation._system_storage, "configured", return_value=True),
        ):
            result = await installation.installation(Mock(), Mock(), "1", "https://example.com")
        self.assertIn("--token=-valid_token", result["command"])

    async def test_migration_checks_disk_before_current_runtime(self):
        target = "https://example.com"
        digest = master_migration.url_digest(target)
        for stored, expected in (
            ("", "config_unavailable"),
            ("different", "restart_pending"),
            (digest, "already_current"),
        ):
            call = AsyncMock(return_value={"digest": digest, "stored_digest": stored})
            state: Any = SimpleNamespace(transport=SimpleNamespace(call=call), xray=Mock())
            with (
                patch.object(master_migration, "_target_url", return_value=target),
                patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
            ):
                result = await master_migration.execute(state, {"client_id": "1", "target": target})
            self.assertEqual(result["error_code"], expected)
            call.assert_awaited_once()

    async def test_migration_retries_only_explicit_sync_failure_with_same_id(self):
        payload = {"client_id": "1", "target": "https://new.example.com", "migration_id": "a" * 32}
        before = {"digest": "old", "stored_digest": "old", "boot_id": "b" * 32}
        for code, attempts in (("config_sync_failed", 2), ("config_write_failed", 1)):
            self.assertIn(code, transport.MIGRATION_ERRORS)
            call = AsyncMock(side_effect=[before, *[transport.MigrationRejected(code) for _ in range(attempts)]])
            state: Any = SimpleNamespace(db=self.db, transport=SimpleNamespace(call=call), xray=Mock())
            with (
                patch.object(master_migration, "_target_url", return_value=payload["target"]),
                patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
            ):
                result = await master_migration.execute(state, payload)
            self.assertEqual(result["error_code"], code)
            self.assertEqual(call.await_count, attempts + 1)
            self.assertEqual(call.await_args_list[1].args[3]["migration_id"], payload["migration_id"])
            self.assertEqual(call.await_args_list[1], call.await_args_list[-1])

    async def test_migration_only_polls_after_lost_write_reply_and_checks_restarted_process(self):
        payload = {"client_id": "1", "target": "https://new.example.com", "migration_id": "a" * 32}
        before = {"digest": "old", "stored_digest": "old", "boot_id": "b" * 32}
        current = {"digest": master_migration.url_digest(payload["target"]), "boot_id": "c" * 32}
        for last in (current, {**current, "migration_id": payload["migration_id"]}):
            reports = [
                ConnectionError(),
                TimeoutError(),
                {**current, "digest": "old"},
                {**current, "migration_id": "d" * 32},
                {**current, "boot_id": before["boot_id"]},
                {"digest": current["digest"]},
                last,
            ]
            call = AsyncMock(side_effect=[before, ConnectionError(), *reports])
            state: Any = SimpleNamespace(transport=SimpleNamespace(call=call), xray=Mock())
            with (
                patch.object(master_migration, "_target_url", return_value=payload["target"]),
                patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
                patch.object(master_migration.asyncio, "sleep", new_callable=AsyncMock) as sleep,
            ):
                result = await master_migration.execute(state, payload)
            self.assertTrue(result["confirmed"])
            self.assertEqual(sleep.await_count, len(reports))
            sleep.assert_awaited_with(2)
            self.assertEqual(call.await_count, 2 + len(reports))
            for query in call.await_args_list[2:]:
                self.assertEqual(query.args, ("1", "GET", master_migration.PATH))
                self.assertEqual(query.kwargs, {"migration": True, "timeout": 5})

    async def test_migration_confirmation_timeout_keeps_manual_recovery(self):
        payload = {"client_id": "1", "target": "https://new.example.com", "migration_id": "a" * 32}
        before = {"digest": "old", "stored_digest": "old", "boot_id": "b" * 32}
        call = AsyncMock(side_effect=[before, {"accepted": True}])
        state: Any = SimpleNamespace(transport=SimpleNamespace(call=call), xray=Mock())
        with (
            patch.object(master_migration, "_target_url", return_value=payload["target"]),
            patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
            patch.object(master_migration.asyncio, "timeout", return_value=asyncio.timeout(0)) as timeout,
        ):
            result = await master_migration.execute(state, payload)
        timeout.assert_called_once_with(60)
        self.assertFalse(result["confirmed"])
        self.assertIn("--set-master-url", result["message"])
        self.assertEqual(call.await_count, 2)

    async def test_upgrade_409_does_not_poll_for_version(self):
        with self.assertRaises(AgentResponseError) as rejected:
            transport.StreamState().finish(409)
        call = AsyncMock(side_effect=[{"agent_version": "1.0.0", "arch": "amd64"}, rejected.exception])
        state: Any = SimpleNamespace(storage=Mock(), transport=SimpleNamespace(call=call))
        release = (
            {"config": SimpleNamespace(prefix="")},
            {},
            {"version": "1.1.0", "files": {"amd64": {"key": "shion-agent-linux-amd64-1.1.0"}}},
        )
        with (
            patch.object(upgrades, "release", return_value=release),
            patch.object(upgrades._system_storage, "download_url", return_value="url"),
            self.assertRaises(TaskFailure) as failure,
        ):
            await upgrades.perform(state, {"client_id": "1", "version": "1.1.0"})
        self.assertEqual(failure.exception.code, "agent_upgrade_rejected")
        self.assertEqual(call.await_count, 2)
