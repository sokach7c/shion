"""Alert transitions, durable notification deduplication and template sandbox."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from monitoring_support import MonitoringCase
from pydantic import ValidationError
from sqlalchemy import func, select

from app.models import AlertEvent, AlertRule, AlertState, Notification, Task
from app.schemas.alerts import AlertTemplates, EventRecord, RuleInput
from app.services.observability import alert_templates as templates
from app.services.observability import alerts as service
from app.services.observability import metrics as metric_service
from app.services.observability import queries
from app.services.system import notifications


class AlertTests(MonitoringCase):
    async def rule(self, **values):
        return await service.save(
            self.alerts,
            RuleInput.model_validate(
                {
                    "name": "CPU",
                    "metric": "cpu.usage",
                    "enabled": True,
                    "threshold": "80",
                    "duration": 0,
                    "recovery": 0,
                    "client_ids": ["1"],
                    **values,
                }
            ),
        )

    async def evaluate(self, seconds=0):
        instant = self.at + timedelta(seconds=seconds)
        with (
            patch.object(service, "utc_now", return_value=instant.isoformat()),
            patch.object(queries, "time", SimpleNamespace(time=lambda: instant.timestamp())),
        ):
            await service.evaluate(self.alerts)

    async def sample(self, value, seconds):
        instant = self.at + timedelta(seconds=seconds)
        with patch.object(metric_service, "time", SimpleNamespace(time=lambda: instant.timestamp())):
            self.assertEqual((await self.report([self.point(value=value, seconds=seconds)]))["result"], "accepted")

    async def test_trigger_recovery_notification_dedupe_and_delivery_projection(self):
        rule = await self.rule(
            notification_templates={
                "trigger_title": "High: {{ client_name }}",
                "recovery_body": "Recovered {{ recovery_value }}",
            }
        )
        await notifications.save_settings(
            self.resources.notifications,
            {"bark_enabled": True, "bark_key": "offline-key", "bark_url": "https://example.org"},
        )
        await self.sample("95", 0)
        await self.evaluate(0)
        await self.evaluate(0)  # No new sample; cannot double-fire.
        await service.notifications(self.alerts)
        await service.notifications(self.alerts)
        await asyncio.gather(*self.resources.notifications.pending_tasks)
        async with self.db.session() as session:
            event = (await session.scalars(select(AlertEvent))).one()
            event_id = event.id
            self.assertEqual(event.status, "firing")
            notice = (await session.scalars(select(Notification))).one()
            self.assertEqual(notice.delivery_status, "sent")
            self.assertIsNotNone(notice.sent_at)
            self.assertIsNone(await session.scalar(select(Task)))
        await self.sample("30", 3)
        await self.evaluate(3)
        await service.notifications(self.alerts)
        await service.notifications(self.alerts)
        await asyncio.gather(*self.resources.notifications.pending_tasks)
        detail = await service.event_detail(self.alerts, event_id)
        EventRecord.model_validate(detail)
        self.assertEqual(detail["status"], "recovered")
        self.assertEqual(detail["recovery_value"], "30")
        self.assertEqual(detail["trigger_delivery"]["status"], "sent")
        self.assertEqual(detail["recovery_delivery"]["status"], "sent")
        self.assertNotIn("task_id", detail["trigger_delivery"])
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.count()).select_from(Notification)), 2)
            self.assertEqual(await session.scalar(select(func.count()).select_from(Task)), 0)
            stored = await session.get(AlertRule, rule["id"])
            assert stored is not None
            self.assertEqual(stored.threshold, Decimal(80))

    async def test_no_samples_and_stale_samples_never_mean_zero_or_recovery(self):
        await self.rule()
        await self.evaluate(0)
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 0)
        await self.sample("90", 0)
        await self.evaluate(0)
        await self.evaluate(180)
        async with self.db.session() as session:
            event = (await session.scalars(select(AlertEvent))).one()
            state = (await session.scalars(select(AlertState))).one()
            self.assertEqual(event.status, "firing")
            self.assertEqual(state.status, "unknown")
            self.assertIsNone(state.healthy_since)

    async def test_duration_uses_new_samples_and_restart_discards_pending_time(self):
        await self.rule(duration=60, recovery=60)
        await self.sample("90", 0)
        await self.evaluate(0)
        for seconds in (10, 20, 30, 40, 50):
            await self.sample("90", seconds)
            await self.evaluate(seconds)
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 0)
        self.alerts.first_scan = True  # Controller restarted: continuity cannot be assumed.
        await self.sample("90", 60)
        await self.evaluate(60)
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 0)
        for seconds in (70, 80, 90, 100, 110, 120):
            await self.sample("90", seconds)
            await self.evaluate(seconds)
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 1)
        for seconds in (130, 140, 150, 160, 170, 180, 190):
            await self.sample("30", seconds)
            await self.evaluate(seconds)
        self.assertEqual((await service.listing(self.alerts, events=True))["items"][0]["status"], "recovered")


class TemplateTests(TestCase):
    def test_defaults_custom_if_filters_and_bounds(self):
        template = AlertTemplates(
            trigger_title="{{ client_name | upper }}",
            trigger_body="{% if metric == 'cpu.usage' %}CPU {{ value }}{% else %}Other{% endif %}",
        )
        result = templates.render_notification(template.model_dump(), "trigger", templates.sample_context("trigger"))
        self.assertEqual(result["body"], "CPU 92.5")
        default = templates.render_notification(None, "recovery", templates.sample_context("recovery"))
        self.assertIn("35.2", default["body"])
        with self.assertRaises(ValueError):
            templates.render_text("{{ client_name }}", {"client_name": "x" * 300}, 200)

    def test_sandbox_rejects_objects_calls_loops_arithmetic_and_unknown_variables(self):
        invalid = [
            "{{ client_name.__class__ }}",
            "{{ range(100000) }}",
            "{% for x in value %}{{ x }}{% endfor %}",
            "{{ 'x' * 100000000 }}",
            "{{ secret }}",
            "{% include 'private' %}",
            "{{ value | attr('__class__') }}",
        ]
        for source in invalid:
            with self.subTest(source=source), self.assertRaises(ValidationError):
                AlertTemplates(trigger_body=source)
