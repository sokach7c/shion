"""Business projections over the generic metric store."""

import calendar
import time
from bisect import bisect_right
from datetime import UTC, datetime
from decimal import Decimal
from itertools import batched
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound, TooLarge
from app.core.database import Database
from app.models import Client, Log
from app.models.base import utc_now
from app.models.metric_store import MetricIngestState, MetricRollup, MetricRollupJob, MetricSeries
from app.schemas.metrics import MetricQuery
from app.services.observability import aggregate
from app.services.observability.common import (
    aligned_end,
    ms,
    numeric,
    observation_seconds,
    resolve_window,
    stamp,
    storage_resolution,
)
from app.services.observability.registry import CATALOG, METRICS, PROBE_RATE_ENGINES, definition, interval_seconds
from app.services.observability.settings import STEPS, load_policy, settings_in, windows
from app.services.plans.ledger import monthly_totals


def status(client, state, settings, group, raw, sampled_at, now, multiplier=1):
    if (
        not client
        or not client.enabled
        or not settings["groups"]["xray" if group == "user_inbound" else group]
        or group == "user_inbound"
        and not settings["user_details"]
    ):
        return "disabled"
    if state and state.group_status.get("apply") in ("unsupported", "error"):
        return state.group_status["apply"]
    if not state or state.applied_revision != state.config_revision:
        return "pending"
    group_reading = state.group_status.get(group)
    if (
        group_reading
        and group_reading["status"] != "ok"
        and (not sampled_at or ms(group_reading["sampled_at"]) >= ms(sampled_at))
    ):
        return (
            group_reading["status"]
            if now - ms(group_reading["sampled_at"]) <= observation_seconds(settings, group, multiplier) * 3000
            else "stale"
        )
    if not sampled_at:
        return "pending"
    if now - ms(sampled_at) > observation_seconds(settings, group, multiplier) * 3000:
        return "stale"
    return raw


async def context(db: AsyncSession, ids):
    return (
        await settings_in(db),
        {c.id: c for c in await db.scalars(select(Client).where(Client.id.in_(ids)))},
        {
            s.client_id: s
            for s in await db.scalars(select(MetricIngestState).where(MetricIngestState.client_id.in_(ids)))
        },
    )


async def client_history(db: Database, cid, range_name="24h", group="all", object_id=None, start=None, end=None):
    async with db.session() as session:
        if await session.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        storage = (await load_policy(session))[0]
        settings = await settings_in(session)
    fields = {
        "system": [name for name, spec in METRICS.items() if spec.group == "system"],
        "network": ["network.rx.rate", "network.tx.rate", "network.rx.delta", "network.tx.delta"],
        "probe": ["probe.sent", "probe.received", "probe.rtt"],
        "inbound": ["xray.inbound.uplink.delta", "xray.inbound.downlink.delta"],
        # 用户 × 入站明细：一次取回客户端全部用户的序列（标签含 object_id、user_id），供数据分析多用户曲线。
        "users": ["xray.user_inbound.uplink.delta", "xray.user_inbound.downlink.delta"],
    }
    names = list(dict.fromkeys(fields["system"] + fields["network"])) if group == "all" else fields[group]
    min_step = 0
    if group == "probe" and settings["probe_interval_seconds"] > 60:
        min_step = 300000
    elif group in {"system", "all"} and settings["system_interval_seconds"] > 60:
        min_step = 300000
    start_ms, end_ms, step, _ = resolve_window(range_name, start, end, storage=storage, min_step=min_step)
    query = MetricQuery.model_validate(
        {
            "client_ids": [cid],
            "names": names,
            "tags": {"object_id": object_id} if object_id else {},
            "start": datetime.fromtimestamp(start_ms / 1000, UTC),
            "end": datetime.fromtimestamp(end_ms / 1000, UTC),
            "resolution_ms": step,
            "aggregations": ["sum", "avg", "min", "max", "count"],
        }
    )
    return await history(db, query)


