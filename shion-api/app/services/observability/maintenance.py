"""Replace dirty parent buckets before bounded retention cleanup; restart safe."""

import time

from sqlalchemy import CursorResult, delete, exists, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import Database
from app.models import User
from app.models.base import utc_now
from app.models.metric_store import MetricMaintenanceState, MetricRollup, MetricRollupJob, MetricSeries
from app.services.observability.aggregate import combine
from app.services.observability.common import stamp
from app.services.observability.settings import STEPS, load_policy, probes_in, windows
from app.services.observability.store import dirty_parent


async def materialize(db: AsyncSession, job):
    sid, step, start = job.series_id, job.resolution_ms, job.bucket_start_ms
    child = STEPS[STEPS.index(step) - 1]
    pending = await db.scalar(
        select(MetricRollupJob.series_id)
        .where(
            MetricRollupJob.series_id == sid,
            MetricRollupJob.resolution_ms == child,
            MetricRollupJob.bucket_start_ms >= start,
            MetricRollupJob.bucket_start_ms < start + step,
        )
        .limit(1)
    )
    if pending:
        return False
    rows = list(
        await db.scalars(
            select(MetricRollup).where(
                MetricRollup.series_id == sid,
                MetricRollup.resolution_ms == child,
                MetricRollup.bucket_start_ms >= start,
                MetricRollup.bucket_start_ms < start + step,
            )
        )
    )
    await db.execute(
        delete(MetricRollup).where(
            MetricRollup.series_id == sid, MetricRollup.resolution_ms == step, MetricRollup.bucket_start_ms == start
        )
    )
    if rows:
        values = combine(rows)
        values["coverage_ms"] = min(step, values["coverage_ms"])
        db.add(MetricRollup(series_id=sid, resolution_ms=step, bucket_start_ms=start, **values))
    await dirty_parent(db, sid, step, start)
    await db.delete(job)
    return True


async def maintain(db: Database):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        async with db.session(write=True, lock_key="monitoring") as session:
            jobs = list(
                await session.scalars(
                    select(MetricRollupJob)
                    .order_by(MetricRollupJob.resolution_ms, MetricRollupJob.bucket_start_ms)
                    .limit(32)
                )
            )
            if not jobs:
                break
            for job in jobs:
                await materialize(session, job)
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        if not await cleanup_batch(db):
            break


async def retire_series(session: AsyncSession, series: list[MetricSeries], now: int):
    # Allow three maximum probe intervals, including the ten-minute report replay window.
    cutoff = stamp(now - 900_000)
    probes = {}
    users = {}
    for item in series:
        if (item.sampled_at or item.created_at) >= cutoff:
            continue
        if item.metric_name.startswith("probe.") and item.tags.get("target_revision"):
            probes[item.id] = item.tags["target_revision"]
        elif item.metric_name.startswith("xray.user_inbound.") and item.tags.get("user_id"):
            users[item.id] = item.tags["user_id"]

    retired = []
    if probes:
        current = (await probes_in(session))["revision"]
        if current is not None:
            retired.extend(sid for sid, revision in probes.items() if revision != current)
    if users:
        live = set(await session.scalars(select(User.id).where(User.id.in_(set(users.values())))))
        retired.extend(sid for sid, uid in users.items() if uid not in live)
    if retired:
        await session.execute(
            delete(MetricSeries)
            .where(
                MetricSeries.id.in_(retired),
                ~exists(select(MetricRollup.series_id).where(MetricRollup.series_id == MetricSeries.id)),
                ~exists(select(MetricRollupJob.series_id).where(MetricRollupJob.series_id == MetricSeries.id)),
            )
            .execution_options(synchronize_session=False)
        )


async def cleanup_batch(db: Database):
    now = int(time.time() * 1000)
    async with db.session(write=True, lock_key="monitoring") as session:
        policy = await load_policy(session)
        progress = await session.scalar(
            select(MetricMaintenanceState).where(MetricMaintenanceState.job_key == "cleanup")
        )
        if progress is None:
            progress = MetricMaintenanceState(job_key="cleanup", cursor={})
            session.add(progress)
        batch_size = progress.cursor.get("batch_size", 256)
        statement = (
            select(MetricSeries)
            .where(~exists(select(MetricRollupJob.series_id).where(MetricRollupJob.series_id == MetricSeries.id)))
            .order_by(MetricSeries.id)
            .limit(32)
        )
        if after := progress.cursor.get("series_id"):
            statement = statement.where(MetricSeries.id > after)
        series = list(await session.scalars(statement))
        backlog = False
        for item in series:
            for step, keep in windows(policy, item.metric_name).items():
                scope = (MetricRollup.series_id == item.id, MetricRollup.resolution_ms == step)
                expired = (
                    select(MetricRollup.bucket_start_ms)
                    .where(*scope, true() if keep == 0 else MetricRollup.bucket_start_ms + step <= now - keep)
                    .order_by(MetricRollup.bucket_start_ms)
                    .limit(batch_size)
                )
                removed = await session.execute(
                    delete(MetricRollup)
                    .where(*scope, MetricRollup.bucket_start_ms.in_(expired))
                    .execution_options(synchronize_session=False)
                )
                backlog |= isinstance(removed, CursorResult) and removed.rowcount >= batch_size
        await retire_series(session, series, now)
        progress.cursor = {
            "series_id": series[-1].id if len(series) == 32 else None,
            "batch_size": min(4096, batch_size * 2) if backlog else max(256, batch_size // 2),
        }
        progress.completed_at = utc_now()
        return backlog or len(series) == 32


async def progress(db: Database):
    async with db.session() as session:
        count = await session.scalar(select(func.count()).select_from(MetricRollupJob))
        cleanup = await session.scalar(
            select(MetricMaintenanceState).where(MetricMaintenanceState.job_key == "cleanup")
        )
        return [
            {"job": "rollup", "backlog_count": count or 0, "completed_at": None, "error_code": None},
            {
                "job": "cleanup",
                "backlog_count": 0,
                "completed_at": cleanup.completed_at if cleanup else None,
                "error_code": cleanup.error_code if cleanup else None,
            },
        ]
