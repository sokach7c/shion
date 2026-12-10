"""Business projections over the generic metric store."""

import calendar
import time
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound, TooLarge
from app.core.database import Database
from app.models import Client, Log
from app.models.base import utc_now
from app.models.metric_store import MetricIngestState, MetricRollup, MetricRollupJob, MetricSeries
from app.schemas.metrics import MetricQuery
from app.services.observability import aggregate
from app.services.observability.common import (
    ms,
    numeric,
    observation_seconds,
    resolve_window,
    stamp,
    storage_resolution,
)
from app.services.observability.registry import CATALOG, METRICS, definition, interval_seconds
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
        storage = (await load_policy(session))[0] if start is not None or end is not None else None
    fields = {
        "system": [name for name, spec in METRICS.items() if spec.group == "system"],
        "network": ["network.rx.rate", "network.tx.rate", "network.rx.delta", "network.tx.delta"],
        "probe": ["probe.sent", "probe.received", "probe.rtt"],
        "inbound": ["xray.inbound.uplink.delta", "xray.inbound.downlink.delta"],
        # 用户 × 入站明细：一次取回客户端全部用户的序列（标签含 object_id、user_id），供数据分析多用户曲线。
        "users": ["xray.user_inbound.uplink.delta", "xray.user_inbound.downlink.delta"],
    }
    names = list(dict.fromkeys(fields["system"] + fields["network"])) if group == "all" else fields[group]
    start_ms, end_ms, step, _ = resolve_window(range_name, start, end, storage=storage)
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


async def read_buckets(db: AsyncSession, series, start, end, step, now, policy):
    """Use clean coarse buckets, descending into children only for pending parents."""
    pending = {
        (job.resolution_ms, job.bucket_start_ms)
        for job in await db.scalars(select(MetricRollupJob).where(MetricRollupJob.series_id == series.id))
    }
    allowed = windows(policy, series.metric_name)
    if not allowed[step]:
        return []
    lower = max(start, now - allowed[step])
    rows = list(
        await db.scalars(
            select(MetricRollup)
            .where(
                MetricRollup.series_id == series.id,
                MetricRollup.resolution_ms <= step,
                MetricRollup.bucket_start_ms < end,
                MetricRollup.bucket_start_ms + MetricRollup.resolution_ms > lower,
            )
            .order_by(MetricRollup.resolution_ms.desc(), MetricRollup.bucket_start_ms)
            .limit(50001)
        )
    )
    if len(rows) > 50000:
        raise TooLarge("历史查询数据量过大，请缩小范围")
    selected = []
    covered = set()
    # All label variants of the same time bucket are selected together.
    grouped = {}
    for row in rows:
        grouped.setdefault((row.resolution_ms, row.bucket_start_ms), []).append(row)
    for (resolution, bucket), values in grouped.items():
        if any(
            dirty_step <= resolution and bucket <= dirty_start < bucket + resolution
            for dirty_step, dirty_start in pending
        ):
            continue
        if any((parent, bucket // parent * parent) in covered for parent in STEPS if parent > resolution):
            continue
        selected.extend(values)
        covered.add((resolution, bucket))
    return selected


async def history(db: Database, query) -> dict[str, Any]:
    if query.start is None or query.end is None or query.start >= query.end:
        raise Invalid("需要有效起止时间")
    start, end, now = ms(query.start), ms(query.end), int(time.time() * 1000)
    if end > now + 30000:
        raise Invalid("查询结束时间不能位于未来")
    step = query.resolution_ms or next((s for s in STEPS if (end - start) / s <= 600), STEPS[-1])
    storage_step = storage_resolution(step)
    if (end - start) / step > 10000:
        raise Invalid("粒度无效或查询点数过多")
    items = []
    async with db.session() as session:
        policy = await load_policy(session)
        series = list(await session.scalars(selection(query.client_ids, query.names, query.tags).limit(4097)))
        if len(series) > 4096:
            raise TooLarge("请缩小序列范围")
        availability = []
        for identity in series:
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
            rates = {}
            if "rate" in query.aggregations:
                spec = definition(identity.metric_name)
                delta = await session.scalar(selection([identity.entity_id], [spec.delta_name], identity.tags))
                if delta:
                    for piece in await read_buckets(
                        session, delta, start // step * step, end, storage_step, now, policy
                    ):
                        rates.setdefault(piece.bucket_start_ms // step * step, []).append(piece)
            groups = {}
            for row in await read_buckets(session, identity, start // step * step, end, storage_step, now, policy):
                groups.setdefault(row.bucket_start_ms // step * step, []).append(row)
            for bucket, rows in groups.items():
                stats = aggregate.combine(rows)
                provisional = bucket + step > now
                incomplete = not stats["count"] or bool(
                    stats["gap_count"] or stats["error_count"] or stats["reset_count"]
                )
                if identity.metric_name.endswith(".delta"):
                    incomplete |= not provisional and stats["coverage_ms"] < step
                quality = (
                    "error"
                    if stats["error_count"]
                    else "partial"
                    if incomplete
                    else "collecting"
                    if provisional
                    else "complete"
                )
                values = {
                    key: numeric(aggregate.value(stats, key))
                    for key in query.aggregations
                    if key not in ("rate", "count")
                }
                if "rate" in query.aggregations:
                    delta_stats = aggregate.combine(rates.get(bucket, []))
                    values["rate"] = (
                        numeric(delta_stats["sum"] * 1000 / delta_stats["coverage_ms"])
                        if delta_stats["coverage_ms"]
                        else None
                    )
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
    items.sort(key=lambda item: (item["time"], item["client_id"], item["name"]))
    missing = len({(i["series_id"], i["time"]) for i in items}) < len(series) * ((end - 1) // step - start // step + 1)
    return dict(
        items=items,
        start=stamp(start // step * step),
        end=stamp(end),
        resolution_ms=step,
        provisional=any(i["provisional"] for i in items),
        incomplete=not items or missing or any(i["incomplete"] for i in items),
        coveragestart=min((i["time"] for i in items), default=stamp(start)),
        coverageend=stamp(end),
        availability=availability,
    )


async def display_reset(db: Database, cid, kind, identity=None, log_id=None):
    prefix = "network." if kind == "interface" else f"xray.{kind}."
    names = [name for name in METRICS if name.startswith(prefix) and name.endswith(".total")]
    async with db.session(write=True, lock_key="monitoring") as session:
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
            for series in (r for r in deltas if r.entity_id == cid):
                # Month boundaries are Shanghai midnight, aligned to UTC hourly buckets.
                rows = await read_buckets(session, series, ms(start), ms(now), 3600000, ms(now), policy)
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
                xray_used_bytes=used_bytes,
                xray_incomplete=usage_incomplete,
                start=start.isoformat(),
                end=now.isoformat(),
                observed={k: numeric(v) for k, v in totals.items()},
                incomplete=not display or not complete or any(v is None for v in totals.values()),
                resolution_ms=3600000,
                display=display,
            )
    return result


async def traffic_snapshots(db: AsyncSession, ids, kind):
    """Compose current business object views from independent generic series."""
    prefix = "network" if kind == "interface" else f"xray.{kind}"
    rows = await db.scalars(
        select(MetricSeries).where(MetricSeries.entity_id.in_(ids), MetricSeries.metric_name.like(prefix + ".%"))
    )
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
