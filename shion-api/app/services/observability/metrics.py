"""Probe v5 protocol and published Xray inbound metric summaries."""

import asyncio
import hashlib
import json
import time
from functools import partial

from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.xray.service as _xray_service
from app.common.errors import Conflict, Forbidden, Invalid, NotFound
from app.models import Client
from app.models.base import new_id, utc_now
from app.models.metric_store import MetricIngestState, MetricRollup, MetricRollupJob, MetricSeries
from app.schemas.metric_store import PROBE_SCHEMAS, MetricReport, ProbeApplied, ProbeEpoch, ProbeSync
from app.schemas.metrics import ProbeSetting
from app.services.observability import maintenance
from app.services.observability.queries import context, display_reset, status, traffic_snapshots
from app.services.observability.registry import targets
from app.services.observability.settings import probes_in, settings_in, state_in
from app.services.observability.store import write_report
from app.services.system.settings import read_in_session, write_in_session
from app.services.xray import queries as xray_queries


class MetricsState:
    def __init__(self, db, transport):
        self.db, self.transport = db, transport
        self.pending = 0
        self.closing = False
        self.drained = asyncio.Event()
        self.drained.set()
        for action in PROBE_SCHEMAS:
            transport.route("probe/" + action, partial(dispatch, self, action=action))
        transport.service.delete_in_session.append(delete_client)


async def initialize(state: MetricsState):
    async with state.db.session(write=True, lock_key="monitoring") as session:
        probes = await read_in_session(session, "monitoring.probes", ProbeSetting)
        if probes.revision is None:
            await write_in_session(session, "monitoring.probes", probes.model_copy(update={"revision": new_id()}))
        for cid in await session.scalars(select(Client.id)):
            await state_in(session, cid)


async def config(state: MetricsState, cid):
    async with state.db.session() as session:
        client = await session.get(Client, cid)
        if client is None:
            raise NotFound("客户端不存在")
        row = await session.scalar(select(MetricIngestState).where(MetricIngestState.client_id == cid))
        return {
            **await settings_in(session),
            "client_enabled": client.enabled,
            "config_revision": row.config_revision if row else None,
            "applied_revision": row.applied_revision if row else None,
            "group_status": row.group_status if row else {},
            "committed_at": row.committed_at if row else None,
        }


async def dispatch(state: MetricsState, cid, payload, *, action):
    # HTTP and encrypted WS share this single Pydantic protocol boundary.
    try:
        message = PROBE_SCHEMAS[action].model_validate(payload)
    except ValidationError:
        raise Invalid("探针消息格式无效", code="invalid_probe_message") from None
    reply = {"version": 5, "request_id": message.request_id}
    if message.version != 5:
        return {**reply, "error": "unsupported_protocol"}
    if isinstance(message, MetricReport):
        return await report(state, cid, message, reply)
    async with state.db.session(write=True, lock_key="monitoring") as session:
        client = await session.get(Client, cid)
        if client is None or not client.enabled:
            raise Forbidden("客户端已停用")
        row = await state_in(session, cid)
        if isinstance(message, ProbeSync):
            sampling, probes = await settings_in(session), await probes_in(session)
            return {
                **reply,
                "config_revision": row.config_revision,
                "report_epoch": row.report_epoch,
                **{
                    key: sampling[key]
                    for key in (
                        "groups",
                        "user_details",
                        "speed_interval_seconds",
                        "report_interval_seconds",
                        "system_interval_seconds",
                        "probe_interval_seconds",
                    )
                },
                "targets": targets(probes) if sampling["groups"]["probe"] else [],
            }
        if isinstance(message, ProbeEpoch):
            epoch = str(message.report_epoch)
            expected = str(message.expected_epoch) if message.expected_epoch else None
            result = "registered"
            if row.report_epoch != epoch:
                if row.report_epoch != expected:
                    result = "epoch_conflict"
                else:
                    row.report_epoch, row.last_sequence, row.payload_hash = epoch, None, None
                    # A new process cannot inherit the old process's counter baseline.
                    for series in await session.scalars(select(MetricSeries).where(MetricSeries.entity_id == cid)):
                        series.status = "pending"
                        series.counter_epoch = None
            return {**reply, "report_epoch": epoch, "result": result}
        if isinstance(message, ProbeApplied):
            if message.config_revision != row.config_revision:
                return {**reply, "result": "config_stale"}
            row.applied_revision = row.config_revision if message.status == "applied" else None
            row.group_status = {**row.group_status, "apply": message.status}
            return {**reply, "result": "accepted"}
    raise Invalid("探针动作无效", code="invalid_probe_action")