async def clients_latest(db, ids):
    # The fixed live dashboard doesn't request deltas or user dimensions.
    names = [name for name in CATALOG if not name.startswith("xray.") and not name.endswith(".delta")]
    return await latest(db, MetricQuery(client_ids=ids, names=names))


def selection(ids, names, tags):
    statement = select(MetricSeries).where(MetricSeries.entity_id.in_(ids), MetricSeries.metric_name.in_(names))
    if tags:
        statement = statement.where(*(MetricSeries.tags[key].as_string() == value for key, value in tags.items()))
    return statement


async def latest(db: Database, query):
    now = int(time.time() * 1000)
    async with db.session() as session:
        settings, clients, states = await context(session, query.client_ids)
        rows = list(await session.scalars(selection(query.client_ids, query.names, query.tags).limit(20001)))
        if len(rows) > 20000:
            raise TooLarge("请缩小指标范围")
        result = []
        for row in rows:
            spec = definition(row.metric_name)
            current = status(
                clients.get(row.entity_id),
                states.get(row.entity_id),
                settings,
                spec.group,
                row.status,
                row.sampled_at,
                now,
            )
            if (
                current == "stale"
                and row.sampled_at
                and now - ms(row.sampled_at) <= interval_seconds(settings, row.metric_name) * 3000
            ):
                current = row.status
            result.append(
                dict(
                    series_id=row.id,
                    client_id=row.entity_id,
                    name=row.metric_name,
                    tags=row.tags,
                    status=current,
                    value=numeric(row.latest_value) if current == "ok" else None,
                    last_value=numeric(row.latest_value),
                    observed_at=row.sampled_at,
                    value_at=row.sampled_at if row.latest_value is not None else None,
                )
            )
        return result


def probe_rate_points(rounds):
    points = []
    for (_, at), pair in sorted(rounds.items()):
        sent, received = pair.get("probe.sent"), pair.get("probe.received")
        source = sent or received
        value = None
        if (
            sent
            and received
            and sent["status"] == received["status"] == "ok"
            and sent["value"] is not None
            and received["value"] is not None
        ):
            attempts, successes = Decimal(sent["value"]), Decimal(received["value"])
            if attempts > 0 and 0 <= successes <= attempts:
                value = numeric((attempts - successes) * 100 / attempts)
        points.append(
            dict(
                tags=source["tags"],
                value_at=at,
                value=value,
                status="ok" if value is not None else "unavailable",
                historical=all(p.get("historical") for p in pair.values()),
            )
        )
    return points


async def alert_points(db, cid, name, probe_revision, inbounds):
    now = int(time.time() * 1000)
    async with db.session() as session:
        settings, clients, states = await context(session, [cid])
        tags = (
            {"window": "1"}
            if name == "system.load"
            else {"target_revision": probe_revision}
            if name.startswith("probe.")
            else {}
        )
        engine = PROBE_RATE_ENGINES.get(name)
        if engine:
            tags["engine"] = engine
        query = selection([cid], ["probe.sent", "probe.received"] if engine else [name], tags)
        if name.startswith("xray."):
            query = query.where(MetricSeries.tags["object_id"].as_string().in_(inbounds))
        freshness = max(90, interval_seconds(settings, name) * 3) * 1000
        query = query.where(MetricSeries.sampled_at >= stamp(now - freshness))
        rows = await session.stream_scalars(query.execution_options(yield_per=512))
        result = []
        rounds = {}
        async for row in rows:
            current = status(
                clients.get(cid),
                states.get(cid),
                settings,
                definition(row.metric_name).group,
                row.status,
                row.sampled_at,
                now,
            )
            if current == "stale" and now - ms(row.sampled_at) <= interval_seconds(settings, name) * 3000:
                current = row.status
            samples = []
            if current == "ok":
                for at, value in (row.alert_samples or [])[:-1]:
                    samples.append(dict(tags=row.tags, value=value, status="ok", value_at=stamp(at), historical=True))
            samples.append(
                dict(tags=row.tags, value=numeric(row.latest_value), status=current, value_at=row.sampled_at)
            )
            if engine:
                for sample in samples:
                    rounds.setdefault((row.tags_hash, sample["value_at"]), {})[row.metric_name] = sample
            else:
                result.extend(samples)
        return probe_rate_points(rounds) if engine else result


