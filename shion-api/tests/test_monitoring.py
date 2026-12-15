"""Probe deduplication, atomic epochs and lossless counter aggregation."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from unittest import TestCase
from uuid import uuid4

from monitoring_support import MonitoringCase
from sqlalchemy import func, select

from app.common.errors import Invalid
from app.models import MetricIngestState, MetricRollup, MetricSeries
from app.schemas.metrics import MetricQuery
from app.services.observability import aggregate, queries
from app.services.observability import metrics as metric_service
from app.services.observability.common import (
    split_interval,
)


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


class CounterTests(TestCase):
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
