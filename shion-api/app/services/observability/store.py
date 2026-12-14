"""Atomic v5 admission, series baselines and durable minute buckets."""

import hashlib
import json
from decimal import Decimal, localcontext

from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import InboundIdentity, User
from app.models.metric_store import MetricLabels, MetricRollup, MetricRollupJob, MetricSeries
from app.schemas.alerts import METRICS as ALERT_METRICS
from app.services.observability import aggregate
from app.services.observability.common import ms, split_interval, stamp
from app.services.observability.registry import definition, interval_seconds
from app.services.observability.settings import STEPS, days, load_policy


def identity(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()


async def dirty_parent(db: AsyncSession, series_id, step, bucket, cache=None):
    index = STEPS.index(step)
    if index == len(STEPS) - 1:
        return
    parent = STEPS[index + 1]
    start = bucket // parent * parent
    key = (series_id, parent, start)
    if cache is not None:
        if key in cache["jobs"]:
            return
        cache["jobs"].add(key)
    elif await db.scalar(
        select(MetricRollupJob.series_id).where(
            MetricRollupJob.series_id == series_id,
            MetricRollupJob.resolution_ms == parent,
            MetricRollupJob.bucket_start_ms == start,
        )
    ):
        return
    db.add(MetricRollupJob(series_id=series_id, resolution_ms=parent, bucket_start_ms=start))


async def series_in(db: AsyncSession, cid, name, tags, cache):
    digest = identity(tags)
    row = cache["series"].get((name, digest))
    if row is None:
        row = MetricSeries(
            entity_id=cid,
            metric_name=name,
            tags_hash=digest,
            tags=tags,
            display_value=Decimal(0),
            display_base=Decimal(0),
            status="pending",
        )
        db.add(row)
        await db.flush()
        cache["series"][(name, digest)] = row
    return row


async def label_in(db: AsyncSession, labels, cache):
    digest = identity(labels)
    row = cache["labels"].get(digest)
    if row is None:
        row = MetricLabels(labels_hash=digest, labels=labels)
        db.add(row)
        await db.flush()
        cache["labels"][digest] = row
    return row.id


async def add_sample(
    db: AsyncSession,
    series,
    label_id,
    at,
    value,
    *,
    span=0,
    gap=False,
    error=False,
    reset=False,
    estimated=False,
    cache,
):
    bucket = at // 60000 * 60000
    key = (series.id, label_id, bucket)
    row = cache["buckets"].get(key)
    if row is None:
        row = MetricRollup(
            series_id=series.id, label_id=label_id, resolution_ms=60000, bucket_start_ms=bucket, **aggregate.empty()
        )
        db.add(row)
        cache["buckets"][key] = row
    if value is not None:
        row.count += 1
        row.sum += value
        row.sum_sq += value * value
        row.min_value = min(row.min_value, value) if row.min_value is not None else value
        row.max_value = max(row.max_value, value) if row.max_value is not None else value
        timestamp = stamp(at)
        if row.first_sample_at is None or timestamp < row.first_sample_at:
            row.first_sample_at, row.first_value = timestamp, value
        if row.last_sample_at is None or timestamp > row.last_sample_at:
            row.last_sample_at, row.last_value = timestamp, value
        row.digest = aggregate.digest_merge([row.digest], [value])
    row.coverage_ms = min(60000, row.coverage_ms + span)
    row.gap_count += int(gap)
    row.error_count += int(error)
    row.reset_count += int(reset)
    row.estimated |= estimated
    await dirty_parent(db, series.id, 60000, bucket, cache)


async def validate_points(db: AsyncSession, cid, report, settings, probes, now):
    # A revoked process counter can outlive its deleted business identity.
    # Validate the wire shape first, then discard only deleted-user observations.
    requested_users = {p.tags["user_id"] for p in report.points if "user_id" in p.tags}
    live_users = (
        set(await db.scalars(select(User.id).where(User.id.in_(requested_users)))) if requested_users else set()
    )
    report.points = [p for p in report.points if "user_id" not in p.tags or p.tags["user_id"] in live_users]
    inbound_ids = {p.tags["object_id"] for p in report.points if "object_id" in p.tags}
    known = (
        set(
            await db.scalars(
                select(InboundIdentity.id).where(InboundIdentity.client_id == cid, InboundIdentity.id.in_(inbound_ids))
            )
        )
        if inbound_ids
        else set()
    )
    if inbound_ids - known:
        raise ValueError("object_identity")
    rounds = {}
    for point in report.points:
        spec = definition(point.name)
        if point.labels and not (
            (spec.group == "network" and set(point.labels) == {"interface_name"})
            or (point.name.startswith("disk.") and set(point.labels) == {"filesystem_name"})
        ):
            raise ValueError("invalid_metric_labels")
        if point.name in {"probe.sent", "probe.received"} and point.status == "ok":
            rounds.setdefault((identity(point.tags), point.sampled_at), set()).add(point.name)
        if (
            spec.unit == "bytes/s"
            and point.window_ms is not None
            and point.window_ms > settings["speed_interval_seconds"] * 3000
        ):
            raise ValueError("invalid_rate_window")
        group = "xray" if spec.group == "user_inbound" else spec.group
        if not settings["groups"][group] or spec.group == "user_inbound" and not settings["user_details"]:
            raise ValueError("group_disabled")
        if spec.group == "probe" and (point.tags["province"], point.tags["engine"], point.tags["target_revision"]) != (
            probes["province"],
            probes["engine"],
            probes["revision"],
        ):
            raise ValueError("target_revision")
        if not now - 600000 <= ms(point.sampled_at) <= now + 30000:
            raise ValueError("sample_time")
    if any(len(pair) != 2 for pair in rounds.values()):
        raise ValueError("probe_round_mismatch")
    for reading in report.group_status.values():
        if not now - 600000 <= ms(reading.sampled_at) <= now + 30000:
            raise ValueError("sample_time")


async def write_report(db: AsyncSession, state, report, settings, probes, now):
    await validate_points(db, state.client_id, report, settings, probes, now)
    label_hashes = {identity(point.labels) for point in report.points if point.labels}
    if label_hashes:
        recent = {digest: seen for digest, seen in (state.label_window or {}).items() if seen > now - 3600000}
        recent.update(dict.fromkeys(label_hashes, now))
        if len(recent) > 256:
            raise ValueError("label_budget_exceeded")
        state.label_window = recent
    policy = await load_policy(db)
    # 预算只计本次实际新增的原始序列及其派生 delta 序列（已存在的组合不重复计数）。
    created = set()
    for point in report.points:
        tags = identity(point.tags)
        created.add((point.name, tags))
        if delta_name := definition(point.name).delta_name:
            created.add((delta_name, tags))
    existing = []
    requested = sorted(created)
    # Keep tuple predicates below SQLite's bind-variable limits for large reports.
    for offset in range(0, len(requested), 400):
        existing.extend(
            await db.scalars(
                select(MetricSeries).where(
                    MetricSeries.entity_id == state.client_id,
                    tuple_(MetricSeries.metric_name, MetricSeries.tags_hash).in_(requested[offset : offset + 400]),
                )
            )
        )
    created -= {(r.metric_name, r.tags_hash) for r in existing}
    count = (
        await db.scalar(select(func.count()).select_from(MetricSeries).where(MetricSeries.entity_id == state.client_id))
        if created
        else 0
    )
    if (count or 0) + len(created) > 65536:
        raise ValueError("series_budget_exceeded")
    labels = (
        list(
            await db.scalars(
                select(MetricLabels).where(MetricLabels.labels_hash.in_({identity(p.labels) for p in report.points}))
            )
        )
        if report.points
        else []
    )
    buckets, jobs = [], []
    series_ids = [row.id for row in existing]
    for offset in range(0, len(series_ids), 400):
        selected = series_ids[offset : offset + 400]
        buckets.extend(
            await db.scalars(
                select(MetricRollup).where(
                    MetricRollup.series_id.in_(selected),
                    MetricRollup.resolution_ms == 60000,
                    MetricRollup.bucket_start_ms >= now - 900000,
                )
            )
        )
        jobs.extend(await db.scalars(select(MetricRollupJob).where(MetricRollupJob.series_id.in_(selected))))
    # Transaction-local identity maps avoid one SQL query per point; nothing survives a report.
    cache = {
        "series": {(r.metric_name, r.tags_hash): r for r in existing},
        "labels": {r.labels_hash: r for r in labels},
        "buckets": {(r.series_id, r.label_id, r.bucket_start_ms): r for r in buckets},
        "jobs": {(r.series_id, r.resolution_ms, r.bucket_start_ms) for r in jobs},
    }
    with localcontext() as ctx:
        ctx.prec = 100
        for point in sorted(report.points, key=lambda item: item.sampled_at):
            spec = definition(point.name)
            row = await series_in(db, state.client_id, point.name, point.tags, cache)
            at = ms(point.sampled_at)
            if row.sampled_at and at <= ms(row.sampled_at):
                continue
            label_id = await label_in(db, point.labels, cache)
            value = Decimal(point.value) if point.value is not None else None
            if point.name in ALERT_METRICS:
                samples = [entry for entry in row.alert_samples or [] if entry[0] >= at - 90000]
                samples.append([at, point.value])
                row.alert_samples = samples[-128:]
            start = ms(row.sampled_at) if row.sampled_at else at
            period = interval_seconds(settings, point.name) * 1000
            gap_limit = period * 3
            if spec.kind == "gauge" and row.status == "pending":
                # First sample after a sampling-interval change or new epoch: avoid false gap when shortening interval.
                gap_limit = max(gap_limit, 900000)
            gap = bool(row.sampled_at and at - start > gap_limit)
            reset = spec.kind == "counter" and (
                row.counter_epoch != point.counter_epoch
                or value is not None
                and row.counter_value is not None
                and value < row.counter_value
            )
            if spec.kind == "counter" and spec.delta_name:
                elapsed = point.monotonic_ms - row.monotonic_ms if row.monotonic_ms is not None else 0
                valid = (
                    value is not None
                    and row.counter_value is not None
                    and row.status == "ok"
                    and point.status == "ok"
                    and not reset
                    and not gap
                    and 0 < elapsed <= period * 3
                    and 0 < at - start
                    and abs(at - start - elapsed) <= max(1000, elapsed // 10)
                    and value >= row.counter_value
                )
                amount = (
                    value - row.counter_value if valid and value is not None and row.counter_value is not None else None
                )
                delta = await series_in(db, state.client_id, spec.delta_name, point.tags, cache)
                delta.latest_value, delta.sampled_at, delta.label_id = amount, stamp(at), label_id
                delta.status = "ok" if valid else "unavailable"
                if amount is not None:
                    row.display_value += amount
                if days(policy, spec.delta_name):
                    pieces = (
                        list(split_interval(start, at, 60000, int(amount), 0))
                        if amount is not None
                        else [(at // 60000 * 60000, 0, None, 0)]
                    )
                    for bucket, span, part, _ in pieces:
                        await add_sample(
                            db,
                            delta,
                            label_id,
                            min(at, bucket + 60000) - 1 if span else at,
                            Decimal(part) if part is not None else None,
                            span=span,
                            gap=not valid,
                            reset=reset,
                            error=point.status == "error",
                            estimated=len(pieces) > 1,
                            cache=cache,
                        )
                row.counter_value, row.counter_epoch, row.monotonic_ms = value, point.counter_epoch, point.monotonic_ms
            if days(policy, point.name):
                await add_sample(
                    db, row, label_id, at, value, gap=gap, error=point.status != "ok", reset=reset, cache=cache
                )
            row.latest_value, row.sampled_at, row.label_id, row.status = value, stamp(at), label_id, point.status
        groups = dict(state.group_status)
        for key, reading in report.group_status.items():
            previous = groups.get(key)
            if not previous or ms(reading.sampled_at) > ms(previous["sampled_at"]):
                groups[key] = reading.model_dump(mode="json")
        state.group_status = groups
