"""Terminal reconciliation failures and cancellation of local waits only."""

import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI, Request
from sqlalchemy.orm import Session
from support import MemoryCase, SQLiteCase, required_row

from app.api import audit
from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps, infrastructure
from app.common.errors import Conflict, Forbidden
from app.models import Log, Task
from app.models.base import utc_now
from app.schemas.xray import XrayDiagnosis
from app.services.fleet.maintenance import blocking_task_info
from app.services.system.tasks import TaskState
from app.services.xray import service as xray
from app.services.xray._commands import force_authorization_sync
from app.services.xray.diagnosis import diagnose
from app.services.xray.policies import TERMINAL_SYNC_ERRORS


class WaitCancellationTests(MemoryCase):
    async def asyncSetUp(self):
        self.runner = TaskState(self.db)
        self.addAsyncCleanup(self.runner.close)
        self.app = FastAPI()
        self.app.include_router(infrastructure.router, prefix="/api/v1")
        register_exception_handlers(self.app)
        self.app.dependency_overrides[deps.tasks_state] = lambda: self.runner

        async def admin(request: Request):
            request.state.authenticated_claims = {"sub": "7", "user": {"username": "admin"}}

        self.app.dependency_overrides[deps.require_admin] = admin
        self.enterContext(patch.object(audit, "get_database", return_value=None))
        self.intent = self.enterContext(patch.object(audit, "record_intent", return_value="99"))
        self.enterContext(patch.object(audit, "complete"))

    async def post_cancel(self, tid):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as http:
            return await http.post(f"/api/v1/tasks/{tid}/cancel")

    def add_task(self, kind="xray.control", action="sync", status="pending", tid="700"):
        with Session(self.engine) as db:
            db.add(Log(id=tid, actor_name="test", action="test", resource="tasks", status="pending"))
            db.add(
                Task(
                    id=tid,
                    kind=kind,
                    source="request",
                    status=status,
                    lock_key=f"{kind}:1",
                    log_id=tid,
                    payload={"client_id": "1", "action": action},
                    started_at=utc_now() if status == "running" else None,
                )
            )
            db.commit()
        return tid

    async def test_pending_cancel_prevents_execution_and_settles_audit(self):
        called = AsyncMock(return_value={})
        settle = AsyncMock(return_value=False)
        self.runner.register("agent.upgrade", called, settle=settle)
        tid = self.add_task("agent.upgrade", "upgrade")
        response = await self.post_cancel(tid)
        self.assertEqual(response.status_code, 200)
        data = response.json()["data"]
        self.assertEqual(
            (data["status"], data["error_code"], data["error_message"]),
            ("interrupted", "cancelled_by_admin", "已由管理员取消排队任务"),
        )
        await self.runner.execute(tid)
        called.assert_not_awaited()
        settle.assert_awaited_once()
        with Session(self.engine) as db:
            self.assertEqual(required_row(db, Log, tid).status, "interrupted")
        self.assertEqual(self.intent.call_args.kwargs["action"], "tasks.cancel")
        self.assertFalse(self.runner.running_tasks)
        self.assertEqual((await self.post_cancel(tid)).status_code, 409)

    async def test_running_sync_cancel_waits_for_cleanup_and_releases_slot(self):
        started, exited = asyncio.Event(), asyncio.Event()

        async def run(payload):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                exited.set()
            return {}

        self.runner.register("xray.control", run, settle=xray.settle_control)
        tid = self.add_task()
        handle = self.runner.launch(tid)
        await asyncio.wait_for(started.wait(), 1)
        async with self.db.session() as db:
            task = await blocking_task_info(db, "1")
        assert task is not None
        self.assertEqual(task["label"], "强制同步授权")
        self.assertTrue(task["cancelable"])
        responses = await asyncio.wait_for(asyncio.gather(self.post_cancel(tid), self.post_cancel(tid)), 2)
        self.assertIn(200, [r.status_code for r in responses])
        self.assertTrue(all(r.status_code in (200, 409) for r in responses))
        self.assertTrue(exited.is_set())
        assert handle
        self.assertTrue(handle.done())
        self.assertFalse(self.runner.running_tasks)
        self.assertFalse(self.runner.slot_owners)
        with Session(self.engine) as db:
            row = required_row(db, Task, tid)
            self.assertEqual(
                (row.status, row.error_code, row.error_message),
                ("interrupted", "cancelled_by_admin", "已由管理员取消等待"),
            )
            self.assertEqual(required_row(db, Log, tid).status, "interrupted")
        async with self.db.session() as db:
            self.assertIsNone(await blocking_task_info(db, "1"))

    async def test_running_remote_changes_are_never_cancelable(self):
        for index, (kind, action) in enumerate(
            [
                ("agent.upgrade", "upgrade"),
                ("xray.control", "restart"),
                ("xray.control", "start"),
                ("xray.control", "stop"),
                ("warp.operation", "register"),
                ("fake_sites.operation", "deploy"),
                ("certificates.deploy", "deploy"),
                ("agent.master-url", "migrate"),
            ]
        ):
            tid = self.add_task(kind, action, "running", str(800 + index))
            response = await self.post_cancel(tid)
            self.assertEqual(response.status_code, 409)
            self.assertIn("task_not_cancelable", response.text)
            with Session(self.engine) as db:
                self.assertEqual(required_row(db, Task, tid).status, "running")

    async def test_orphan_wait_and_finished_or_missing_tasks(self):
        tid = self.add_task(status="running")
        response = await self.post_cancel(tid)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"]["error_code"], "cancelled_by_admin")
        self.assertIn("task_already_finished", (await self.post_cancel(tid)).text)
        self.assertEqual((await self.post_cancel("999")).status_code, 404)

    async def test_cancel_intent_survives_handler_returning_after_cancellation(self):
        started = asyncio.Event()

        async def run(payload):
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                return {"confirmed": True}
            return {}

        self.runner.register("xray.control", run)
        tid = self.add_task()
        self.runner.launch(tid)
        await asyncio.wait_for(started.wait(), 1)
        response = await self.post_cancel(tid)
        self.assertEqual(response.json()["data"]["status"], "interrupted")
        self.assertEqual(response.json()["data"]["result"], {})

    async def test_cancel_requires_admin(self):
        async def denied():
            raise Forbidden("需要管理员权限")

        self.app.dependency_overrides[deps.require_admin] = denied
        self.assertEqual((await self.post_cancel("700")).status_code, 403)
        self.intent.assert_not_awaited()

    async def test_terminal_sync_errors_exit_without_sleep(self):
        self.clients.seen["1"] = time.monotonic()
        self.transport.peers["1"] = Mock()
        for code in TERMINAL_SYNC_ERRORS:
            self.state.failures.entries.clear()

            async def sync(*args, **kwargs):
                self.state.failures.failed(("1", "sync"), "authorization", Conflict("具体同步错误", code=code))
                # A later transient failure must not hide terminal evidence.
                self.state.failures.failed(("1", "other"), "pull", ConnectionError())

            with (
                patch.object(xray, "sync", sync),
                patch("app.services.xray._commands.asyncio.sleep", new_callable=AsyncMock) as sleep,
            ):
                start = time.monotonic()
                result = await asyncio.wait_for(force_authorization_sync(self.state, "1"), 1.5)
                self.assertLess(time.monotonic() - start, 2)
                self.assertFalse(result["confirmed"])
                self.assertEqual(result["error_code"], code)
                sleep.assert_not_awaited()
                self.assertNotIn("1", self.state.manual_syncs)
                if code in {"ledger_generation_retired", "ledger_generation_changed"}:
                    self.assertIn("强制同步无法绕过", result["message"])
                    self.assertIn("state.json", result["message"])
                    self.assertIn("usage.db*", result["message"])

    async def test_transient_sync_still_waits_and_then_confirms(self):
        self.clients.seen["1"] = time.monotonic()
        self.transport.peers["1"] = Mock()
        attempts = 0

        async def sync(*args, **kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                self.state.failures.failed(
                    ("1", "sync"), "authorization", Conflict("恢复等待确认", code="ledger_recovery_pending")
                )
            else:
                self.state.failures.recovered(("1", "sync"))
                self.state.observed["1"] = time.monotonic(), dict(stopped=True, running=False, offline_protection=False)
                self.state.sync_success["1"] = time.monotonic()

        receipt = AsyncMock(side_effect=lambda *args: SimpleNamespace(report={"reported_at": utc_now()}, revision="1"))
        self.state.authorization.provider = Mock(receipt=receipt)
        with (
            patch.object(xray, "sync", sync),
            patch("app.services.xray._commands.asyncio.sleep", new_callable=AsyncMock) as sleep,
        ):
            result = await asyncio.wait_for(force_authorization_sync(self.state, "1"), 1.5)
        self.assertTrue(result["confirmed"])
        sleep.assert_awaited_once_with(2)

    async def test_maintenance_keeps_root_cause_and_ledger_has_no_force_button(self):
        self.add_task(status="running")
        async with self.db.session() as db:
            task = await blocking_task_info(db, "1")
        args = dict(
            online=True,
            maintenance=task,
            runtime={},
            publication=None,
            failures=[
                dict(
                    code="ledger_generation_retired",
                    detail="旧账本代次已退役",
                    stage="authorization",
                    last_seen=time.monotonic(),
                )
            ],
            required={},
            geodata_ready=True,
            overdue=False,
        )
        diagnosis = XrayDiagnosis.model_validate(diagnose(**args))
        self.assertEqual((diagnosis.task_id, diagnosis.cancelable, diagnosis.action), ("700", True, "open_tasks"))
        for text in ("强制同步授权", "执行中", "耗时", "旧账本代次已退役", "ledger_generation_retired"):
            self.assertIn(text, diagnosis.detail)
        args["maintenance"] = None
        diagnosis = XrayDiagnosis.model_validate(diagnose(**args))
        self.assertEqual((diagnosis.category, diagnosis.action), ("authorization", "none"))
        for text in ("Token", "停止 Agent", "备份", "state.json", "usage.db*", "用量基线"):
            self.assertIn(text, diagnosis.hint)


class CancellationDatabaseTests(SQLiteCase):
    async def test_start_and_cancel_are_serialized(self):
        runner = TaskState(self.db)
        self.addAsyncCleanup(runner.close)
        release = asyncio.Event()
        called = False

        async def run(payload):
            nonlocal called
            called = True
            await release.wait()
            return {}

        runner.register("agent.upgrade", run)
        for cancel_first in (True, False, True, False):
            called = False
            release.clear()
            tid = await runner.enqueue("agent.upgrade", "request")
            if cancel_first:
                cancelling = asyncio.create_task(runner.cancel(tid))
                worker = runner.launch(tid)
            else:
                worker = runner.launch(tid)
                cancelling = asyncio.create_task(runner.cancel(tid))
            try:
                result = await asyncio.wait_for(cancelling, 2)
                self.assertEqual(result["status"], "interrupted")
                self.assertFalse(called)
            except Conflict as error:
                self.assertEqual(error.code, "task_not_cancelable")
            finally:
                release.set()
                assert worker
                await asyncio.wait_for(worker, 2)
            self.assertFalse(runner.running_tasks)
