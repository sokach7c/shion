"""Bounded history retirement; protected roots are checked in the deletion transaction."""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime, timedelta

from loguru import logger
from sqlalchemy import delete, select

from app.models import AlertEvent, Log, Notification, Task, XrayPublication, XrayVersion
from app.models.storage_types import utc_timestamp
from app.schemas.history import HistorySettings
from app.services.system import settings as settings_service
from app.services.xray.queries import protected_publications


class HistoryState:
    def __init__(self, database):
        self.db = database
        self.last_run = time.monotonic()
        self.lock = asyncio.Lock()


async def remove(policy: HistorySettings, session, model, conditions):
    ids = list(await session.scalars(select(model.id).where(*conditions).order_by(model.id).limit(policy.batch_size)))
    if ids:
        if model is Task:
            cancelled_logs = select(Task.log_id).where(Task.id.in_(ids), Task.error_code == "cancelled_by_admin")
            for log in await session.scalars(
                select(Log).where(Log.status == "interrupted", Log.id.in_(cancelled_logs))
            ):
                log.details = {**log.details, "cancelled_by_admin": True}
        await session.execute(delete(model).where(model.id.in_(ids)))
    return len(ids)


async def clean(state: HistoryState):
    if state.lock.locked():
        return
    async with state.lock:
        try:
            policy = await settings(state.db)
            if not policy.enabled or time.monotonic() - state.last_run < policy.interval_seconds:
                return
            state.last_run = time.monotonic()
            counts = await retire(state, policy)
            if any(counts.values()):
                logger.debug("历史清理完成：{}", counts)
        except Exception as exc:
            logger.opt(exception=True).warning("历史清理未完成，保留未处理记录：{}", type(exc).__name__)


async def retire(state: HistoryState, policy: HistorySettings):
    now = datetime.now(UTC)

    def cutoff(days):
        return utc_timestamp(now - timedelta(days=days))

    events, snapshots, audit = (
        cutoff(policy.event_days),
        cutoff(policy.snapshot_days),
        cutoff(policy.audit_days),
    )
    counts = {}
    # Xray roots share the resource lock with publication/edit operations.
    # Audit/task cleanup only shares the task writers' global lock, never the resource lock.
    async with state.db.session(write=True, lock_key="resources") as s:
        protected = [p.id for p in await protected_publications(s)]
        # Superseded operations may have reached an Agent without a final receipt; retain conservatively.
        counts["xray_publications"] = await remove(
            policy,
            s,
            XrayPublication,
            [
                XrayPublication.updated_at < snapshots,
                XrayPublication.status.in_(["applied", "cached", "failed", "recovery_failed"]),
                XrayPublication.id.not_in(protected),
            ],
        )
    async with state.db.session(write=True, lock_key="resources") as s:
        # Correlated references preserve version numbers and restore ancestry.
        v = XrayVersion.__table__.alias("retained_versions")
        referenced = (
            select(XrayPublication.id)
            .where(XrayPublication.client_id == XrayVersion.client_id, XrayPublication.version == XrayVersion.version)
            .exists()
        )
        child = (
            select(v.c.id)
            .where(v.c.client_id == XrayVersion.client_id, v.c.restored_from == XrayVersion.version)
            .exists()
        )
        newer = select(v.c.id).where(v.c.client_id == XrayVersion.client_id, v.c.version > XrayVersion.version).exists()
        counts["xray_versions"] = await remove(
            policy,
            s,
            XrayVersion,
            [
                XrayVersion.created_at < snapshots,
                ~referenced,
                ~child,
                newer,
            ],
        )
    async with state.db.session(write=True, lock_key="default") as s:
        counts["logs"] = await remove(
            policy,
            s,
            Log,
            [
                Log.created_at < audit,
                Log.status.in_(["succeeded", "failed"])
                | ((Log.status == "interrupted") & Log.details["cancelled_by_admin"].as_boolean().is_(True)),
                ~select(Task.id).where(Task.log_id == Log.id).exists(),
                ~select(XrayPublication.id).where(XrayPublication.log_id == Log.id).exists(),
            ],
        )
    async with state.db.session(write=True, lock_key="default") as s:
        cancelled = (
            (Task.status == "interrupted")
            & (Task.error_code == "cancelled_by_admin")
            & ~select(Log.id).where(Log.id == Task.log_id, Log.status == "unknown").exists()
        )
        counts["notifications"] = await remove(
            policy,
            s,
            Notification,
            [
                Notification.created_at < events,
                ~select(AlertEvent.id)
                .where(
                    AlertEvent.id == Notification.target_id,
                    Notification.resource.in_(["alert", "offline"]),
                    (AlertEvent.status == "firing")
                    | ((AlertEvent.status == "recovered") & AlertEvent.recovery_processed.is_(False)),
                )
                .exists(),
                (
                    Notification.sent_at.is_not(None)
                    | Notification.suppressed_reason.is_not(None)
                    | select(Task.id).where(Task.id == Notification.task_id, cancelled).exists()
                ),
                ~select(Task.id)
                .where(
                    Task.id == Notification.task_id, Task.status.in_(["pending", "running", "interrupted"]), ~cancelled
                )
                .exists(),
            ],
        )
        child_tasks = Task.__table__.alias("child_tasks")
        counts["tasks"] = await remove(
            policy,
            s,
            Task,
            [
                Task.finished_at < events,
                (Task.status.in_(["succeeded", "failed"]) & (Task.kind != "agent.master-url")) | cancelled,
                ~select(Notification.id).where(Notification.task_id == Task.id).exists(),
                ~select(child_tasks.c.id).where(child_tasks.c.parent_id == Task.id).exists(),
                ~select(XrayPublication.id).where(XrayPublication.log_id == Task.log_id).exists(),
            ],
        )
    return counts


async def settings(db):
    return await settings_service.read_setting(db, "history.config", HistorySettings)


async def update(db, policy: HistorySettings):
    await settings_service.write_setting(db, "history.config", policy)
    return policy.model_dump()
