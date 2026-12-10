"""Alert notification roots must outlive pending recovery processing."""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

from sqlalchemy import select
from support import SQLiteCase

from app.models import AlertEvent, Notification, Task
from app.schemas.history import HistorySettings
from app.services.observability import alerts
from app.services.system import history, notifications
from app.services.system.tasks import TaskState

OLD = "2020-01-01T00:00:00.000Z"
CLOSED = "2020-01-01T00:05:00.000Z"


class AlertHistoryTests(SQLiteCase):
    async def seed(self):
        async with self.db.session(write=True) as session:
            for index, (status, processed, category) in enumerate(
                (
                    ("firing", False, "offline"),
                    ("recovered", False, "alert"),
                    ("recovered", True, "alert"),
                    ("closed", False, "alert"),
                ),
                1,
            ):
                eid, nid, tid = str(100 + index), str(200 + index), str(300 + index)
                session.add(
                    AlertEvent(
                        id=eid,
                        rule_id="1",
                        client_id="1",
                        rule_name="规则",
                        client_name="客户端",
                        metric="offline" if category == "offline" else "cpu.usage",
                        dimension="{}",
                        value="1" if category == "offline" else "90",
                        recovery_value="0" if category == "offline" else "30",
                        condition="gt 80; 180s",
                        status=status,
                        created_at=OLD,
                        closed_at=None if status == "firing" else CLOSED,
                        trigger_processed=True,
                        recovery_processed=processed,
                    )
                )
                session.add(
                    Task(id=tid, kind="notification.bark", source="system", status="succeeded", finished_at=OLD)
                )
                session.add(
                    Notification(
                        id=nid,
                        event_key=f"alert:{eid}:trigger",
                        dedupe_key=f"alert:{eid}:trigger:bark:global",
                        channel="bark",
                        level="warning",
                        title="告警",
                        body="内容",
                        resource=category,
                        target_id=eid,
                        task_id=tid,
                        created_at=OLD,
                        sent_at=OLD,
                    )
                )
            session.add(
                Notification(
                    id="205",
                    event_key="task:101",
                    dedupe_key="task:101:bark:global",
                    channel="bark",
                    level="info",
                    title="其他通知",
                    body="内容",
                    resource="task",
                    target_id="101",
                    created_at=OLD,
                    sent_at=OLD,
                )
            )

    async def test_active_events_preserve_notices_and_tasks_until_recovery_processed(self):
        await self.seed()
        state = history.HistoryState(self.db)
        result = await history.retire(state, HistorySettings())
        self.assertEqual(result["notifications"], 3)
        self.assertEqual(result["tasks"], 2)
        async with self.db.session(write=True) as session:
            self.assertEqual(set(await session.scalars(select(Notification.id))), {"201", "202"})
            self.assertEqual(set(await session.scalars(select(Task.id))), {"301", "302"})
            firing = await session.get(AlertEvent, "101")
            assert firing
            firing.status, firing.closed_at = "recovered", CLOSED
            # A suppressed trigger is also needed to decide whether recovery should be sent.
            notice = await session.get(Notification, "202")
            assert notice
            notice.sent_at, notice.suppressed_reason = None, "channel_disabled"
        self.assertEqual((await history.retire(state, HistorySettings()))["notifications"], 0)
        async with self.db.session(write=True) as session:
            for eid in ("101", "102"):
                row = await session.get(AlertEvent, eid)
                assert row
                row.recovery_processed = True
        result = await history.retire(state, HistorySettings())
        self.assertEqual((result["notifications"], result["tasks"]), (2, 2))

    async def test_old_trigger_still_allows_recovery_after_retirement(self):
        await self.seed()
        await history.retire(history.HistoryState(self.db), HistorySettings())
        tasks = TaskState(self.db)
        self.addAsyncCleanup(tasks.close)
        notifier = notifications.NotificationState(self.db, tasks)
        await notifications.save_settings(notifier, {"bark_enabled": True, "bark_key": "offline-test-key"})
        state = alerts.AlertState(self.db, cast(Any, SimpleNamespace(delete_in_session=[])), notifier)
        async with self.db.session(write=True) as session:
            event = await session.get(AlertEvent, "101")
            assert event
            event.status, event.closed_at = "recovered", CLOSED
        with patch.object(tasks, "launch"):
            await alerts.notifications(state)
        async with self.db.session() as session:
            notice = (
                await session.scalars(select(Notification).where(Notification.event_key == "alert:101:recovery"))
            ).one()
            self.assertIsNone(notice.suppressed_reason)
            self.assertIsNotNone(notice.task_id)
            self.assertIn("已上线", notice.body)
            event = await session.get(AlertEvent, "101")
            assert event
            self.assertTrue(event.recovery_processed)
