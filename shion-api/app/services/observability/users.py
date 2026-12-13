"""User × inbound observations; Batch 3 may extend the pair source with billing assignments."""

import time
from datetime import UTC, datetime
from decimal import Decimal, localcontext
from typing import Literal, cast

from sqlalchemy import BigInteger, String, select, tuple_
from sqlalchemy import cast as sql_cast

from app.common.errors import NotFound, TooLarge
from app.core.database import Database
from app.models import Client, InboundIdentity, User, XrayPublication, XrayVersion
from app.models.metric_store import MetricSeries
from app.schemas.metrics import MetricQuery
from app.services.observability.aggregate import combine
from app.services.observability.common import numeric, observation_seconds, resolve_window, stamp, storage_resolution
from app.services.observability.queries import bucket_batches, context, history, status, traffic_snapshots
from app.services.observability.settings import load_policy, settings_in
from app.services.xray.queries import latest_many


async def inbounds(
    db: Database,
    *,
    cid=None,
    iid=None,
    uid=None,
    range_name="24h",
    start=None,
    end=None,
    search="",
    sort="traffic",
    descending=True,
    offset=0,
    limit=50,
):
    now = int(time.time() * 1000)
    async with db.session() as session:
        policy = await load_policy(session)
        # Include the active bucket for presets, or resolve explicit [start, end) capped at 7 days.
        start_ms, end_ms, step, _ = resolve_window(range_name, start, end, now_ms=now, storage=policy[0])
        if uid and await session.get(User, uid) is None:
            raise NotFound("用户不存在")
        if cid and await session.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        if iid:
            identity = await session.get(InboundIdentity, iid)
            if identity is None or cid is not None and identity.client_id != cid:
                raise NotFound("入站不存在")
        pairs = (
            select(
                User.id.label("user_id"),
                InboundIdentity.id.label("inbound_id"),
                InboundIdentity.client_id,
                InboundIdentity.editor_id,
                User.username,
                User.nickname,
                Client.name,
            )
            .select_from(MetricSeries)
            .join(
                InboundIdentity,
                (InboundIdentity.id == sql_cast(MetricSeries.tags["object_id"].as_string(), BigInteger))
                & (InboundIdentity.client_id == MetricSeries.entity_id),
            )
            .join(User, User.id == sql_cast(MetricSeries.tags["user_id"].as_string(), BigInteger))
            .join(Client, Client.id == InboundIdentity.client_id)
            .where(MetricSeries.metric_name.like("xray.user_inbound.%"))
            .distinct()
        )
        if cid:
            pairs = pairs.where(InboundIdentity.client_id == cid)
        if iid:
            pairs = pairs.where(InboundIdentity.id == iid)
        if uid:
            pairs = pairs.where(User.id == uid)
        labels = {}
        if search:
            labels = await inbound_labels(session, [cid] if cid else list(await session.scalars(select(Client.id))))
            matched = [key for key, label in labels.items() if search.casefold() in label.casefold()]
            pairs = pairs.where(
                User.username.icontains(search, autoescape=True)
                | User.nickname.icontains(search, autoescape=True)
                | Client.name.icontains(search, autoescape=True)
                | sql_cast(InboundIdentity.id, String).contains(search, autoescape=True)
                | tuple_(InboundIdentity.client_id, InboundIdentity.editor_id).in_(matched)
            )
        objects = (await session.execute(pairs.limit(4097))).all()
        if len(objects) > 4096:
            raise TooLarge("请按客户端或入站缩小范围")
        if not objects:
            return {
                "items": [],
                "total": 0,
                "start": stamp(start_ms),
                "end": stamp(end_ms),
                "incomplete": True,
                "summary": {"uplink": None, "downlink": None},
                "refresh_interval_seconds": (await settings_in(session))["refresh_interval_seconds"],
            }
        ids = list({o.client_id for o in objects})
        settings, clients, states = await context(session, ids)
        if not search:
            labels = await inbound_labels(session, ids)
        user_ids = {obj.user_id for obj in objects}
        inbound_ids = {obj.inbound_id for obj in objects}
        snapshots = await traffic_snapshots(session, ids, "user_inbound", users=user_ids, inbounds=inbound_ids)
        statement = select(MetricSeries).where(
            MetricSeries.entity_id.in_(ids),
            MetricSeries.metric_name.in_(["xray.user_inbound.uplink.delta", "xray.user_inbound.downlink.delta"]),
        )
        statement = statement.where(
            MetricSeries.tags["user_id"].as_string().in_(user_ids),
            MetricSeries.tags["object_id"].as_string().in_(inbound_ids),
        )
        storage_step = storage_resolution(step)
        accumulated = {}
        identities = list(await session.scalars(statement))
        async for series, rows, _ in bucket_batches(session, identities, start_ms, end_ms, storage_step, now, policy):
            key = (series.entity_id, series.tags["object_id"], series.tags["user_id"])
            stats = combine(rows)
            accumulated.setdefault(key, {})[series.metric_name.split(".")[-2]] = stats
        totals = {}
        for key, directions in accumulated.items():
            up, down = directions.get("uplink"), directions.get("downlink")
            if up and down:
                totals[key] = (
                    up["sum"],
                    down["sum"],
                    min(up["coverage_ms"], down["coverage_ms"]),
                    sum(v[k] for v in (up, down) for k in ("gap_count", "error_count", "reset_count")),
                    up["estimated"] or down["estimated"],
                )
        items = []
        for user_id, inbound_id, client_id, editor_id, username, nickname, client_name in objects:
            row = snapshots.get((client_id, inbound_id, user_id))
            current = status(
                clients[client_id],
                states.get(client_id),
                settings,
                "user_inbound",
                row.status if row else "pending",
                row.sampled_at if row else None,
                now,
            )
            if not settings["user_details"]:
                current = "disabled"
            values = totals.get((client_id, inbound_id, user_id))
            measured = values is not None and values[2] > 0
            incomplete = (
                not measured
                or values is None
                or values[2] < max(0, end_ms - start_ms - observation_seconds(settings, "user_inbound") * 1000)
                or values[3] > 0
            )
            item = {
                "user_id": user_id,
                "username": username,
                "nickname": nickname,
                "client_id": client_id,
                "client_name": client_name,
                "inbound_id": inbound_id,
                "editor_id": editor_id,
                "inbound_label": labels.get((client_id, editor_id)) or inbound_id,
                "status": current,
                "sampled_at": row.sampled_at if row else None,
                "uplink_rate": numeric(row.uplink_rate) if row and current == "ok" else None,
                "downlink_rate": numeric(row.downlink_rate) if row and current == "ok" else None,
                "connections": row.connections if row and current == "ok" else None,
                "uplink": numeric(values[0]) if measured and values else None,
                "downlink": numeric(values[1]) if measured and values else None,
                "coverage_ms": int(values[2]) if values else 0,
                "incomplete": incomplete,
                "estimated": bool(values and values[4]),
            }
            items.append(item)

        def sort_key(item):
            if sort == "username":
                return (True, item["username"].casefold(), item["inbound_id"])
            value = (
                (Decimal(item["uplink"]) + Decimal(item["downlink"]))
                if sort == "traffic" and item["uplink"] is not None
                else Decimal(item[sort])
                if sort != "traffic" and item.get(sort) is not None
                else None
            )
            return (value is not None, value if value is not None else Decimal(0), item["inbound_id"], item["user_id"])

        items.sort(key=sort_key, reverse=descending)
        with localcontext() as ctx:
            ctx.prec = 60
            summary = {
                direction: numeric(sum((Decimal(i[direction]) for i in items if i[direction] is not None), Decimal(0)))
                if any(i[direction] is not None for i in items)
                else None
                for direction in ("uplink", "downlink")
            }
        return {
            "items": items[offset : offset + limit],
            "total": len(items),
            "start": stamp(start_ms),
            "end": stamp(end_ms),
            "incomplete": not items or any(i["incomplete"] for i in items),
            "summary": summary,
            "refresh_interval_seconds": settings["refresh_interval_seconds"],
        }