async def report(state: MetricsState, cid, message: MetricReport, reply):
    reply = {**reply, "report_epoch": str(message.report_epoch), "sequence": message.sequence}
    if state.closing or state.pending >= 64:
        return {**reply, "result": "backpressure"}
    state.pending += 1
    state.drained.clear()
    try:
        digest = hashlib.sha256(
            json.dumps(
                message.model_dump(mode="json", exclude={"request_id"}), sort_keys=True, separators=(",", ":")
            ).encode()
        ).hexdigest()
        async with asyncio.timeout(15):
            # One domain scope protects shared labels and rollup jobs on PG as well
            # as SQLite; no network operations or awaits outside SQL in this lock.
            async with state.db.session(write=True, lock_key="monitoring") as session:
                client = await session.get(Client, cid)
                if client is None or not client.enabled:
                    raise Forbidden("客户端已停用")
                row = await state_in(session, cid)
                if row.report_epoch != str(message.report_epoch):
                    return {**reply, "result": "epoch_conflict"}
                if row.config_revision != message.config_revision:
                    return {**reply, "result": "config_stale"}
                sequence = int(message.sequence)
                if row.last_sequence == sequence and row.payload_hash == digest:
                    return {**reply, "result": "duplicate"}
                if sequence != (row.last_sequence or 0) + 1:
                    return {**reply, "result": "rejected"}
                await write_report(
                    session, row, message, await settings_in(session), await probes_in(session), int(time.time() * 1000)
                )
                row.last_sequence, row.payload_hash, row.committed_at = sequence, digest, utc_now()
        return {**reply, "result": "accepted"}
    except ValueError:
        return {**reply, "result": "rejected"}
    except TimeoutError:
        return {**reply, "result": "backpressure"}
    finally:
        state.pending -= 1
        if not state.pending:
            state.drained.set()


async def delete_client(db: AsyncSession, cid):
    ids = select(MetricSeries.id).where(MetricSeries.entity_id == cid)
    await db.execute(delete(MetricRollup).where(MetricRollup.series_id.in_(ids)))
    await db.execute(delete(MetricRollupJob).where(MetricRollupJob.series_id.in_(ids)))
    await db.execute(delete(MetricSeries).where(MetricSeries.entity_id == cid))
    await db.execute(delete(MetricIngestState).where(MetricIngestState.client_id == cid))


async def maintain(state: MetricsState):
    await maintenance.maintain(state.db)


async def close(state: MetricsState):
    state.closing = True
    await state.drained.wait()


async def xray_budget(db: AsyncSession, cid, config):
    objects = len(config.get("_shion", {}).get("metrics", {}).get("inbound", {}))
    # Observed user pairs only. Billing assignments can extend this count in Batch 3.
    users = (
        await db.scalar(
            select(func.count(func.distinct(MetricSeries.tags_hash))).where(
                MetricSeries.entity_id == cid, MetricSeries.metric_name.like("xray.user_inbound.%")
            )
        )
        or 0
    )
    estimated = objects + users + 32
    return {"limit": 4096, "estimated": estimated, "active": objects + users, "remaining": max(0, 4096 - estimated)}


async def xray_summary(service, cid):
    db = service.db
    state = await _xray_service.get_state(service, cid)
    async with db.session() as session:
        version_number = state["running_version"] or (state["publication"]["version"] if state["publication"] else 0)
        version = await xray_queries.version(session, cid, version_number) if version_number else None
        config = json.loads(version.config) if version else {}
        mapping = config.get("_shion", {}).get("metrics", {})
        settings, clients, states = await context(session, [cid])
        rows = {key[1]: value for key, value in (await traffic_snapshots(session, [cid], "inbound")).items()}
        items = []
        for tag, identity in mapping.get("inbound", {}).items():
            editor = next((i for i in (version.editor["inbounds"] if version else []) if i["tag"] == tag), {})
            row = rows.get(identity)
            current = status(
                clients.get(cid),
                states.get(cid),
                settings,
                "xray",
                row.status if row else "pending",
                row.sampled_at if row else None,
                int(time.time() * 1000),
            )
            if current not in ("disabled", "pending") and (not state["runtime"] or not state["runtime"]["running"]):
                current = "stopped" if state["runtime"] else "stale"
            item = {
                "scope": "inbound",
                "id": identity,
                "editor_id": editor.get("id"),
                "tag": tag,
                "status": current,
                "interval_ms": settings["speed_interval_seconds"] * 1000,
                "reset_at": row.display_reset_at if row else None,
                "since": (row.display_reset_at or row.created_at) if row else None,
            }
            for direction in ("uplink", "downlink"):
                item[direction] = (
                    str(int(getattr(row, "display_" + direction) - getattr(row, "display_base_" + direction)))
                    if row and current == "ok"
                    else None
                )
                rate = getattr(row, direction + "_rate") if row else None
                item[direction + "_rate"] = str(rate) if rate is not None and current == "ok" else None
            items.append(item)
        return {
            "items": items,
            "budget": await xray_budget(session, cid, config),
            "mapping_available": "inbound" in mapping,
            "complete": bool(items) and all(i["status"] == "ok" for i in items),
        }


async def xray_reset(xray, cid, identity):
    db = xray.db
    state = await _xray_service.get_state(xray, cid)
    if not state["runtime"] or not state["runtime"]["running"]:
        raise Conflict("Xray 当前未确认运行")
    return await display_reset(db, cid, "inbound", identity)
