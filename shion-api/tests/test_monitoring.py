"""Probe deduplication, atomic epochs and lossless counter aggregation."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from monitoring_support import MonitoringCase
from psycopg.errors import LockNotAvailable, SerializationFailure
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from app.common.errors import Invalid
from app.models import MetricIngestState, MetricRollup, MetricRollupJob, MetricSeries, Setting
from app.schemas.metrics import MetricQuery
from app.services.observability import maintenance, queries
from app.services.observability import metrics as metric_service
from app.services.observability.common import DAY, HOUR, ms, resolve_window, split_interval, stamp
from app.services.observability.store import identity


class IngestTests(MonitoringCase):
    async def test_history_coverage_starts_at_first_sample_and_detects_sustained_loss(self):
        self.at = self.at.replace(second=0, microsecond=0) - timedelta(minutes=8)
        query = MetricQuery(
            client_ids=["1"],
            names=["cpu.usage"],
            start=self.at - timedelta(hours=12),
            end=self.at + timedelta(minutes=8),
            resolution_ms=60000,
        )
        self.assertTrue((await queries.history(self.db, query))["incomplete"])
        await self.report([self.point(seconds=s) for s in range(0, 300, 3) if s // 60 != 2])
        self.assertTrue((await queries.history(self.db, query))["incomplete"])
        await self.report([self.point(seconds=s) for s in range(300, 480, 3)])
        self.assertFalse((await queries.history(self.db, query))["incomplete"])

        # A second client active at the start of this shorter window has lost every bucket.
        query.start = self.at
        query.client_ids = ["1", "2"]
        async with self.db.session(write=True) as session:
            session.add(
                MetricSeries(
                    entity_id="2",
                    metric_name="cpu.usage",
                    tags={},
                    tags_hash="c" * 64,
                    created_at=(self.at - timedelta(hours=1)).isoformat(),
                    sampled_at=(self.at - timedelta(seconds=3)).isoformat(),
                    status="ok",
                )
            )
        self.assertTrue((await queries.history(self.db, query))["incomplete"])

    async def test_counter_history_uses_deltas_and_capacity_gauges_survive_materialization(self):
        end = self.at
        self.at = end.replace(second=0, microsecond=0) - timedelta(minutes=4)
        if self.at.minute == 59:
            self.at -= timedelta(minutes=1)
        gauges = [self.point(name, value="90") for name in ("memory.total", "swap.total")]
        gauges.append(self.point("disk.total", value="90", tags={"filesystem_id": "/"}))
        await self.report([self.counter(), *gauges])
        await self.report([self.counter(value="125", seconds=3), self.point("memory.total", value="110", seconds=65)])
        query = MetricQuery(
            client_ids=["1"],
            names=["network.rx.total", "network.rx.delta", "memory.total", "swap.total", "disk.total"],
            start=self.at,
            end=end,
            resolution_ms=3600000,
        )
        before = await queries.history(self.db, query)
        await maintenance.maintain(self.db)
        after = await queries.history(self.db, query)
        points = {p["name"]: p for p in after["items"]}
        self.assertEqual({p["name"]: p for p in before["items"]}, points)
        self.assertEqual(set(points), set(query.names) - {"network.rx.total"})
        memory = points["memory.total"]
        self.assertEqual(
            [memory[key] for key in ("sum", "avg", "min", "max", "count")], ["200", "100", "90", "110", "2"]
        )
        delta = points["network.rx.delta"]
        self.assertEqual((delta["sum"], delta["coverage_ms"], delta["gap_count"]), ("25", 3000, "1"))
        async with self.db.session() as session:
            names = await session.scalars(
                select(MetricSeries.metric_name)
                .join(MetricRollup, MetricSeries.id == MetricRollup.series_id)
                .distinct()
            )
            self.assertEqual(set(names), set(points))

    async def test_long_window_fills_missing_and_dirty_parents_without_double_counting(self):
        start = ms(self.at) // DAY * DAY - 24 * DAY
        async with self.db.session(write=True) as session:
            session.add(
                Setting(key="monitoring.storage", value={"default_retention_days": 365, "hour_retention_hours": 60})
            )
            session.add(MetricSeries(id="1", entity_id="1", metric_name="cpu.usage", tags={}, tags_hash=identity({})))
            # A clean day hides its children. A pending five-minute job invalidates its hour and day.
            for offset, resolution, value in [
                (0, DAY, 10),
                (0, HOUR, 10),
                (0, 60000, 10),
                (DAY, DAY, 99),
                (DAY, HOUR, 99),
                (DAY, 300000, 99),
                (DAY, 60000, 20),
                (DAY + HOUR, HOUR, 30),
                (DAY + HOUR, 60000, 30),
                # Expired children in the same gap but outside the dirty day must be skipped.
                (2 * DAY, HOUR, 91),
                (2 * DAY + HOUR, 300000, 92),
                (2 * DAY + 2 * HOUR, 60000, 93),
                (23 * DAY, 300000, 40),
            ]:
                at = stamp(start + offset)
                session.add(
                    MetricRollup(
                        series_id="1",
                        resolution_ms=resolution,
                        bucket_start_ms=start + offset,
                        count=1,
                        sum=Decimal(value),
                        min_value=Decimal(value),
                        max_value=Decimal(value),
                        first_sample_at=at,
                        last_sample_at=at,
                    )
                )
            session.add(MetricRollupJob(series_id="1", resolution_ms=300000, bucket_start_ms=start + DAY))
        history = await queries.client_history(self.db, "1", "30d", "system")
        self.assertEqual(history["resolution_ms"], DAY)
        self.assertEqual([(p["sum"], p["count"]) for p in history["items"]], [("10", "1"), ("50", "2"), ("40", "1")])
        custom = await queries.client_history(
            self.db, "1", group="system", start=self.at - timedelta(days=365), end=self.at
        )
        self.assertEqual(custom["items"], history["items"])
        with self.assertRaises(Invalid):
            resolve_window("custom", self.at - timedelta(days=366), self.at)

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

    async def test_lock_timeout_rolls_back_epoch_and_allows_retry(self):
        await self.report([self.counter()])
        original_epoch = self.epoch
        self.epoch = str(uuid4())
        point = self.counter(value="200", seconds=3)
        error = OperationalError(None, None, LockNotAvailable())
        with patch.object(metric_service, "write_report", side_effect=error):
            reply = await self.report([point])
        self.assertEqual(reply, {"version": 5, "request_id": "request", "result": "backpressure"})
        self.assertTrue(self.metrics.drained.is_set())
        async with self.db.session() as session:
            state = await session.get(MetricIngestState, "1")
            counter = await session.scalar(select(MetricSeries).where(MetricSeries.metric_name == "network.rx.total"))
            assert state and counter
            self.assertEqual(state.report_epoch, original_epoch)
            self.assertEqual((counter.status, counter.counter_epoch, counter.counter_value), ("ok", "boot", 100))
        with patch.object(
            metric_service, "write_report", side_effect=OperationalError(None, None, SerializationFailure())
        ):
            with self.assertRaises(OperationalError):
                await self.report([point])
        self.assertEqual((await self.report([point]))["result"], "accepted")

    async def test_cleanup_retires_only_abandoned_series_after_history_and_jobs_drain(self):
        old = (self.at - timedelta(days=40)).isoformat()
        recent = self.at.isoformat()
        probe_tags = self.configuration["targets"][0]["tags"]
        user_tags = {"object_id": "102", "user_id": "201"}

        def series(sid, name, tags, *, sampled_at: str | None = old, created_at=old):
            return MetricSeries(
                id=str(sid),
                entity_id="1",
                metric_name=name,
                tags=tags,
                tags_hash=identity(tags),
                sampled_at=sampled_at,
                created_at=created_at,
            )

        async with self.db.session(write=True) as session:
            session.add(Setting(key="monitoring.metrics", value={"overrides": {"cpu.usage": {"retention_days": 0}}}))
            # Delete a full page including its last id; the next batch must resume past that boundary.
            for sid in range(1, 33):
                session.add(series(sid, "probe.rtt", {**probe_tags, "target_revision": str(sid)}, sampled_at=None))
            session.add_all(
                [
                    series(33, "xray.user_inbound.uplink.total", {**user_tags, "user_id": "999"}),
                    series(34, "probe.rtt", {**probe_tags, "target_revision": "34"}),
                    series(35, "xray.user_inbound.downlink.delta", {**user_tags, "user_id": "999"}),
                    series(36, "probe.rtt", probe_tags),
                    series(37, "xray.user_inbound.uplink.total", user_tags),
                    series(38, "network.rx.total", {"interface_id": "eth0"}),
                    series(39, "xray.inbound.uplink.total", {"object_id": "102"}),
                    series(40, "cpu.usage", {}, sampled_at=recent),
                    series(41, "probe.rtt", {**probe_tags, "target_revision": "41"}, sampled_at=recent),
                    series(
                        42, "probe.rtt", {**probe_tags, "target_revision": "42"}, sampled_at=None, created_at=recent
                    ),
                    MetricRollup(
                        series_id="34", resolution_ms=60000, bucket_start_ms=ms(self.at) // 60000 * 60000, error_count=1
                    ),
                    MetricRollupJob(series_id="35", resolution_ms=300000, bucket_start_ms=0),
                ]
            )
        self.assertTrue(await maintenance.cleanup_batch(self.db))
        self.assertFalse(await maintenance.cleanup_batch(self.db))
        async with self.db.session() as session:
            remaining = await session.scalars(select(MetricSeries.id).order_by(MetricSeries.id))
            self.assertEqual(list(remaining), [str(sid) for sid in range(34, 43)])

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


class CounterTests(TestCase):
    def test_integer_bucket_distribution_conserves_large_counts(self):
        value = 10**30 + 19
        parts = list(split_interval(59990, 120010, 60000, value, value + 1))
        self.assertEqual(sum(p[2] for p in parts), value)
        self.assertEqual(sum(p[3] for p in parts), value + 1)
        self.assertEqual(sum(p[1] for p in parts), 60020)