async def inbound_labels(session, ids):
    publications = await latest_many(session, XrayPublication, ids)
    keys = [(p.client_id, p.version) for p in publications.values()]
    versions = await session.scalars(
        select(XrayVersion).where(tuple_(XrayVersion.client_id, XrayVersion.version).in_(keys))
    )
    return {
        (version.client_id, inbound.get("id")): inbound.get("remark") or inbound.get("tag") or ""
        for version in versions
        for inbound in version.editor.get("inbounds", [])
    }


async def user_history(db: Database, cid, iid, uid, range_name="24h", start=None, end=None):
    async with db.session() as session:
        identity = await session.get(InboundIdentity, iid)
        if identity is None or identity.client_id != cid:
            raise NotFound("入站不存在")
        if await session.get(User, uid) is None:
            raise NotFound("用户不存在")
        storage = (await load_policy(session))[0]

    start_ms, end_ms, step, _ = resolve_window(range_name, start, end, storage=storage)
    return await history(
        db,
        MetricQuery(
            client_ids=[cid],
            names=["xray.user_inbound.uplink.delta", "xray.user_inbound.downlink.delta"],
            tags={"object_id": iid, "user_id": uid},
            start=datetime.fromtimestamp(start_ms / 1000, UTC),
            end=datetime.fromtimestamp(end_ms / 1000, UTC),
            resolution_ms=cast(Literal[60000, 300000, 900000, 1800000, 3600000, 7200000, 14400000, 86400000], step),
            aggregations=["sum", "count"],
        ),
    )


async def user_traffic_history(db: Database, uid, range_name="24h", start=None, end=None):
    """All user × inbound traffic series of one user across clients, for the per-user traffic dialog."""
    names = ["xray.user_inbound.uplink.delta", "xray.user_inbound.downlink.delta"]
    async with db.session() as session:
        if await session.get(User, uid) is None:
            raise NotFound("用户不存在")
        storage = (await load_policy(session))[0]
        ids = list(
            await session.scalars(
                select(MetricSeries.entity_id)
                .where(MetricSeries.metric_name.in_(names), MetricSeries.tags["user_id"].as_string() == uid)
                .distinct()
            )
        )
    start_ms, end_ms, step, _ = resolve_window(range_name, start, end, storage=storage)
    if not ids:
        return dict(
            items=[],
            start=stamp(start_ms),
            end=stamp(end_ms),
            resolution_ms=step,
            provisional=False,
            incomplete=True,
            coveragestart=stamp(start_ms),
            coverageend=stamp(end_ms),
            availability=[],
        )
    if len(ids) > 100:
        raise TooLarge("该用户的入站分布在过多客户端，请按客户端查看")
    return await history(
        db,
        MetricQuery(
            client_ids=ids,
            names=names,
            tags={"user_id": uid},
            start=datetime.fromtimestamp(start_ms / 1000, UTC),
            end=datetime.fromtimestamp(end_ms / 1000, UTC),
            resolution_ms=cast(Literal[60000, 300000, 900000, 1800000, 3600000, 7200000, 14400000, 86400000], step),
            aggregations=["sum", "count"],
        ),
    )
