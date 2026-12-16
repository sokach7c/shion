"""Typed monitoring settings; sampling revisions are independent of retention."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid
from app.core.database import Database
from app.models import Client
from app.models.base import new_id
from app.models.metric_store import MetricIngestState, MetricSeries
from app.schemas.metric_store import MetricPolicySettings, MetricRetentionSettings, MetricStorageSettings
from app.schemas.metrics import ProbeSetting
from app.schemas.monitoring import MonitoringSettings
from app.services.observability.registry import METRICS, PROVINCES
from app.services.system.settings import read_in_session, write_in_session

if TYPE_CHECKING:
    from app.services.observability.metrics import MetricsState


STEPS = (60000, 300000, 3600000, 86400000)
DAY = 86400000


async def settings_in(db):
    return (await read_in_session(db, "monitoring", MonitoringSettings)).model_dump()


async def probes_in(db):
    return (await read_in_session(db, "monitoring.probes", ProbeSetting)).model_dump()


async def load_policy(db):
    return (
        await read_in_session(db, "monitoring.storage", MetricStorageSettings),
        await read_in_session(db, "monitoring.metrics", MetricRetentionSettings),
    )


def days(policy, name):
    if METRICS[name].kind == "counter":
        return 0
    storage, metrics = policy
    override = metrics.overrides.get(name)
    return (
        override.retention_days
        if override
        else (35 if METRICS[name].retention_days == 35 else storage.default_retention_days)
    )


def windows(policy, name):
    storage, _ = policy
    maximum = days(policy, name) * DAY
    durations = (
        storage.minute_retention_minutes * 60000,
        storage.five_minute_retention_minutes * 60000,
        max(storage.hour_retention_hours * 3600000, 35 * DAY if METRICS[name].retention_days == 35 else 0),
        maximum,
    )
    return {step: min(maximum, duration) for step, duration in zip(STEPS, durations, strict=True)}


async def sampling(db: Database):
    async with db.session() as session:
        return await settings_in(session)


async def probes(db: Database):
    async with db.session() as session:
        return {**await probes_in(session), "provinces": PROVINCES}


async def state_in(db: AsyncSession, cid):
    row = await db.scalar(select(MetricIngestState).where(MetricIngestState.client_id == cid))
    if row is None:
        row = MetricIngestState(client_id=cid, config_revision=new_id(), group_status={})
        db.add(row)
        await db.flush()
    return row


async def update_sampling(state: MetricsState, payload):
    async with state.db.session(write=True, lock_key="monitoring") as session:
        previous = await read_in_session(session, "monitoring", MonitoringSettings)
        if payload.revision != previous.revision:
            raise Conflict("监控配置已变化，请重新加载", code="revision_conflict")
        changed = payload.model_dump(exclude={"revision", "refresh_interval_seconds"}) != previous.model_dump(
            exclude={"revision", "refresh_interval_seconds"}
        )
        saved = payload.model_copy(update={"revision": new_id()})
        await write_in_session(session, "monitoring", saved)
        if changed:
            await invalidate(session)
            shortened_clocks = {
                clock
                for clock, field in (
                    ("speed", "speed_interval_seconds"),
                    ("system", "system_interval_seconds"),
                    ("probe", "probe_interval_seconds"),
                )
                if getattr(payload, field) < getattr(previous, field)
            }
            if shortened_clocks:
                names = [
                    name
                    for name, spec in METRICS.items()
                    if spec.kind == "gauge" and spec.sample_clock in shortened_clocks
                ]
                if names:
                    await session.execute(
                        update(MetricSeries)
                        .where(MetricSeries.metric_name.in_(names), MetricSeries.status == "ok")
                        .values(status="pending")
                    )
    if changed:
        await state.transport.probe_changed()
    return saved


async def update_probes(state: MetricsState, payload):
    async with state.db.session(write=True, lock_key="monitoring") as session:
        saved = ProbeSetting(**payload.model_dump(), revision=new_id())
        await write_in_session(session, "monitoring.probes", saved)
        await invalidate(session)
    await state.transport.probe_changed()
    return await probes(state.db)


async def invalidate(db: AsyncSession):
    for cid in await db.scalars(select(Client.id)):
        row = await state_in(db, cid)
        row.config_revision, row.applied_revision = new_id(), None


async def storage_settings(db: Database):
    async with db.session() as session:
        storage, metrics = await load_policy(session)
        return MetricPolicySettings(storage=storage, metrics=metrics)


async def update_storage_settings(db: Database, payload):
    if set(payload.metrics.overrides) - METRICS.keys():
        raise Invalid("包含未知指标", code="unknown_metric")
    if any(METRICS[name].kind == "counter" for name in payload.metrics.overrides):
        raise Invalid("累计计数器仅保留实时值，请为对应增量设置保留期限", code="invalid_metric_retention")
    async with db.session(write=True, lock_key="monitoring") as session:
        previous, metrics = await load_policy(session)
        if payload.storage.revision != previous.revision or payload.metrics.revision != metrics.revision:
            raise Conflict("保留策略已变化，请重新加载", code="revision_conflict")
        storage = payload.storage.model_copy(update={"revision": new_id()})
        metrics = payload.metrics.model_copy(update={"revision": new_id()})
        await write_in_session(session, "monitoring.storage", storage)
        await write_in_session(session, "monitoring.metrics", metrics)
    return MetricPolicySettings(storage=storage, metrics=metrics)
