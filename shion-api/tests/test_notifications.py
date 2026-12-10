"""Notification delivery."""

import asyncio
import hashlib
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
from app.common.errors import Unauthorized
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
from app.services.system import inbox, notifications, records, settings
from app.services.system.tasks import TaskFailure, TaskState


class NotificationTests(DomainCase):
    async def asyncSetUp(self):
        self.runner = TaskState(self.db)
        self.notices = notifications.NotificationState(self.db, self.runner)
        self.addAsyncCleanup(self.runner.close)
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
            self.assertIsNone(rows[0].task_id)
            self.assertIsNone(rows[0].sent_at)
        self.post.assert_not_awaited()

    async def test_send_test_creates_launches_and_confirms_delivery(self):
        # Explicit tests bypass the ordinary notification switch, as before.
        await settings.write_setting(
            self.db,
            "notifications.config",
            NotificationConfig(notifications_enabled=False, bark_enabled=True, bark_key="test-device"),
        )
        task_id = await notifications.send_test(self.notices, actor=None, log=None)
        await asyncio.wait_for(asyncio.gather(*self.runner.active), 1)
        with Session(self.engine) as session:
            task = required_row(session, Task, task_id)
            notice = required_row(session, Notification, task.payload["notification_id"])
            self.assertEqual(task.status, "succeeded")
            self.assertEqual(notice.task_id, task_id)
            self.assertEqual(notice.resource, "test")
            self.assertIsNotNone(notice.sent_at)
        self.post.assert_awaited_once_with(
            "https://api.day.app/push",
            {"device_key": "test-device", "title": "Shion 测试通知", "body": "通知渠道连接测试。"},
        )
        page = await records.page(self.db, Notification, 1, 10, [])
        self.assertEqual(page["items"][0]["delivery_status"], "sent")
        self.assertIsNone(page["items"][0]["user_id"])
        self.assertIsNone(page["items"][0]["read_at"])

    async def test_task_unfinished_delivers_once_without_recursive_failure_notice(self):
        await notifications.task_unfinished(self.notices, "42", "agent.upgrade", "失败", "升级未完成")
        await asyncio.wait_for(asyncio.gather(*self.runner.active), 1)
        await notifications.task_unfinished(self.notices, "43", "notification.bark", "失败", "通知未完成")
        with Session(self.engine) as session:
            rows = list(session.scalars(select(Notification)))
            self.assertEqual(len(rows), 1)
            self.assertEqual((rows[0].resource, rows[0].target_id, rows[0].level), ("task", "42", "error"))
            self.assertIsNotNone(rows[0].sent_at)
        self.post.assert_awaited_once()

    async def test_fetch_error_preserves_safe_code_and_never_marks_sent(self):
        ids = await notifications.notify(self.notices, "alert:blocked", "标题", "正文")
        self.post.side_effect = FetchError("目标为内网地址，已拦截", code="private_address_blocked")
        with self.assertRaises(TaskFailure) as failure:
            await notifications.send_bark(self.notices, {"notification_id": ids[0]})
        self.assertEqual(failure.exception.code, "private_address_blocked")
        self.assertEqual(failure.exception.detail, "目标为内网地址，已拦截")
        with Session(self.engine) as session:
            self.assertIsNone(required_row(session, Notification, ids[0]).sent_at)


class NotificationInboxTests(SQLiteCase):
    async def test_inbox_aggregates_abnormal_tasks_active_tasks_and_system_issues(self):
        empty = await inbox.summary(self.db)
        self.assertEqual(empty, {"task_errors": [], "active_tasks": [], "issues": []})

        now = datetime.now(UTC)
        geo_url = "https://example.com/geoip.dat"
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
                geoip_url=geo_url,
                geosite_url="https://example.com/geosite.dat",
                files={
                    "geoip": GeoFileStatus(source=hashlib.sha256(geo_url.encode()).hexdigest(), error="下载超时"),
                    "geosite": GeoFileStatus(source="stale-hash", error="不应展示的旧错误"),
                },
            ),
        )
        await settings.write_setting(
            self.db,
            "fake_sites.repo",
            FakeSiteRepoSetting(repo_url="https://github.com/org/sites", last_error="归档缺少 metadata.json"),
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
