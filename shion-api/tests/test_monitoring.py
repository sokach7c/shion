"""Durable probe ingestion, exact aggregation, dual-dialect queries and projections."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from monitoring_support import MonitoringCase
from sqlalchemy import event, func, select
from sqlalchemy.dialects import postgresql, sqlite

from app.common.errors import Conflict, Invalid, NotFound
from app.models import MetricIngestState, MetricRollup, MetricRollupJob, MetricSeries, User
from app.schemas.metric_store import MetricPolicySettings, MetricStorageSettings
from app.schemas.metrics import MetricHistory, MetricQuery, ProbeSettings, XrayMetricSummary
from app.schemas.monitoring import ClientSummary, MonitoringSettings, UserTrafficResult
from app.services.fleet import clients
from app.services.observability import aggregate, maintenance, queries, settings, summary, users
from app.services.observability import metrics as metric_service
from app.services.observability.common import (
    MAX_RANGE_MS,
    choose_step,
    resolve_window,
    split_interval,
    storage_resolution,
)


class IngestTests(MonitoringCase):
    async def test_display_labels_have_separate_window_budget(self):
        points = [
            self.point(
                "network.rx.rate",
                "1",
                tags={"interface_id": "eth0"},
                window_ms=1000,
                labels={"interface_name": str(index)},
                seconds=-index,
            )
            for index in range(257)
        ]
        self.assertEqual((await self.report(points))["result"], "rejected")
        self.assertEqual((await self.report([self.point(labels={"random": "value"})]))["result"], "rejected")
        self.assertEqual((await self.report(points[:1]))["result"], "accepted")

    async def test_report_loads_only_the_series_and_rollups_in_this_batch(self):
        self.assertEqual((await self.report([self.point(), self.point("memory.usage")]))["result"], "accepted")
        loaded_series, loaded_rollups = [], []

        def series_loaded(row, context):
            loaded_series.append((row.id, row.metric_name))

        def rollup_loaded(row, context):
            loaded_rollups.append(row.series_id)

        event.listen(MetricSeries, "load", series_loaded)
        event.listen(MetricRollup, "load", rollup_loaded)
        try:
            self.assertEqual((await self.report([self.point(seconds=1)]))["result"], "accepted")
        finally:
            event.remove(MetricSeries, "load", series_loaded)
            event.remove(MetricRollup, "load", rollup_loaded)
        self.assertEqual([name for _, name in loaded_series], ["cpu.usage"])
        self.assertTrue(loaded_rollups)
        self.assertEqual(set(loaded_rollups), {loaded_series[0][0]})

    async def test_replay_and_nonconsecutive_reports_merge_by_sample_time(self):
        point = self.point()
        self.assertEqual((await self.report([point]))["result"], "accepted")
        for sequence in ("9", "9", "2"):
            result = await self.report([self.point(value="60")], sequence=sequence)
            self.assertEqual(result["result"], "accepted")
        with self.assertRaises(Invalid):
            await self.report([], sequence="-1")
        async with self.db.session() as session:
            series = (await session.scalars(select(MetricSeries))).one()
            self.assertEqual(series.latest_value, 50)
        self.epoch = str(uuid4())
        # An unknown inbound rejects the whole batch, including the otherwise valid point.
        failed = await self.report(
            [
                self.point(value="90", seconds=3),
                self.counter("xray.inbound.uplink.total", tags={"object_id": "999"}, seconds=3),
            ]
        )
        self.assertEqual(failed["result"], "rejected")
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.sum(MetricRollup.count))), 1)
            ingest = (await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))).one()
            self.assertNotEqual(ingest.report_epoch, self.epoch)
            self.assertEqual((await session.scalars(select(MetricSeries))).one().status, "ok")
        self.assertEqual((await self.report([self.point(value="60", seconds=3)]))["result"], "accepted")

    async def test_epoch_change_is_atomic_with_first_valid_report_and_config_confirmation(self):
        await self.report([self.counter()])
        previous = self.epoch
        self.epoch = str(uuid4())
        self.metrics.closing = True
        self.assertEqual((await self.report([]))["result"], "backpressure")
        self.metrics.closing = False
        stale = await self.dispatch("report", report_epoch=self.epoch, config_revision="1", points=[])
        self.assertEqual(stale["result"], "config_stale")
        async with self.db.session() as session:
            ingest = await session.get(MetricIngestState, "1")
            assert ingest
            self.assertEqual(ingest.report_epoch, previous)
            series = await session.scalar(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            assert series
            self.assertEqual((series.status, series.counter_epoch), ("ok", "boot"))
        self.assertEqual((await self.report([]))["result"], "accepted")
        async with self.db.session() as session:
            ingest = await session.get(MetricIngestState, "1")
            assert ingest
            self.assertEqual(ingest.report_epoch, self.epoch)
            for series in await session.scalars(select(MetricSeries)):
                self.assertEqual((series.status, series.counter_epoch), ("pending", None))
        config = await metric_service.config(self.metrics, "1")
        self.assertEqual(config["applied_revision"], self.revision)
        self.assertEqual(config["group_status"]["apply"], "applied")
        self.assertTrue(config["committed_at"])

    async def test_concurrent_duplicates_commit_only_once(self):
        payload = {
            "report_epoch": self.epoch,
            "config_revision": self.revision,
            "points": [self.point()],
        }
        results = await asyncio.gather(*(self.dispatch("report", **payload) for _ in range(5)))
        self.assertEqual([r["result"] for r in results], ["accepted"] * 5)
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.sum(MetricRollup.count))), 1)

    async def test_large_counters_exact_deltas_reset_and_new_epoch(self):
        baseline = 10**30 + 17
        self.assertEqual((await self.report([self.counter(value=str(baseline))]))["result"], "accepted")
        await self.report([self.counter(value=str(baseline + 101), seconds=3)])
        async with self.db.session() as session:
            row = (
                await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            ).one()
            self.assertEqual(row.counter_value, Decimal(baseline + 101))
            self.assertEqual(row.display_value, Decimal(101))
        reset = await queries.display_reset(self.db, "1", "interface")
        self.assertEqual(reset["series"], 1)
        await self.report([self.counter(value=str(baseline + 111), seconds=6)])
        traffic = (await queries.traffic_batch(self.db, ["1"]))["1"]
        self.assertEqual(Decimal(traffic["display"][0]["value"]), 10)
        self.assertIsNone(traffic["cycle_used_bytes"])
        self.assertTrue(traffic["cycle_incomplete"])
        await self.report([self.counter(value="9", seconds=9, epoch="reboot")])
        async with self.db.session() as session:
            row = (
                await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            ).one()
            self.assertEqual(row.display_value, Decimal(111))
            delta = (
                await session.scalars(select(MetricSeries).where(MetricSeries.metric_name.endswith(".delta")))
            ).one()
            self.assertIsNone(delta.latest_value)
        # Epoch changes also break the baseline even if the Agent reuses a counter epoch.
        self.epoch = str(uuid4())
        await self.report([self.counter(value="500", seconds=12, epoch="reboot")])
        async with self.db.session() as session:
            row = (
                await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            ).one()
            self.assertEqual(row.display_value, Decimal(111))

    async def test_counter_gap_and_backward_sample_never_inflate_traffic(self):
        await self.report([self.counter(value="100", seconds=-60)])
        await self.report([self.counter(value="300", seconds=0)])
        await self.report([self.counter(value="500", seconds=-1)])
        async with self.db.session() as session:
            row = (
                await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            ).one()
            self.assertEqual(row.display_value, 0)
            self.assertEqual(row.counter_value, 300)
            self.assertGreater(await session.scalar(select(func.sum(MetricRollup.gap_count))) or 0, 0)

    async def test_retention_zero_keeps_live_values_and_policy_revision_conflict(self):
        policy = await settings.storage_settings(self.db)
        payload = MetricPolicySettings.model_validate(
            {
                "storage": policy.storage.model_dump(),
                "metrics": {"revision": None, "overrides": {"cpu.usage": {"retention_days": 0}}},
            }
        )
        await settings.update_storage_settings(self.db, payload)
        with self.assertRaises(Conflict):
            await settings.update_storage_settings(self.db, payload)
        await self.report([self.point()])
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(func.count()).select_from(MetricRollup)), 0)
        latest = await queries.clients_latest(self.db, ["1"])
        self.assertEqual(latest[0]["value"], "50")
        history = await queries.client_history(self.db, "1", "1h", "system")
        self.assertEqual(history["availability"][0]["reason"], "retention_disabled")

    async def test_client_delete_atomically_reclaims_metrics_jobs_and_ingest_state(self):
        await self.report([self.point()])
        async with self.db.session() as session:
            self.assertGreater(await session.scalar(select(func.count()).select_from(MetricRollupJob)) or 0, 0)
        await clients.remove(self.resources.clients, "1")
        async with self.db.session() as session:
            for model in (MetricSeries, MetricRollup, MetricRollupJob):
                self.assertEqual(await session.scalar(select(func.count()).select_from(model)), 0)
            self.assertEqual(
                await session.scalar(
                    select(func.count()).select_from(MetricIngestState).where(MetricIngestState.client_id == "1")
                ),
                0,
            )

    async def test_disabled_sampling_and_invalid_shapes_never_confirm_config(self):
        previous = await settings.sampling(self.db)
        previous["groups"]["system"] = False
        await settings.update_sampling(self.metrics, MonitoringSettings.model_validate(previous))
        self.revision = (await self.dispatch("sync"))["config_revision"]
        self.assertEqual((await self.report([self.point()]))["result"], "rejected")
        async with self.db.session() as session:
            row = (await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))).one()
            self.assertIsNone(row.report_epoch)
            self.assertIsNone(row.committed_at)
        for point in (
            self.point(value="NaN"),
            self.point(value="101"),
            self.point(status="error"),
            self.counter(value="1.5"),
            self.point(tags={"unknown": "tag"}),
        ):
            with self.subTest(point=point), self.assertRaises(Invalid):
                await self.dispatch("report", report_epoch=self.epoch, config_revision=self.revision, points=[point])

    async def test_cleanup_preserves_coarse_history_and_removes_disabled_retention(self):
        await self.report([self.point(), self.counter()])
        await maintenance.maintain(self.db)
        async with self.db.session() as session:
            self.assertEqual(
                set(await session.scalars(select(MetricRollup.resolution_ms).distinct())),
                {60000, 300000, 3600000, 86400000},
            )
        policy = await settings.storage_settings(self.db)
        payload = MetricPolicySettings.model_validate(
            {
                "storage": policy.storage.model_dump(),
                "metrics": {"revision": policy.metrics.revision, "overrides": {"cpu.usage": {"retention_days": 0}}},
            }
        )
        await settings.update_storage_settings(self.db, payload)
        # Clear the scan cursor on the first tick, then process this series again.
        await maintenance.maintain(self.db)
        await maintenance.maintain(self.db)
        async with self.db.session() as session:
            series = (await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "cpu.usage"))).one()
            self.assertEqual(series.latest_value, 50)
            self.assertEqual(
                await session.scalar(
                    select(func.count()).select_from(MetricRollup).where(MetricRollup.series_id == series.id)
                ),
                0,
            )
            self.assertGreater(await session.scalar(select(func.count()).select_from(MetricRollup)) or 0, 0)

    async def test_commit_failure_rolls_back_samples_jobs_and_epoch(self):
        from app.services.observability import store

        original = store.add_sample

        async def failed(*args, **kwargs):
            await original(*args, **kwargs)
            await args[0].flush()
            raise ValueError("injected_after_flush")

        with patch.object(store, "add_sample", side_effect=failed):
            self.assertEqual((await self.report([self.point()]))["result"], "rejected")
        async with self.db.session() as session:
            for model in (MetricSeries, MetricRollup, MetricRollupJob):
                self.assertEqual(await session.scalar(select(func.count()).select_from(model)), 0)
            row = (await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))).one()
            self.assertIsNone(row.report_epoch)
            self.assertIsNone(row.committed_at)
        self.assertEqual((await self.report([self.point()]))["result"], "accepted")

    async def test_shutdown_drains_actual_inflight_commit_and_refuses_new_reports(self):
        entered, release = asyncio.Event(), asyncio.Event()
        original = metric_service.write_report

        async def delayed(*args):
            entered.set()
            await release.wait()
            return await original(*args)

        with patch.object(metric_service, "write_report", side_effect=delayed):
            writing = asyncio.create_task(self.report([self.point()]))
            await asyncio.wait_for(entered.wait(), 2)
            closing = asyncio.create_task(metric_service.close(self.metrics))
            try:
                await asyncio.sleep(0)
                self.assertFalse(closing.done())
                self.assertEqual((await self.report([]))["result"], "backpressure")
            finally:
                release.set()
                result = await asyncio.wait_for(writing, 3)
                await asyncio.wait_for(closing, 3)
            self.assertEqual(result["result"], "accepted")
            self.assertEqual(self.metrics.pending, 0)


class ProjectionTests(MonitoringCase):
    async def test_history_batches_and_excludes_later_samples(self):
        self.at = self.at.replace(second=0, microsecond=0) - timedelta(minutes=3)
        points = [
            self.point("disk.usage", "40", tags={"filesystem_id": str(index)}, seconds=seconds)
            for index in range(60)
            for seconds in (2, 89)
        ]
        self.assertEqual((await self.report(points))["result"], "accepted")
        statements = []

        def capture(conn, cursor, statement, *args):
            if "metric_rollup" in statement:
                statements.append(statement)

        event.listen(self.db.engine.sync_engine, "before_cursor_execute", capture)
        try:
            history = await queries.client_history(
                self.db, "1", group="system", start=self.at, end=self.at + timedelta(seconds=65)
            )
        finally:
            event.remove(self.db.engine.sync_engine, "before_cursor_execute", capture)
        self.assertEqual(len(history["items"]), 60)
        self.assertEqual(len(statements), 2)
        self.assertEqual(history["end"], (self.at + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:00.000Z"))

    async def test_rollup_deadline_does_not_skip_retention(self):
        with (
            patch.object(maintenance.time, "monotonic", side_effect=[0, 5, 5, 5]),
            patch.object(maintenance, "cleanup_batch", return_value=False) as cleanup,
        ):
            await maintenance.maintain(self.db)
        cleanup.assert_awaited_once_with(self.db)

    def test_retention_promotes_presets_and_custom_to_daily(self):
        policy = MetricStorageSettings(
            minute_retention_minutes=20, five_minute_retention_minutes=80, hour_retention_hours=25
        )
        self.assertEqual(resolve_window("7d", storage=policy)[2], 86400000)
        self.assertEqual(
            resolve_window("1h", self.at - timedelta(days=5), self.at - timedelta(days=2), storage=policy)[2], 86400000
        )

    async def test_rollups_restart_idempotence_and_query_fallback(self):
        await self.report([self.point(value="20", seconds=0), self.point(value="40", seconds=3)])
        query = MetricQuery(
            client_ids=["1"],
            names=["cpu.usage"],
            start=self.at - timedelta(minutes=5),
            end=self.at + timedelta(seconds=5),
            resolution_ms=300000,
            aggregations=["sum", "avg", "count", "p50"],
        )
        before = await queries.history(self.db, query)
        MetricHistory.model_validate(before)
        self.assertEqual(sum(Decimal(i["sum"]) for i in before["items"]), 60)
        await maintenance.maintain(self.db)
        after = await queries.history(self.db, query)
        self.assertEqual(before["items"], after["items"])
        await self.db.initialize()  # Restarts preserve materialized buckets and stream cursors.
        await maintenance.maintain(self.db)
        self.assertEqual(after["items"], (await queries.history(self.db, query))["items"])
        # Late accepted data dirties existing parents and is visible before maintenance.
        await self.report([self.point(value="60", seconds=6)])
        query.end = self.at + timedelta(seconds=9)
        pending = await queries.history(self.db, query)
        self.assertEqual(sum(Decimal(i["sum"]) for i in pending["items"]), 120)
        await maintenance.maintain(self.db)
        self.assertEqual(pending["items"], (await queries.history(self.db, query))["items"])
        progress = await maintenance.progress(self.db)
        self.assertEqual(progress[0]["backlog_count"], 0)
        self.assertIsNotNone(progress[1]["completed_at"])

    async def test_tag_selection_and_user_observations_without_plans(self):
        tags = {"object_id": "102", "user_id": "201"}
        await self.report(
            [self.counter(f"xray.user_inbound.{d}.total", "100", tags=tags) for d in ("uplink", "downlink")]
        )
        await self.report(
            [self.counter(f"xray.user_inbound.{d}.total", "130", seconds=3, tags=tags) for d in ("uplink", "downlink")]
        )
        view = await users.inbounds(self.db, cid="1", iid="102", uid="201", range_name="1h")
        UserTrafficResult.model_validate(view)
        self.assertEqual(view["total"], 1)
        self.assertEqual((await users.inbounds(self.db, iid="102"))["total"], 1)
        self.assertEqual(Decimal(view["items"][0]["uplink"]), 30)
        self.assertEqual(view["items"][0]["inbound_label"], "Inbound")
        self.assertTrue(view["incomplete"])
        self.assertEqual((await users.inbounds(self.db, search="no-match"))["total"], 0)
        history = await users.user_history(self.db, "1", "102", "201", "1h")
        self.assertEqual({tuple(i["tags"].items()) for i in history["items"]}, {tuple(tags.items())})
        query = MetricQuery(client_ids=["1"], names=["xray.user_inbound.uplink.total"], tags={"user_id": "202"})
        self.assertEqual(await queries.latest(self.db, query), [])

    async def test_xray_mapping_summary_and_display_reset_do_not_touch_history(self):
        tags = {"object_id": "102"}
        for seconds, amount in [(0, "100"), (3, "115")]:
            await self.report(
                [
                    self.counter(f"xray.inbound.{d}.total", amount, seconds=seconds, tags=tags)
                    for d in ("uplink", "downlink")
                ]
            )
        runtime = {"running_version": 1, "publication": {"version": 1}, "runtime": {"running": True}}
        with patch.object(metric_service._xray_service, "get_state", return_value=runtime):
            result = await metric_service.xray_summary(self.resources.xray, "1")
            XrayMetricSummary.model_validate(result)
            self.assertEqual(result["items"][0]["uplink"], "15")
            self.assertEqual(result["budget"]["active"], 1)
            self.assertTrue(result["mapping_available"])
            reset = await metric_service.xray_reset(self.resources.xray, "1", "102")
            self.assertEqual(reset["series"], 2)
            self.assertEqual((await metric_service.xray_summary(self.resources.xray, "1"))["items"][0]["uplink"], "0")
        view = await summary.client_summary(self.db, "1", "1h")
        ClientSummary.model_validate(view)
        self.assertEqual(Decimal(view["xray"]["uplink"]), 15)

    async def test_probe_targets_revision_pairs_and_summary(self):
        saved = await settings.update_probes(self.metrics, ProbeSettings(province="bj"))
        cfg = await self.dispatch("sync")
        self.assertEqual(len(cfg["targets"]), 3)
        self.assertEqual(cfg["targets"][0]["host"], "bj-ct-v4.ip.zstaticcdn.com")
        self.revision = cfg["config_revision"]
        tags = {"province": "bj", "operator": "ct", "engine": "tcp_connect", "target_revision": saved["revision"]}
        await self.report(
            [
                self.point("probe.sent", "5", tags=tags),
                self.point("probe.received", "4", tags=tags),
                self.point("probe.rtt", "25.5", tags=tags),
            ]
        )
        result = await summary.client_summary(self.db, "1", "1h")
        self.assertEqual(Decimal(result["probe"]["ct"]["failure_rate"]), 20)
        self.assertIsNone(result["probe"]["ct"]["loss_rate"])
        self.assertIsNone(result["probe"]["cm"])
        mismatch = [
            self.point("probe.sent", "5", tags=tags, seconds=1),
            self.point("probe.received", "5", tags=tags, seconds=2),
        ]
        self.assertEqual((await self.report(mismatch))["result"], "rejected")
        tags["target_revision"] = "1"
        self.assertEqual(
            (await self.report([self.point("probe.rtt", "8", seconds=3, tags=tags)]))["result"], "rejected"
        )

    async def test_user_traffic_search_and_rollup_query_count(self):
        async with self.db.session(write=True) as session:
            session.add_all(
                User(id=str(index), username=f"team-{index}", nickname="", password_hash="unused")
                for index in range(202, 222)
            )
        for seconds, amount in [(0, "100"), (3, "130")]:
            points = [
                self.counter(
                    f"xray.user_inbound.{direction}.total",
                    amount,
                    seconds=seconds,
                    tags={"object_id": "102", "user_id": str(index)},
                )
                for index in range(201, 222)
                for direction in ("uplink", "downlink")
            ]
            self.assertEqual((await self.report(points))["result"], "accepted")
        statements = []

        def capture(conn, cursor, statement, *args):
            if "metric_rollup" in statement:
                statements.append(statement)

        event.listen(self.db.engine.sync_engine, "before_cursor_execute", capture)
        try:
            result = await users.inbounds(self.db, search="team-", sort="username", offset=5, limit=2)
        finally:
            event.remove(self.db.engine.sync_engine, "before_cursor_execute", capture)
        self.assertEqual(len(statements), 2)
        self.assertEqual(result["total"], 20)
        self.assertEqual([row["username"] for row in result["items"]], ["team-216", "team-215"])
        self.assertEqual(Decimal(result["summary"]["uplink"]), 600)

    async def test_user_traffic_history_across_clients(self):
        tags = {"object_id": "102", "user_id": "201"}
        for seconds, amount in [(0, "100"), (3, "130")]:
            await self.report(
                [
                    self.counter(f"xray.user_inbound.{d}.total", amount, seconds=seconds, tags=tags)
                    for d in ("uplink", "downlink")
                ]
            )
        history = MetricHistory.model_validate(await users.user_traffic_history(self.db, "201", "1h")).model_dump()
        self.assertEqual({point["tags"]["user_id"] for point in history["items"]}, {"201"})
        uplink = [p for p in history["items"] if p["name"] == "xray.user_inbound.uplink.delta"]
        self.assertEqual(sum(Decimal(p["sum"]) for p in uplink), 30)
        async with self.db.session(write=True) as session:
            session.add(User(id="202", username="idle", nickname="", password_hash="unused"))
        empty = await users.user_traffic_history(self.db, "202", "24h")
        MetricHistory.model_validate(empty)
        self.assertEqual((empty["items"], empty["resolution_ms"]), ([], 900000))
        with self.assertRaises(NotFound):
            await users.user_traffic_history(self.db, "999", "1h")

    async def test_refresh_only_change_does_not_invalidate_agent_revision(self):
        previous = await settings.sampling(self.db)
        self.assertEqual(previous["refresh_interval_seconds"], 5)
        saved = await settings.update_sampling(
            self.metrics, MonitoringSettings.model_validate({**previous, "refresh_interval_seconds": 15})
        )
        self.assertEqual(saved.refresh_interval_seconds, 15)
        cfg = await self.dispatch("sync")
        self.assertEqual(cfg["config_revision"], self.revision)
        self.assertNotEqual(saved.revision, previous["revision"])
        with self.assertRaises(Conflict):
            await settings.update_sampling(self.metrics, MonitoringSettings.model_validate(previous))

    async def test_custom_time_range_queries_and_7d_limit(self):
        tags = {"object_id": "102", "user_id": "201"}
        for seconds, amount in [(0, "100"), (3, "140")]:
            await self.report(
                [
                    self.counter(f"xray.user_inbound.{d}.total", amount, seconds=seconds, tags=tags)
                    for d in ("uplink", "downlink")
                ]
            )
        start = self.at - timedelta(hours=2)
        end = self.at + timedelta(seconds=10)
        summary_view = await summary.client_summary(self.db, "1", "24h", start=start, end=end)
        ClientSummary.model_validate(summary_view)
        self.assertEqual(summary_view["range"], "custom")
        self.assertEqual(summary_view["resolution_ms"], 300000)

        client_hist = await queries.client_history(self.db, "1", "24h", "users", start=start, end=end)
        MetricHistory.model_validate(client_hist)
        self.assertEqual(client_hist["resolution_ms"], 300000)

        # Longer windows dynamically scale the bucket resolution (e.g. 24h -> 15m, 7d -> 2h) while conserving sums.
        day_hist = MetricHistory.model_validate(await users.user_traffic_history(self.db, "201", "24h")).model_dump()
        self.assertEqual(day_hist["resolution_ms"], 900000)
        self.assertEqual(
            sum(Decimal(p["sum"]) for p in day_hist["items"] if p["name"] == "xray.user_inbound.uplink.delta"), 40
        )
        week_hist = MetricHistory.model_validate(await users.user_traffic_history(self.db, "201", "7d")).model_dump()
        self.assertEqual(week_hist["resolution_ms"], 7200000)
        self.assertEqual(
            sum(Decimal(p["sum"]) for p in week_hist["items"] if p["name"] == "xray.user_inbound.uplink.delta"), 40
        )

        traffic = await users.inbounds(self.db, cid="1", uid="201", start=start, end=end)
        UserTrafficResult.model_validate(traffic)
        self.assertEqual(Decimal(traffic["items"][0]["uplink"]), 40)

        user_hist = MetricHistory.model_validate(
            await users.user_traffic_history(self.db, "201", start=start, end=end)
        ).model_dump()
        uplink = [p for p in user_hist["items"] if p["name"] == "xray.user_inbound.uplink.delta"]
        self.assertEqual(sum(Decimal(p["sum"]) for p in uplink), 40)

        for bad_start, bad_end in (
            (start, None),
            (None, end),
            (end, start),
            (end - timedelta(days=7, seconds=1), end),
            (start, self.at + timedelta(hours=1)),
        ):
            with self.subTest(start=bad_start, end=bad_end), self.assertRaises(Invalid):
                await users.inbounds(self.db, cid="1", start=bad_start, end=bad_end)

    def test_resolve_window_promotes_resolution_for_older_custom_windows(self):
        storage = MetricStorageSettings()
        now_ms = 1_770_000_000_000
        # 1h window from 3 days ago exceeds minute & 5m retention, so step promotes to 1h.
        start_ms, end_ms, step, label = resolve_window(
            "24h",
            start=self.at.fromtimestamp((now_ms - 3 * 86_400_000) / 1000, tz=self.at.tzinfo),
            end=self.at.fromtimestamp((now_ms - 3 * 86_400_000 + 3_600_000) / 1000, tz=self.at.tzinfo),
            now_ms=now_ms,
            storage=storage,
        )
        self.assertEqual((step, label), (3_600_000, "custom"))
        self.assertLessEqual(end_ms - start_ms, MAX_RANGE_MS)

        for hours, expected_step, expected_storage in (
            (1, 60_000, 60_000),
            (6, 300_000, 300_000),
            (12, 900_000, 300_000),
            (24, 900_000, 300_000),
            (36, 1_800_000, 300_000),
            (72, 3_600_000, 3_600_000),
            (120, 7_200_000, 3_600_000),
            (168, 7_200_000, 3_600_000),
        ):
            with self.subTest(hours=hours):
                chosen = choose_step(hours * 3_600_000)
                self.assertEqual(chosen, expected_step)
                self.assertEqual(storage_resolution(chosen), expected_storage)

    async def test_client_history_adapts_resolution_to_sampling_interval(self):
        # Default probe_interval_seconds=180 (>60) promotes 1h probe history to 5m buckets,
        # while default system_interval_seconds=10 stays at 1m buckets.
        probe_1h = await queries.client_history(self.db, "1", "1h", "probe")
        system_1h = await queries.client_history(self.db, "1", "1h", "system")
        all_1h = await queries.client_history(self.db, "1", "1h", "all")
        MetricHistory.model_validate(probe_1h)
        MetricHistory.model_validate(system_1h)
        MetricHistory.model_validate(all_1h)
        self.assertEqual(probe_1h["resolution_ms"], 300000)
        self.assertEqual(system_1h["resolution_ms"], 60000)
        self.assertEqual(all_1h["resolution_ms"], 60000)

        # Shortening probe_interval_seconds<=60 restores 1m probe buckets;
        # raising system_interval_seconds>60 promotes 1h system/all buckets to 5m.
        current = await settings.sampling(self.db)
        await settings.update_sampling(
            self.metrics,
            MonitoringSettings.model_validate(
                {**current, "probe_interval_seconds": 30, "system_interval_seconds": 120}
            ),
        )
        self.assertEqual((await queries.client_history(self.db, "1", "1h", "probe"))["resolution_ms"], 60000)
        self.assertEqual((await queries.client_history(self.db, "1", "1h", "system"))["resolution_ms"], 300000)
        self.assertEqual((await queries.client_history(self.db, "1", "1h", "all"))["resolution_ms"], 300000)

        # Tiny custom window (<5m) must not promote step beyond its span.
        tiny_custom = await queries.client_history(
            self.db,
            "1",
            "1h",
            "system",
            start=self.at - timedelta(minutes=3),
            end=self.at,
        )
        MetricHistory.model_validate(tiny_custom)
        self.assertEqual(tiny_custom["resolution_ms"], 60000)

    async def test_shortening_probe_interval_avoids_false_gap_without_hiding_real_outage(self):
        saved = await settings.update_probes(self.metrics, ProbeSettings(province="bj"))
        cfg = await self.dispatch("sync")
        self.revision = cfg["config_revision"]
        tags = {"province": "bj", "operator": "ct", "engine": "tcp_connect", "target_revision": saved["revision"]}

        # Report initial probe sample under the default 180s interval.
        first = await self.report([self.point("probe.rtt", "25", seconds=-200, tags=tags)])
        self.assertEqual(first["result"], "accepted")

        # Shorten probe_interval_seconds from 180s -> 30s (without restarting agent / epoch).
        current = await settings.sampling(self.db)
        await settings.update_sampling(
            self.metrics, MonitoringSettings.model_validate({**current, "probe_interval_seconds": 30})
        )
        cfg = await self.dispatch("sync")
        self.revision = cfg["config_revision"]

        # Next sample arrives 180s after the previous one (exceeds 30*3=90s, but within grace).
        after_reconfig = await self.report([self.point("probe.rtt", "28", seconds=-20, tags=tags)])
        self.assertEqual(after_reconfig["result"], "accepted")
        async with self.db.session() as session:
            gap_sum = await session.scalar(
                select(func.sum(MetricRollup.gap_count))
                .join(MetricSeries, MetricSeries.id == MetricRollup.series_id)
                .where(MetricSeries.metric_name == "probe.rtt", MetricRollup.resolution_ms == 60000)
            )
            self.assertEqual(gap_sum, 0)

        # A real >15m outage still records a gap even after another interval shortening.
        async with self.db.session(write=True) as session:
            series = (await session.scalars(select(MetricSeries).where(MetricSeries.metric_name == "probe.rtt"))).one()
            series.sampled_at = (self.at - timedelta(seconds=1000)).isoformat()
        current = await settings.sampling(self.db)
        await settings.update_sampling(
            self.metrics, MonitoringSettings.model_validate({**current, "probe_interval_seconds": 15})
        )
        cfg = await self.dispatch("sync")
        self.revision = cfg["config_revision"]
        after_outage = await self.report([self.point("probe.rtt", "30", seconds=0, tags=tags)])
        self.assertEqual(after_outage["result"], "accepted")
        async with self.db.session() as session:
            gap_sum = await session.scalar(
                select(func.sum(MetricRollup.gap_count))
                .join(MetricSeries, MetricSeries.id == MetricRollup.series_id)
                .where(MetricSeries.metric_name == "probe.rtt", MetricRollup.resolution_ms == 60000)
            )
            self.assertIsNotNone(gap_sum)
            self.assertGreater(gap_sum or 0, 0)


class MonitoringDefaultsTests(TestCase):
    def test_realtime_sampling_and_storage_defaults(self):
        defaults = MonitoringSettings()
        self.assertEqual(
            defaults.model_dump(),
            {
                "revision": None,
                "groups": {"system": True, "network": True, "probe": True, "xray": True},
                "user_details": True,
                "speed_interval_seconds": 3,
                "report_interval_seconds": 5,
                "system_interval_seconds": 10,
                "probe_interval_seconds": 180,
                "refresh_interval_seconds": 5,
            },
        )
        self.assertEqual(
            MetricStorageSettings().model_dump(exclude={"revision"}),
            {
                "minute_retention_minutes": 600,
                "five_minute_retention_minutes": 3000,
                "hour_retention_hours": 600,
                "default_retention_days": 7,
            },
        )


class NumericAndSQLTests(TestCase):
    def test_sqlite_and_postgres_json_tag_queries_are_native(self):
        statement = queries.selection(["1"], ["probe.rtt"], {"operator": "ct"})
        sqlite_sql = str(statement.compile(dialect=sqlite.dialect(), compile_kwargs={"literal_binds": True}))
        postgres_sql = str(statement.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
        self.assertIn("JSON_EXTRACT", sqlite_sql)
        self.assertIn("->>", postgres_sql)
        self.assertNotIn("LIKE", sqlite_sql)
        self.assertNotIn("DISTINCT ON", postgres_sql)

    def test_integer_bucket_distribution_conserves_large_counts(self):
        value = 10**30 + 19
        parts = list(split_interval(59990, 120010, 60000, value, value + 1))
        self.assertEqual(sum(p[2] for p in parts), value)
        self.assertEqual(sum(p[3] for p in parts), value + 1)
        self.assertEqual(sum(p[1] for p in parts), 60020)
        stats = aggregate.empty()
        stats.update(count=2, sum=Decimal(60), sum_sq=Decimal(2000))
        self.assertEqual(aggregate.value(stats, "avg"), 30)
        self.assertEqual(aggregate.value(stats, "stddev"), 10)
