"""Rule revisions, state transitions, safe templates and durable notification integration."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from monitoring_support import MonitoringCase
from pydantic import ValidationError
from sqlalchemy import func, select

from app.common.errors import Conflict, NotFound
from app.models import AlertEvent, AlertRule, AlertState, Client, Notification, Task, XrayPublication, XrayVersion
from app.schemas.alerts import AlertTemplates, EventRecord, RuleInput, RuleRecord
from app.services.fleet import clients
from app.services.observability import alert_templates as templates
from app.services.observability import alerts as service
from app.services.observability import metrics as metric_service
from app.services.observability import queries
from app.services.observability import settings as monitoring_settings
from app.services.system import notifications


class AlertTests(MonitoringCase):
    async def test_isolated_registration_and_bounded_titles(self):
        async with self.db.session(write=True) as session:
            client = await session.get(Client, "1")
            assert client
            client.name = "节" * 120
        await self.rule(name="first")
        await self.rule(name="警" * 100)
        await self.sample("91", 0)
        await self.evaluate()
        original = notifications.notify

        async def fail_once(*args, **kwargs):
            if args[2].endswith("first"):
                raise ValueError("test")
            return await original(*args, **kwargs)

        with patch.object(notifications, "notify", fail_once):
            await service.notifications(self.alerts)
        async with self.db.session() as session:
            rows = list(await session.scalars(select(Notification).order_by(Notification.id)))
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[0].suppressed_reason, "registration_failed")
            self.assertEqual(len(rows[1].title), 200)
            self.assertTrue(all(await session.scalars(select(AlertEvent.trigger_processed))))

    async def test_reverse_samples_between_scans_reset_both_timers(self):
        await self.rule(duration=60, recovery=60)
        for seconds, value in (
            (0, "90"),
            (50, "10"),
            (60, "90"),
            (120, "90"),
            (130, "10"),
            (165, "90"),
            (190, "10"),
            (250, "10"),
        ):
            await self.sample(value, seconds)
            if seconds not in (50, 165):
                await self.evaluate(seconds)
            if seconds == 60:
                self.assertEqual((await service.listing(self.alerts, events=True))["total"], 0)
            if seconds == 190:
                self.assertEqual((await service.listing(self.alerts, events=True))["items"][0]["status"], "firing")
        self.assertEqual((await service.listing(self.alerts, events=True))["items"][0]["status"], "recovered")

    async def test_alert_query_independent_of_console_and_failing_client(self):
        await self.rule(client_ids=[])
        await self.sample("95", 0)
        original = queries.alert_points

        async def points(db, cid, *args):
            if cid == "2":
                raise ValueError("offline")
            return await original(db, cid, *args)

        with patch.object(queries, "latest", side_effect=AssertionError), patch.object(queries, "alert_points", points):
            await self.evaluate()
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 1)

    async def test_probe_change_closes_firing_without_recovery(self):
        from app.schemas.metrics import ProbeSettings

        saved = await monitoring_settings.update_probes(self.metrics, ProbeSettings(province="bj"))
        self.revision = (await self.dispatch("sync"))["config_revision"]
        await self.rule(metric="probe.rtt")
        tags = {"province": "bj", "operator": "ct", "engine": "tcp_connect", "target_revision": saved["revision"]}
        await self.report([self.point("probe.rtt", "95", tags=tags)])
        await self.evaluate()
        await monitoring_settings.update_probes(self.metrics, ProbeSettings(province="bj"))
        await self.evaluate(2)
        row = (await service.listing(self.alerts, events=True))["items"][0]
        self.assertEqual(row["status"], "closed")
        self.assertTrue(row["close_reason"])
        self.assertIsNone(row["recovery_value"])

    async def test_applied_inbound_removal_closes_firing(self):
        metric = "xray.inbound.uplink.rate"
        await self.rule(metric=metric)
        await self.report([self.point(metric, "95", tags={"object_id": "102"}, window_ms=3000)])
        await self.evaluate()
        async with self.db.session(write=True) as session:
            session.add(
                XrayVersion(
                    id="105",
                    client_id="1",
                    version=2,
                    editor={},
                    config='{"_shion":{"metrics":{"inbound":{}}}}',
                    digest="a" * 64,
                    actor="test",
                    description="",
                )
            )
            session.add(XrayPublication(id="106", client_id="1", version=2, status="applied", report={}))
        await self.evaluate(2)
        row = (await service.listing(self.alerts, events=True))["items"][0]
        self.assertEqual(row["status"], "closed")
        self.assertTrue(row["close_reason"])
        self.assertIsNone(row["recovery_value"])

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

    async def test_rule_crud_revisions_unique_names_and_disabled_state(self):
        created = await self.rule()
        RuleRecord.model_validate(created)
        self.assertEqual(created["threshold"], "80.00")
        with self.assertRaises(Conflict):
            await self.rule(name="cpu")
        payload = RuleInput.model_validate(
            {k: v for k, v in created.items() if k not in {"id", "created_at", "updated_at"}}
        )
        updated = await service.save(self.alerts, payload.model_copy(update={"enabled": False}), created["id"])
        with self.assertRaises(Conflict):
            await service.save(self.alerts, payload, created["id"])
        listed = await service.listing(self.alerts)
        self.assertEqual(listed["items"][0]["evaluation_status"], "disabled")
        with self.assertRaises(Conflict):
            await service.remove(self.alerts, created["id"], created["revision"])
        await service.remove(self.alerts, created["id"], updated["revision"])
        self.assertEqual((await service.listing(self.alerts))["total"], 0)
        with self.assertRaises(NotFound):
            await service.remove(self.alerts, created["id"], updated["revision"])

    async def test_large_threshold_is_exact_in_sqlite_and_pg_storage_type(self):
        from sqlalchemy.dialects import postgresql, sqlite

        from app.models.storage_types import MetricDecimal

        value = "9007199254740993.13"
        rule = await self.rule(metric="network.rx.rate", threshold=value)
        self.assertEqual(rule["threshold"], value)
        async with self.db.session() as session:
            stored = await session.get(AlertRule, rule["id"])
            assert stored is not None
            self.assertEqual(stored.threshold, Decimal(value))
        for dialect in (postgresql.dialect(), sqlite.dialect()):
            field = MetricDecimal()
            encoded = field.process_bind_param(Decimal(value), dialect)
            self.assertEqual(field.process_result_value(encoded, dialect), Decimal(value))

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
            self.assertEqual(notice.title, "High: monitor")
            self.assertEqual(notice.delivery_status, "sent")
            self.assertIsNotNone(notice.sent_at)
            self.assertIsNone(await session.scalar(select(Task)))
        self.post.assert_awaited_once()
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
        self.assertEqual(self.post.await_count, 2)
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

    async def test_maintenance_pauses_and_rule_mutation_closes_event(self):
        rule = await self.rule()
        await self.sample("90", 0)
        await self.evaluate(0)
        async with self.db.session(write=True) as session:
            client = await session.get(Client, "1")
            assert client is not None
            client.maintenance = True
        await self.sample("20", 3)
        await self.evaluate(3)
        async with self.db.session() as session:
            state = (await session.scalars(select(AlertState))).one()
            self.assertEqual(state.status, "paused")
            self.assertEqual((await session.scalars(select(AlertEvent))).one().status, "firing")
        await service.remove(self.alerts, rule["id"], rule["revision"])
        await service.notifications(self.alerts)
        async with self.db.session() as session:
            self.assertEqual((await session.scalars(select(AlertEvent))).one().status, "closed")
            self.assertEqual((await session.scalars(select(Notification))).one().suppressed_reason, "event_closed")
            self.assertEqual(await session.scalar(select(func.count()).select_from(AlertState)), 0)

    async def test_offline_startup_grace_then_trigger_and_client_deletion(self):
        await self.rule(metric="offline", threshold="0")
        await self.evaluate(0)
        self.assertEqual((await service.listing(self.alerts, events=True))["total"], 0)
        self.alerts.started -= 91
        await self.evaluate(1)
        events = await service.listing(self.alerts, events=True)
        self.assertEqual(events["total"], 1)
        self.assertEqual(events["items"][0]["value"], "1")
        await clients.remove(self.resources.clients, "1")
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.count()).select_from(AlertState)), 0)
            self.assertEqual((await session.scalars(select(AlertEvent))).one().status, "closed")

    async def test_recovery_waits_for_trigger_and_suppression_is_durable(self):
        started, release = asyncio.Event(), asyncio.Event()

        async def delay(*args):
            started.set()
            await release.wait()
            return {"code": 200}

        self.post.side_effect = delay
        await self.rule()
        await notifications.save_settings(
            self.resources.notifications, {"bark_enabled": True, "bark_key": "offline-key"}
        )
        await self.sample("90", 0)
        await self.evaluate(0)
        await service.notifications(self.alerts)
        await asyncio.wait_for(started.wait(), 1)
        await self.sample("20", 3)
        await self.evaluate(3)
        await service.notifications(self.alerts)
        self.post.assert_awaited_once()
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.count()).select_from(Notification)), 1)
            self.assertFalse((await session.scalars(select(AlertEvent))).one().recovery_processed)
        await notifications.save_settings(self.resources.notifications, {"bark_enabled": False})
        with patch.object(service, "logger") as log:
            await service.notifications(self.alerts)
            self.assertEqual(log.info.call_args.args[-1], "channel_disabled")
        release.set()
        await asyncio.gather(*self.resources.notifications.pending_tasks)
        self.post.assert_awaited_once()
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.count()).select_from(Notification)), 2)
            self.assertTrue((await session.scalars(select(AlertEvent))).one().recovery_processed)

    async def test_suppressed_trigger_keeps_recovery_suppressed_with_diagnostic(self):
        await self.rule()
        await self.sample("90", 0)
        await self.evaluate(0)
        await service.notifications(self.alerts)
        await notifications.save_settings(self.resources.notifications, {"bark_enabled": True, "bark_key": "test-key"})
        await self.sample("20", 3)
        await self.evaluate(3)
        with patch.object(service, "logger") as log:
            await service.notifications(self.alerts)
            self.assertEqual(log.info.call_args.args[-1], "trigger_suppressed")
        async with self.db.session() as session:
            event = (await session.scalars(select(AlertEvent))).one()
            notice = (
                await session.scalars(
                    select(Notification).where(Notification.event_key == f"alert:{event.id}:recovery")
                )
            ).one()
            self.assertTrue(event.recovery_processed)
            self.assertEqual(notice.suppressed_reason, "trigger_suppressed")
            self.assertEqual(notice.delivery_status, "suppressed")


class TemplateTests(TestCase):
    def event(self, **changes):
        return SimpleNamespace(
            **{
                "id": "100000000000000001",
                "rule_id": "2",
                "client_id": "3",
                "rule_name": "CPU 过高",
                "client_name": "节点一",
                "metric": "cpu.usage",
                "dimension": "{}",
                "value": "92.5",
                "recovery_value": "35.2",
                "condition": "gt 80; 180s",
                "created_at": "2026-01-01T00:00:00.000Z",
                "closed_at": "2026-01-01T00:05:00.000Z",
                **changes,
            }
        )

    def test_readable_defaults_keep_legacy_context_values(self):
        event = self.event()
        for phase in ("trigger", "recovery"):
            context = templates.event_context(event, phase, "CPU 使用率")
            self.assertEqual(set(context), set(templates.VARIABLES))
            self.assertEqual(set(templates.sample_context(phase)), set(templates.VARIABLES))
            self.assertEqual(context["event_id"], event.id)
            self.assertEqual(context["dimension"], "{}")
            self.assertEqual(context["condition"], "gt 80; 180s")
            self.assertEqual(context["value"], "92.5")
            self.assertEqual(context["triggered_at"], event.created_at)
            self.assertEqual(context["recovery_value"], "35.2" if phase == "recovery" else "")
            self.assertEqual(context["recovered_at"], event.closed_at if phase == "recovery" else "")
            self.assertEqual(context["dimension_label"], "")
            self.assertEqual(context["condition_display"], "> 80% 持续 3 分钟")
            message = templates.render_notification(None, phase, context)
            self.assertEqual(message["title"], f"[{'告警' if phase == 'trigger' else '恢复'}] 节点一 · CPU 过高")
            self.assertNotIn("{}", message["body"])
            self.assertNotIn(event.id, message["body"])
            self.assertNotIn(".000Z", message["body"])
            self.assertIn("92.5%", message["body"])
            if phase == "recovery":
                self.assertIn("35.2%（触发值：92.5%）", message["body"])
                self.assertIn("持续时长：5 分钟", message["body"])
                self.assertIn("2026-01-01 00:05:00 UTC", message["body"])
            else:
                self.assertEqual(context["duration_display"], "")
                self.assertEqual(context["recovery_value_display"], "")
                self.assertEqual(context["recovered_at_display"], "")
            legacy = "{{ event_id }}|{{ rule_name }}|{{ value }}|{{ condition }}|{{ dimension }}|{{ triggered_at }}|{{ recovered_at }}"
            self.assertEqual(
                templates.render_text(legacy, context, 10000),
                f"{event.id}|CPU 过高|92.5|gt 80; 180s|{{}}|{event.created_at}|{context['recovered_at']}",
            )

    def test_units_dimensions_conditions_and_utc_time(self):
        for metric, value, expected in (
            ("memory.usage", "80", "80.0%"),
            ("cpu.usage", "92.56", "92.6%"),
            ("network.rx.rate", "1024", "1 KiB/s"),
            ("network.tx.rate", "1572864", "1.5 MiB/s"),
            ("memory.used", "1073741824", "1 GiB"),
            ("memory.used", "512", "512 B"),
            ("probe.rtt", "12.50", "12.5 ms"),
            ("system.load", "1.20", "1.2"),
            ("offline", "1", "离线"),
            ("offline", "0", "在线"),
        ):
            with self.subTest(metric=metric, value=value):
                self.assertEqual(templates.value_display(metric, value), expected)
        self.assertEqual(templates.condition_display("cpu.usage", "lt 80.01; 0s"), "< 80.01%")
        self.assertEqual(templates.condition_display("network.rx.rate", "gt 1048576; 60s"), "> 1 MiB/s 持续 1 分钟")
        self.assertEqual(templates.condition_display("offline", "gt 0; 180s"), "持续 3 分钟")
        for dimension, expected in (
            ("{}", ""),
            ('{"interface_id":"eth0"}', "eth0"),
            ('{"window":"1m"}', "window=1m"),
            ('{"operator":"ct","province":"bj"}', "operator=ct · province=bj"),
        ):
            context = templates.event_context(self.event(dimension=dimension), "trigger", "CPU")
            self.assertEqual(context["dimension_label"], expected)
        context = templates.event_context(
            self.event(created_at="2026-01-01T08:00:00.000+08:00", closed_at="2026-01-01T01:12:00.000Z"),
            "recovery",
            "CPU",
        )
        self.assertEqual(context["triggered_at_display"], "2026-01-01 00:00:00 UTC")
        self.assertEqual(context["duration_display"], "1 小时 12 分钟")
        self.assertEqual(templates.duration_display(0), "0 秒")
        self.assertEqual(templates.duration_display(59), "59 秒")

    def test_offline_defaults_and_missing_recovery_value(self):
        event = self.event(metric="offline", rule_name="离线", value="1", recovery_value="0", condition="gt 0; 180s")
        for phase in ("trigger", "recovery"):
            context = templates.event_context(event, phase, "客户端离线")
            text = templates.render_notification(None, phase, context)["body"]
            self.assertIn("状态：离线" if phase == "trigger" else "状态：已上线", text)
            self.assertNotIn("当前值", text)
            self.assertNotIn("事件", text)
        missing = templates.event_context(self.event(recovery_value=None), "recovery", "CPU")
        self.assertEqual(missing["recovery_value_display"], "未记录")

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
