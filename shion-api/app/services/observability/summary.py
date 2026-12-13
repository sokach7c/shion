"""Analytics projections from generic rollups, independent of billing."""

import time
from decimal import Decimal, localcontext
from typing import Any

from sqlalchemy import select

from app.common.errors import NotFound
from app.core.database import Database
from app.models import Client
from app.models.metric_store import MetricSeries
from app.services.observability.aggregate import combine
from app.services.observability.common import numeric, resolve_window, stamp, storage_resolution
from app.services.observability.queries import bucket_batches
from app.services.observability.settings import load_policy, settings_in


async def client_summary(db: Database, cid, range_name="24h", start=None, end=None) -> dict[str, Any]:
    now = int(time.time() * 1000)
    names = [
        "cpu.usage",
        "memory.usage",
        "disk.usage",
        "network.rx.delta",
        "network.tx.delta",
        "xray.inbound.uplink.delta",
        "xray.inbound.downlink.delta",
        "probe.sent",
        "probe.received",
        "probe.rtt",
    ]
    result = {
        "network": None,
        "xray": None,
        "system": {"cpu": None, "memory": None, "disk": None},
        "probe": {key: None for key in ("ct", "cu", "cm")},
    }
    groups = {}
    probes = {}
    async with db.session() as session:
        if await session.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        settings = await settings_in(session)
        policy = await load_policy(session)
        start_ms, end_ms, step, label = resolve_window(range_name, start, end, now_ms=now, storage=policy[0])
        storage_step = storage_resolution(step)
        identities = list(
            await session.scalars(
                select(MetricSeries).where(MetricSeries.entity_id == cid, MetricSeries.metric_name.in_(names))
            )
        )
        async for series, rows, _ in bucket_batches(session, identities, start_ms, end_ms, storage_step, now, policy):
            if not rows:
                if not series.metric_name.startswith("probe."):
                    groups.setdefault(series.metric_name, []).append(combine([]))
                continue
            stats = combine(rows)
            if series.metric_name.startswith("probe."):
                key = tuple(series.tags[k] for k in ("operator", "engine", "province", "target_revision"))
                entry = probes.setdefault(key, {"last": 0})
                entry[series.metric_name.split(".")[-1]] = stats
                entry["last"] = max(entry["last"], max(r.bucket_start_ms for r in rows))
            else:
                groups.setdefault(series.metric_name, []).append(stats)
    with localcontext() as ctx:
        ctx.prec = 100
        for group, prefix, directions in [
            ("network", "network", ("rx", "tx")),
            ("xray", "xray.inbound", ("uplink", "downlink")),
        ]:
            values = {}
            bad = False
            for direction in directions:
                entries = groups.get(f"{prefix}.{direction}.delta", [])
                values[direction] = (
                    numeric(sum((s["sum"] for s in entries), Decimal(0))) if any(s["count"] for s in entries) else None
                )
                bad |= not entries or any(
                    s["coverage_ms"] < end_ms - start_ms - settings["report_interval_seconds"] * 1000
                    or s["gap_count"]
                    or s["error_count"]
                    or s["reset_count"]
                    for s in entries
                )
            if any(v is not None for v in values.values()):
                result[group] = {**values, "incomplete": bool(bad)}
        for key, name in [("cpu", "cpu.usage"), ("memory", "memory.usage"), ("disk", "disk.usage")]:
            entries = groups.get(name, [])
            count = sum(s["count"] for s in entries)
            if count:
                result["system"][key] = {
                    "avg": numeric(sum(s["sum"] for s in entries) / count),
                    "max": numeric(max(s["max_value"] for s in entries if s["count"])),
                }
        latest = {}
        for (operator, engine, province, revision), data in probes.items():
            order = (data["last"], int(revision))
            if operator in latest and latest[operator] >= order:
                continue
            latest[operator] = order
            result["probe"][operator] = None
            sent_stats, received_stats, rtt = data.get("sent"), data.get("received"), data.get("rtt")
            sent = sent_stats["sum"] if sent_stats and sent_stats["count"] else None
            received = received_stats["sum"] if received_stats and received_stats["count"] else None
            # Incomplete probe pairs stay unknown, never fabricate successful probes.
            if sent is None or received is None or not 0 <= received <= sent:
                continue
            if any(
                sent_stats[field] != received_stats[field] for field in ("count", "first_sample_at", "last_sample_at")
            ):
                continue
            rate = (sent - received) * 100 / sent if sent else None
            result["probe"][operator] = dict(
                engine=engine,
                province=province,
                target_revision=revision,
                sent=int(sent),
                received=int(received),
                latency=numeric(rtt["sum"] / rtt["count"]) if rtt and rtt["count"] else None,
                latency_min=numeric(rtt["min_value"]) if rtt else None,
                latency_max=numeric(rtt["max_value"]) if rtt else None,
                loss_rate=numeric(rate) if engine == "icmp_echo" else None,
                failure_rate=numeric(rate) if engine == "tcp_connect" else None,
            )
    for group in ("network", "xray"):
        if not settings["groups"][group]:
            result[group] = None
    if not settings["groups"]["system"]:
        result["system"] = {key: None for key in ("cpu", "memory", "disk")}
    if not settings["groups"]["probe"]:
        result["probe"] = {key: None for key in ("ct", "cu", "cm")}
    return dict(
        range=label,
        start=stamp(start_ms),
        end=stamp(end_ms),
        coverage_start=stamp(start_ms),
        resolution_ms=step,
        groups=settings["groups"],
        user_details=settings["user_details"],
        **result,
    )