def uncovered_ranges(ranges, covered, resolution):
    """Subtract clean buckets from each series, keeping contiguous gaps as a single range."""
    missing = []
    for sid, intervals in ranges.items():
        starts = iter(sorted(covered.get(sid, [])))
        bucket = next(starts, None)
        for start, end in intervals:
            cursor = start
            while bucket is not None and bucket < end:
                if cursor < bucket:
                    missing.append((sid, cursor, bucket))
                cursor = bucket + resolution
                bucket = next(starts, None)
            if cursor < end:
                missing.append((sid, cursor, end))
    return missing


def retained_ranges(ranges, cutoffs, dirty_parents, step, level):
    """Keep expired children only inside pending parent buckets, even across a long gap."""
    for sid, lower, upper in ranges:
        lower = max(lower, cutoffs[sid][step] // level * level)
        if lower >= upper:
            continue
        cutoff = cutoffs[sid][level] // level * level
        parents = dirty_parents.get(sid, ())
        if lower < cutoff and parents:
            index = bisect_right(parents, lower - step)
            while index < len(parents) and parents[index] < min(cutoff, upper):
                parent = parents[index]
                yield sid, max(lower, parent), min(upper, parent + step, cutoff)
                index += 1
        if max(lower, cutoff) < upper:
            yield sid, max(lower, cutoff), upper


async def bucket_batches(db: AsyncSession, series, start, end, step, now, policy):
    levels = STEPS[: STEPS.index(step) + 1]
    for batch in batched(series, 128):
        cutoffs = {
            item.id: {level: now - keep for level, keep in windows(policy, item.metric_name).items()} for item in batch
        }
        ranges = [
            (sid, max(start, cutoff[step] // step * step), end)
            for sid, cutoff in cutoffs.items()
            if cutoff[step] < min(now, end)
        ]
        dirty = set()
        if ranges and len(levels) > 1:
            jobs = await db.scalars(
                select(MetricRollupJob).where(
                    MetricRollupJob.series_id.in_([sid for sid, _, _ in ranges]),
                    MetricRollupJob.resolution_ms <= step,
                    MetricRollupJob.bucket_start_ms >= start,
                    MetricRollupJob.bucket_start_ms < end,
                )
            )
            for job in jobs:
                # A dirty child also invalidates every ancestor, even before its parent job is queued.
                for level in levels:
                    if level >= job.resolution_ms:
                        dirty.add((job.series_id, level, job.bucket_start_ms // level * level))

        dirty_parents = {}
        for sid, level, bucket in dirty:
            if level == step:
                dirty_parents.setdefault(sid, []).append(bucket)
        for parents in dirty_parents.values():
            parents.sort()

        selected = {item.id: [] for item in batch}
        for level in reversed(levels):
            if not ranges:
                break
            intervals = {}
            covered = {}
            for chunk in batched(retained_ranges(ranges, cutoffs, dirty_parents, step, level), 128):
                bounds = {}
                for sid, lower, upper in chunk:
                    intervals.setdefault(sid, []).append((lower, upper))
                    bounds.setdefault((lower, upper), []).append(sid)
                scopes = [
                    and_(
                        MetricRollup.series_id.in_(ids),
                        MetricRollup.bucket_start_ms >= lower,
                        MetricRollup.bucket_start_ms < upper,
                    )
                    for (lower, upper), ids in bounds.items()
                ]
                rows = await db.stream_scalars(
                    select(MetricRollup)
                    .where(MetricRollup.resolution_ms == level, or_(*scopes))
                    .execution_options(yield_per=1000)
                )
                async for row in rows:
                    sid, bucket = row.series_id, row.bucket_start_ms
                    if (sid, level, bucket) in dirty or row.last_sample_at and ms(row.last_sample_at) >= end:
                        continue
                    selected[sid].append(row)
                    if len(selected[sid]) > 50000:
                        raise TooLarge("历史查询数据量过大，请缩小范围")
                    covered.setdefault(sid, []).append(bucket)
            if level != STEPS[0]:
                ranges = uncovered_ranges(intervals, covered, level)
        for item in batch:
            yield item, selected[item.id]


def coverage_incomplete(buckets: dict[int, bool], start: int, end: int, step: int) -> bool:
    """Check closed buckets from the series' active, retained lifetime."""
    expected = (end - start) // step
    if expected <= 1:
        return not any(buckets.values())
    missing = consecutive = 0
    for bucket in range(start, start + expected * step, step):
        if buckets.get(bucket, False):
            consecutive = 0
            continue
        missing += 1
        consecutive += 1
        if consecutive >= 3:
            return True
    # Allow one boundary bucket and up to 5% scattered losses in longer windows.
    return missing > max(1, expected * 0.05)


async def history(db: Database, query) -> dict[str, Any]:
    if query.start is None or query.end is None or query.start >= query.end:
        raise Invalid("需要有效起止时间")
    start, end, now = ms(query.start), ms(query.end), int(time.time() * 1000)
    if end > now + 30000:
        raise Invalid("查询结束时间不能位于未来")
    step = query.resolution_ms or next((s for s in STEPS if (end - start) / s <= 600), STEPS[-1])
    storage_step = storage_resolution(step)
    start, end = start // step * step, aligned_end(end, now, storage_step)
    if end <= start:
        raise Invalid("所选范围未覆盖完整的历史桶，请扩大时间范围")
    if (end - start) / step > 10000:
        raise Invalid("粒度无效或查询点数过多")
    items = []
    has_samples = False
    large_gap = False
    async with db.session() as session:
        policy = await load_policy(session)
        settings = await settings_in(session)
        series = list(await session.scalars(selection(query.client_ids, query.names, query.tags).limit(4097)))
        if len(series) > 4096:
            raise TooLarge("请缩小序列范围")
        availability = []
        async for identity, pieces in bucket_batches(session, series, start, end, storage_step, now, policy):
            keep = windows(policy, identity.metric_name)[storage_step]
            availability.append(
                {
                    "series_id": identity.id,
                    "name": identity.metric_name,
                    "tags": identity.tags,
                    "last_sample_at": identity.sampled_at,
                    "available_since": stamp(now - keep) if keep else None,
                    "reason": "retention_disabled" if not keep else "outside_retention" if start < now - keep else None,
                }
            )
            groups = {}
            for row in pieces:
                groups.setdefault(row.bucket_start_ms // step * step, []).append(row)
            coverage = {}
            for bucket, rows in groups.items():
                stats = aggregate.combine(rows)
                provisional = bucket + step > now
                count = stats["count"]
                noise = stats["gap_count"] + stats["error_count"] + stats["reset_count"]
                short_delta = (
                    identity.metric_name.endswith(".delta") and not provisional and stats["coverage_ms"] < step * 0.95
                )
                # Keep event markers on the point, but tolerate isolated events in well-sampled buckets.
                incomplete = not count or bool(noise) or short_delta
                has_samples |= bool(count)
                coverage[bucket] = bool(count) and not short_delta and noise <= count * 0.05
                quality = (
                    "error"
                    if stats["error_count"]
                    else "partial"
                    if incomplete
                    else "collecting"
                    if provisional
                    else "complete"
                )
                values = {key: numeric(aggregate.value(stats, key)) for key in query.aggregations if key != "count"}
                items.append(
                    dict(
                        series_id=identity.id,
                        client_id=identity.entity_id,
                        name=identity.metric_name,
                        tags=identity.tags,
                        time=stamp(bucket),
                        resolution_ms=step,
                        provisional=provisional,
                        incomplete=incomplete,
                        quality=quality,
                        gap_count=str(stats["gap_count"]),
                        error_count=str(stats["error_count"]),
                        reset_count=str(stats["reset_count"]),
                        count=str(stats["count"]),
                        coverage_ms=min(step, stats["coverage_ms"]),
                        estimated=stats["estimated"],
                        **values,
                    )
                )
                if len(items) > 20000:
                    raise TooLarge("查询结果超过 20000 个点")
            # Backfilled samples can precede the row's insertion time. A previously
            # active series can also have no samples at all in the requested span.
            last = ms(identity.sampled_at) if identity.sampled_at else None
            created = ms(identity.created_at) // step * step
            retained = max(start, (now - keep) // step * step)
            observed = min(coverage, default=last // step * step if last is not None else created)
            first = max(retained, min(created, observed))
            grace = max(90, interval_seconds(settings, identity.metric_name) * 3) * 1000
            active = bool(coverage) or (last is not None and last >= retained - grace and identity.status != "disabled")
            if keep and active and first < min(now, end):
                large_gap |= coverage_incomplete(coverage, first, min(now, end), step)
    items.sort(key=lambda item: (item["time"], item["client_id"], item["name"]))
    return dict(
        items=items,
        start=stamp(start // step * step),
        end=stamp(end),
        resolution_ms=step,
        provisional=any(i["provisional"] for i in items),
        incomplete=not has_samples or large_gap,
        coveragestart=min((i["time"] for i in items), default=stamp(start)),
        coverageend=stamp(end),
        availability=availability,
    )


async def display_reset(db: Database, cid, kind, identity=None, log_id=None):
    prefix = "network." if kind == "interface" else f"xray.{kind}."
    names = [name for name in METRICS if name.startswith(prefix) and name.endswith(".total")]
    async with db.session(write=True, lock_key=f"client:{cid}", shared_lock_key="monitoring") as session:
        settings, clients, states = await context(session, [cid])
        if cid not in clients:
            raise NotFound("客户端不存在")
        rows = list(await session.scalars(selection([cid], names, {"object_id": identity} if identity else {})))
        now = int(time.time() * 1000)
        if not rows or any(
            status(
                clients[cid], states.get(cid), settings, definition(r.metric_name).group, r.status, r.sampled_at, now
            )
            != "ok"
            for r in rows
        ):
            raise Conflict("没有有效的当前计数基线")
        at = utc_now()
        for row in rows:
            row.display_base, row.display_reset_at = row.display_value, at
        if log_id and (log := await session.get(Log, log_id)):
            log.status, log.http_status = "succeeded", 200
    return {"reset_at": at, "series": len(rows)}


async def traffic_batch(db: Database, ids):
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    result = {}
    async with db.session() as session:
        settings, clients, states = await context(session, ids)
        client_traffic = await monthly_totals(session, clients) if clients else {}
        counters = list(await session.scalars(selection(ids, ["network.rx.total", "network.tx.total"], {})))
        policy = await load_policy(session)
        deltas = list(await session.scalars(selection(ids, ["network.rx.delta", "network.tx.delta"], {})))
        for cid, client in clients.items():
            start = now.replace(
                day=min(client.traffic_reset_day, calendar.monthrange(now.year, now.month)[1]),
                hour=0,
                minute=0,
                second=0,
                microsecond=0,
            )
            if start > now:
                year, month = (now.year - 1, 12) if now.month == 1 else (now.year, now.month - 1)
                start = start.replace(
                    year=year, month=month, day=min(client.traffic_reset_day, calendar.monthrange(year, month)[1])
                )
            totals: dict[str, Decimal | None] = {"rx": None, "tx": None}
            display, complete = [], True
            async for series, rows in bucket_batches(
                session, [r for r in deltas if r.entity_id == cid], ms(start), ms(now), 3600000, ms(now), policy
            ):
                # Month boundaries are Shanghai midnight, aligned to UTC hourly buckets.
                stats = aggregate.combine(rows)
                direction = series.metric_name.split(".")[1]
                if stats["count"]:
                    totals[direction] = (totals[direction] or Decimal(0)) + stats["sum"]
                complete &= stats["coverage_ms"] >= ms(now) - ms(start) - observation_seconds(
                    settings, "network"
                ) * 1000 and not (stats["gap_count"] or stats["error_count"] or stats["reset_count"])
            for row in (r for r in counters if r.entity_id == cid):
                current = status(client, states.get(cid), settings, "network", row.status, row.sampled_at, ms(now))
                complete &= current == "ok"
                display.append(
                    dict(
                        series_id=row.id,
                        tags={**row.tags, "direction": "uplink" if ".tx." in row.metric_name else "downlink"},
                        status=current,
                        value=numeric(row.display_value - row.display_base) if current == "ok" else None,
                        reset_at=row.display_reset_at,
                    )
                )
            used_bytes, usage_incomplete = client_traffic.get(cid, (None, True))
            result[cid] = dict(
                cycle_used_bytes=used_bytes,
                cycle_incomplete=usage_incomplete,
                start=start.isoformat(),
                end=now.isoformat(),
                observed={k: numeric(v) for k, v in totals.items()},
                incomplete=not display or not complete or any(v is None for v in totals.values()),
                resolution_ms=3600000,
                display=display,
            )
    return result


async def traffic_snapshots(db: AsyncSession, ids, kind, *, users=None, inbounds=None):
    """Compose current business object views from independent generic series."""
    prefix = "network" if kind == "interface" else f"xray.{kind}"
    query = select(MetricSeries).where(MetricSeries.entity_id.in_(ids), MetricSeries.metric_name.like(prefix + ".%"))
    if users:
        query = query.where(MetricSeries.tags["user_id"].as_string().in_(users))
    if inbounds:
        query = query.where(MetricSeries.tags["object_id"].as_string().in_(inbounds))
    rows = await db.scalars(query)
    result = {}
    for row in rows:
        key = (row.entity_id, row.tags.get("interface_id") or row.tags.get("object_id"), row.tags.get("user_id"))
        item = result.setdefault(
            key,
            SimpleNamespace(
                client_id=row.entity_id,
                object_key=key[1],
                user_id=key[2],
                status="ok",
                created_at=row.created_at,
                sampled_at=None,
                uplink_rate=None,
                downlink_rate=None,
                uplink_total=None,
                downlink_total=None,
                display_uplink=Decimal(0),
                display_downlink=Decimal(0),
                display_base_uplink=Decimal(0),
                display_base_downlink=Decimal(0),
                display_reset_at=None,
                connections=None,
            ),
        )
        if row.metric_name.endswith(".delta"):
            continue
        if row.metric_name.endswith(".connections"):
            item.connections = int(row.latest_value) if row.latest_value is not None else None
            continue
        if row.status != "ok":
            item.status = row.status
        if row.sampled_at and (not item.sampled_at or row.sampled_at < item.sampled_at):
            item.sampled_at = row.sampled_at
        direction, suffix = row.metric_name.split(".")[-2:]
        direction = "downlink" if direction == "rx" else "uplink" if direction == "tx" else direction
        setattr(item, direction + "_" + suffix, row.latest_value)
        if suffix == "total":
            setattr(item, "display_" + direction, row.display_value)
            setattr(item, "display_base_" + direction, row.display_base)
            item.display_reset_at = row.display_reset_at
    for item in result.values():
        if item.status == "ok" and (item.uplink_total is None or item.downlink_total is None):
            item.status = "unavailable"
    return result
