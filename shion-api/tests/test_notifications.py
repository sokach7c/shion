"""Notification delivery."""

import asyncio
from datetime import UTC, datetime, timedelta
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
from app.models import AlertEvent, Certificate, CertificateVersion, MetricMaintenanceState, Notification, Task
from app.models.storage_types import utc_timestamp
from app.schemas.persistent_settings import (
    AccessSetting,
    AgentReleaseSetting,
    FakeSiteRepoSetting,
    GeoDataSetting,
    GeoFileStatus,
    NotificationConfig,
    ReleaseSnapshot,
)
from app.schemas.storage import StorageConfiguration
from app.services.fleet.releases import source_digest
from app.services.system import geodata, inbox, notifications, records, settings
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

    async def test_send_test_waits_for_confirmation_without_task(self):
        # Explicit tests bypass the ordinary notification switch, as before.
        await settings.write_setting(
            self.db,
            "notifications.config",
            NotificationConfig(notifications_enabled=False, bark_enabled=True, bark_key="test-device"),
        )
        self.assertEqual(await notifications.send_test(self.notices), {"message": "测试通知已发送"})
        with Session(self.engine) as session:
            notice = session.scalars(select(Notification)).one()
            self.assertEqual((notice.resource, notice.delivery_status), ("test", "sent"))
            self.assertIsNotNone(notice.sent_at)
            self.assertIsNone(session.scalar(select(Task)))
        self.post.assert_awaited_once_with(
            "https://api.day.app/push",
            {"device_key": "test-device", "title": "Shion 测试通知", "body": "通知渠道连接测试。"},
        )
        page = await records.page(self.db, Notification, 1, 10, [])
        self.assertEqual(page["items"][0]["delivery_status"], "sent")
        self.assertIsNone(page["items"][0]["user_id"])
        self.assertIsNone(page["items"][0]["read_at"])

        self.assertNotIn("task_id", page["items"][0])
        self.assertNotIn("delivery_error", page["items"][0])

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

    async def test_rechecks_policy_and_marks_only_pending_interrupted_at_startup(self):
        pending = await notifications.notify(self.notices, "alert:pending", "标题", "正文")
        suppressed = await notifications.notify(self.notices, "alert:disabled", "标题", "正文")
        await notifications.send_test(self.notices)
        await notifications.save_settings(self.notices, {"bark_enabled": False})
        await notifications.send_bark(self.notices, suppressed[0])
        await notifications.recover(self.notices)
        with Session(self.engine) as session:
            lost = required_row(session, Notification, pending[0])
            self.assertEqual((lost.delivery_status, lost.delivery_error), ("failed", "服务重启，投递中断"))
            skipped = required_row(session, Notification, suppressed[0])
            self.assertEqual((skipped.delivery_status, skipped.suppressed_reason), ("suppressed", "channel_disabled"))
            sent = session.scalars(select(Notification).where(Notification.resource == "test")).one()
            self.assertEqual(sent.delivery_status, "sent")
            self.assertIsNone(session.scalar(select(Task)))
        self.post.assert_awaited_once()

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
    async def test_inbox_aggregates_abnormal_tasks_active_tasks_and_system_issues(self):
        empty = await inbox.summary(self.db)
        self.assertEqual(empty, {"task_errors": [], "active_tasks": [], "issues": []})

        now = datetime.now(UTC)
        storage_cfg = StorageConfiguration(
            endpoint="https://s3.example.com",
            bucket="shion",
            region="us-east-1",
            access_key_id="ak",
            secret_access_key="sk",
        )
        await settings.write_setting(
            self.db,
            "system.access",
            AccessSetting(status="failed", error="端口 443 已被占用", revision="1"),
        )
        await settings.write_setting(
            self.db,
            "geodata.config",
            GeoDataSetting(
                files={
                    "geoip": GeoFileStatus(source=geodata.source_hash("geoip"), error="下载超时"),
                    "geosite": GeoFileStatus(source="stale-hash", error="不应展示的旧错误"),
                },
            ),
        )
        await settings.write_setting(
            self.db,
            "fake_sites.repo",
            FakeSiteRepoSetting(last_error="归档缺少 metadata.json"),
        )
        await settings.write_setting(self.db, "system.storage", storage_cfg)
        await settings.write_setting(
            self.db,
            "agent.updates",
            AgentReleaseSetting(
                snapshot=ReleaseSnapshot(
                    source=source_digest(storage_cfg),
                    status="error",
                    error="签名校验失败",
                    checked_at=utc_timestamp(now),
                )
            ),
        )

        async with self.db.session(write=True) as session:
            session.add_all(
                [
                    Task(kind="geodata.sync", source="request", status="running"),
                    Task(kind="certificates.issue", source="request", status="failed", error_message="DNS 校验失败"),
                    Task(
                        kind="xray.control",
                        source="request",
                        status="interrupted",
                        error_code="process_interrupted",
                        error_message="主控重启中断",
                    ),
                    Task(
                        kind="xray.control",
                        source="request",
                        status="interrupted",
                        error_code="cancelled_by_admin",
                        error_message="已由管理员取消排队任务",
                    ),
                    Task(kind="sessions.cleanup", source="schedule", status="succeeded"),
                    AlertEvent(
                        rule_id="10",
                        client_id="20",
                        rule_name="高 CPU 告警",
                        client_name="Tokyo-01",
                        metric="cpu.usage",
                        dimension="{}",
                        value="92%",
                        condition="gt 80; 180s",
                        status="firing",
                        trigger_processed=True,
                        recovery_processed=False,
                    ),
                    AlertEvent(
                        rule_id="11",
                        client_id="20",
                        rule_name="已恢复告警",
                        client_name="Tokyo-01",
                        metric="offline",
                        dimension="{}",
                        value="offline",
                        condition="gt 0; 60s",
                        status="recovered",
                        closed_at=utc_timestamp(now),
                        trigger_processed=True,
                        recovery_processed=True,
                    ),
                    MetricMaintenanceState(job_key="cleanup", cursor={}, error_code="maintenance_failed"),
                ]
            )
            expired_cert = Certificate(name="expired.example", source="manual", domains=["expired.example"])
            failing_cert = Certificate(
                name="acme.example", source="acme", domains=["acme.example"], last_error="ACME 限流"
            )
            expiring_cert = Certificate(
                name="soon.example", source="manual", domains=["soon.example"], renew_before_days=14
            )
            healthy_cert = Certificate(name="ok.example", source="manual", domains=["ok.example"], renew_before_days=14)
            session.add_all([expired_cert, failing_cert, expiring_cert, healthy_cert])
            await session.flush()

            v_expired = CertificateVersion(
                certificate_id=expired_cert.id,
                material={"cert": "secret"},
                fingerprint="a" * 64,
                domains=["expired.example"],
                issuer="Test",
                issued_at=utc_timestamp(now - timedelta(days=90)),
                expires_at=utc_timestamp(now - timedelta(days=2)),
            )
            v_expiring = CertificateVersion(
                certificate_id=expiring_cert.id,
                material={"cert": "secret"},
                fingerprint="b" * 64,
                domains=["soon.example"],
                issuer="Test",
                issued_at=utc_timestamp(now - timedelta(days=80)),
                expires_at=utc_timestamp(now + timedelta(days=5)),
            )
            v_healthy = CertificateVersion(
                certificate_id=healthy_cert.id,
                material={"cert": "secret"},
                fingerprint="c" * 64,
                domains=["ok.example"],
                issuer="Test",
                issued_at=utc_timestamp(now - timedelta(days=10)),
                expires_at=utc_timestamp(now + timedelta(days=60)),
            )
            session.add_all([v_expired, v_expiring, v_healthy])
            await session.flush()
            expired_cert.current_version_id = v_expired.id
            expiring_cert.current_version_id = v_expiring.id
            healthy_cert.current_version_id = v_healthy.id

        statements = self.trace()
        result = await inbox.summary(self.db)
        self.assertFalse(any("material" in sql for sql in statements))
        self.assertEqual(len(result["active_tasks"]), 1)
        self.assertEqual(result["active_tasks"][0]["kind"], "geodata.sync")
        self.assertEqual(len(result["task_errors"]), 2)
        self.assertEqual({t["status"] for t in result["task_errors"]}, {"failed", "interrupted"})

        issue_ids = [item["id"] for item in result["issues"]]
        self.assertTrue(issue_ids[0].startswith("alert:"))
        self.assertIn(f"cert:expired:{expired_cert.id}", issue_ids)
        self.assertIn(f"cert:error:{failing_cert.id}", issue_ids)
        self.assertIn(f"cert:expiring:{expiring_cert.id}", issue_ids)
        self.assertNotIn(f"cert:expiring:{healthy_cert.id}", issue_ids)
        self.assertIn("geodata:geoip", issue_ids)
        self.assertNotIn("geodata:geosite", issue_ids)
        self.assertIn("fake_sites:repo", issue_ids)
        self.assertIn("agent_releases:check", issue_ids)
        self.assertIn("monitoring:cleanup", issue_ids)
        self.assertTrue(any(item["id"].startswith("access:failed:") for item in result["issues"]))
        # Error issues are sorted ahead of warning issues.
        severities = [item["severity"] for item in result["issues"]]
        self.assertEqual(severities, sorted(severities, key=lambda s: 0 if s == "error" else 1))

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
