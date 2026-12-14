"""Startup recovery and background polling."""

import asyncio
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from sqlalchemy.orm import Session
from support import MemoryCase, required_row

from app.api.v1 import clients as clients_api
from app.models import Log, Task
from app.services.fleet import releases, transport, upgrades
from app.services.system import tasks


class StartupAndPollingTests(MemoryCase):
    def test_obsolete_probe_polling_and_unused_hooks_are_removed(self):
        for name in (
            "probe_reply",
            "poll_probe",
            "finish_pull_report",
            "dispatch_probe",
            "probe_sync_at",
            "probe_poll_at",
            "pull_report_tasks",
        ):
            self.assertFalse(hasattr(self.transport, name), name)
        app = FastAPI()
        app.include_router(clients_api.remote_router, prefix="/api/v1")
        self.assertFalse(any("/remote/probe/" in path for path in app.openapi()["paths"]))
        for name in ("defer", "resume_due", "report_interrupted"):
            self.assertFalse(hasattr(tasks.TaskState, name))
        self.assertFalse(hasattr(tasks, "TaskDeferred"))
        self.assertFalse(hasattr(upgrades, "version_confirmation_due"))
        self.assertFalse(hasattr(releases, "stop"))

    async def test_poll_expires_old_heartbeats(self):
        self.clients.seen["1"] = -100
        self.transport.refresh = AsyncMock()
        with patch.object(transport.asyncio, "sleep", side_effect=asyncio.CancelledError):
            with self.assertRaises(asyncio.CancelledError):
                await self.transport.poll()
        self.transport.refresh.assert_not_awaited()
        self.assertNotIn("1", self.clients.seen)

    async def test_startup_recovery_keeps_interrupted_and_unknown_semantics(self):
        with Session(self.engine) as session:
            session.add(Task(id="301", kind="test", source="system", status="running"))
            session.add(Log(id="302", actor_name="test", action="test", resource="test", status="pending"))
            session.commit()
        await tasks.TaskState(self.db).recover()
        with Session(self.engine) as session:
            task = required_row(session, Task, "301")
            self.assertEqual(task.status, "interrupted")
            self.assertEqual(task.error_code, "process_interrupted")
            self.assertEqual(required_row(session, Log, "302").status, "unknown")

    async def test_release_startup_only_reconciles_schedule_once(self):
        with patch.object(releases, "scan") as scan:
            await releases.initialize(Mock())
        scan.assert_awaited_once()
