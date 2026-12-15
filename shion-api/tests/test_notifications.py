"""Notification delivery."""

import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI, Request
from sqlalchemy import select
from sqlalchemy.orm import Session
from support import DomainCase, SQLiteCase, required_row

from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps, infrastructure
from app.common.errors import Unauthorized, UpstreamError
from app.core.safe_fetch import FetchError
from app.models import Notification, Task
from app.schemas.persistent_settings import (
    NotificationConfig,
)
from app.services.system import notifications, settings
from app.services.system.tasks import TaskState


class NotificationTests(DomainCase):
    async def asyncSetUp(self):
        self.runner = TaskState(self.db)
        self.notices = notifications.NotificationState(self.db, self.runner)
        self.addAsyncCleanup(self.runner.close)
        self.addAsyncCleanup(notifications.close, self.notices)
        self.post = self.enterContext(patch.object(notifications, "post_json", return_value={"code": 200}))
        await settings.write_setting(
            self.db, "notifications.config", NotificationConfig(bark_enabled=True, bark_key="test-device")
        )

    async def test_notify_creates_and_deduplicates_real_notification(self):
        ids = await notifications.notify(self.notices, "alert:one", "标题", "正文")
        again = await notifications.notify(self.notices, "alert:one", "标题", "正文")
        self.assertEqual(ids, again)
        self.assertEqual(len(ids), 1)
        with Session(self.engine) as session:
            rows = list(session.scalars(select(Notification)))
            self.assertEqual(len(rows), 1)
            self.assertEqual((rows[0].channel, rows[0].resource, rows[0].title), ("bark", "alert", "标题"))
            self.assertEqual(rows[0].delivery_status, "pending")
            self.assertIsNone(rows[0].sent_at)
        self.post.assert_not_awaited()

    async def test_task_unfinished_delivers_once_without_recursive_failure_notice(self):
        await self.runner.report_unfinished("42", "agent.upgrade", "failed", "failed", "升级未完成")
        await self.runner.report_unfinished("42", "agent.upgrade", "failed", "failed", "升级未完成")
        await notifications.close(self.notices)
        with Session(self.engine) as session:
            notice = session.scalars(select(Notification)).one()
            self.assertEqual((notice.resource, notice.target_id, notice.level), ("task", "42", "error"))
            self.assertIsNotNone(notice.sent_at)
            self.assertIsNone(session.scalar(select(Task)))
        self.post.assert_awaited_once()
        self.assertFalse(self.notices.pending_tasks)
        self.assertFalse(self.notices.in_flight)

    async def test_fetch_error_persists_safe_detail_and_does_not_replay(self):
        ids = await notifications.notify(self.notices, "alert:blocked", "标题", "正文")
        self.post.side_effect = FetchError("目标为内网地址，已拦截", code="private_address_blocked")
        self.assertEqual(await notifications.send_bark(self.notices, ids[0]), "目标为内网地址，已拦截")
        with Session(self.engine) as session:
            row = required_row(session, Notification, ids[0])
            self.assertEqual(
                notifications.delivery_info(row),
                {"status": "failed", "reason": "目标为内网地址，已拦截", "sent_at": None},
            )
        await notifications.deliver(self.notices, ids)
        await notifications.close(self.notices)
        self.post.assert_awaited_once()

    async def test_test_failure_is_synchronous_and_does_not_expose_key(self):
        for failure in (ValueError("test-device"), RuntimeError("test-device")):
            self.post.side_effect = failure
            with self.assertRaises(UpstreamError) as error:
                await notifications.send_test(self.notices)
            self.assertEqual(error.exception.code, "bark_delivery_failed")
            self.assertNotIn("test-device", error.exception.detail)
        with Session(self.engine) as session:
            notices = list(session.scalars(select(Notification)))
            self.assertEqual(len(notices), 2)
            for notice in notices:
                self.assertEqual(notice.delivery_status, "failed")
                self.assertTrue(notice.delivery_error)
                self.assertNotIn("test-device", notice.delivery_error or "")
                self.assertIsNone(notice.sent_at)
            self.assertIsNone(session.scalar(select(Task)))

    async def test_close_cancels_stalled_request_and_stops_new_delivery(self):
        started = asyncio.Event()

        async def stall(*args):
            started.set()
            await asyncio.Event().wait()

        self.post.side_effect = stall
        ids = await notifications.notify(self.notices, "alert:stalled", "标题", "正文")
        await notifications.deliver(self.notices, ids)
        await asyncio.wait_for(started.wait(), 1)
        await notifications.deliver(self.notices, ids)
        self.assertEqual(self.notices.in_flight, set(ids))
        self.assertEqual(len(self.notices.pending_tasks), 1)
        with patch.object(notifications, "DRAIN_TIMEOUT", 0):
            await notifications.close(self.notices)
        await notifications.deliver(self.notices, ids)
        self.assertFalse(self.notices.pending_tasks)
        self.assertFalse(self.notices.in_flight)
        self.post.assert_awaited_once()
        with Session(self.engine) as session:
            row = required_row(session, Notification, ids[0])
            self.assertEqual((row.delivery_status, row.delivery_error), ("failed", "服务关闭，投递中断"))


class NotificationInboxTests(SQLiteCase):
    async def test_inbox_route_enforces_admin_auth(self):
        app = FastAPI()
        register_exception_handlers(app)
        app.state.resources = SimpleNamespace(database=self.db)
        app.include_router(infrastructure.router, prefix="/api/v1")
        authenticated, permissions = True, ["system.manage"]

        async def claims(request: Request):
            if not authenticated:
                raise Unauthorized("请登录")
            value = {"sub": "1", "permissions": permissions, "user": {"username": "admin"}}
            request.state.authenticated_claims = value
            return value

        app.dependency_overrides[deps.authenticate] = claims
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            ok_resp = await client.get("/api/v1/notifications/inbox")
            self.assertEqual(ok_resp.status_code, 200)
            self.assertEqual(ok_resp.json()["data"], {"task_errors": [], "active_tasks": [], "issues": []})

            permissions = ["profile.view"]
            self.assertEqual((await client.get("/api/v1/notifications/inbox")).status_code, 403)

            authenticated = False
            self.assertEqual((await client.get("/api/v1/notifications/inbox")).status_code, 401)
