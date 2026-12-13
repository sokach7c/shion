"""持久版本检查状态、请求合并与发布源缓存失效。"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.core.database import Database
    from app.services.system.storage import StorageState

import asyncio
import hashlib
import json
import time
from datetime import UTC, datetime
from functools import partial

from loguru import logger
from sqlalchemy import select

import app.services.system.settings as _system_settings
from app.common.errors import Conflict
from app.models import Schedule
from app.models.base import utc_now
from app.models.storage_types import utc_timestamp
from app.schemas.persistent_settings import AgentReleaseSetting, ReleaseSnapshot
from app.schemas.storage import StorageConfiguration
from app.schemas.system_settings import AgentUpdateSettings
from app.services.fleet.installation import release
from app.services.system.storage import KEY as STORAGE_KEY
from app.services.system.storage import configured
from app.services.system.tasks import TaskFailure, TaskState

CONFIG_KEY = "agent.updates"


def iso(value):
    return datetime.fromtimestamp(value, UTC).isoformat() if value else None


class ReleaseState:
    def __init__(self, db: Database, storage: StorageState, tasks: TaskState):
        self.db = db
        self.storage = storage
        self.task: asyncio.Task | None = None
        tasks.register("agent.releases", partial(run_scheduled, self), label="Agent 版本检查", timeout=30)


def source_digest(storage: StorageConfiguration):
    return hashlib.sha256(json.dumps(storage.model_dump(), sort_keys=True).encode()).hexdigest()


async def snapshot_in_session(session):
    config = await _system_settings.read_in_session(session, CONFIG_KEY, AgentReleaseSetting)
    storage = await _system_settings.read_in_session(session, STORAGE_KEY, StorageConfiguration)
    source = source_digest(storage)
    ready = configured(storage)
    snapshot = config.snapshot.model_dump() if ready and config.snapshot.source == source else {}
    return config, snapshot, source, ready


async def release_snapshot(state: ReleaseState):
    async with state.db.session() as session:
        return await snapshot_in_session(session)


async def settings(state: ReleaseState):
    config, _, _, _ = await release_snapshot(state)
    return config.model_dump(include=set(AgentUpdateSettings.model_fields))


async def update(state: ReleaseState, payload):
    async with state.db.session(write=True) as session:
        config = await _system_settings.read_in_session(session, CONFIG_KEY, AgentReleaseSetting)
        config.interval_minutes = payload.interval_minutes
        await _system_settings.write_in_session(session, CONFIG_KEY, config)
    await scan(state)
    return payload.model_dump()


async def status(state: ReleaseState):
    config, snapshot, _, ready = await release_snapshot(state)
    due = snapshot.get("checked_unix", 0) + config.interval_minutes * 60 if snapshot.get("checked_unix") else None
    return {
        "interval_minutes": config.interval_minutes,
        "latest_version": snapshot.get("latest_version"),
        "published_at": snapshot.get("published_at"),
        "checked_at": snapshot.get("checked_at"),
        "last_success_at": snapshot.get("last_success_at"),
        "next_check_at": iso(due),
        "status": snapshot.get("status", "pending") if ready else "unconfigured",
        "checking": bool(ready and state.task and not state.task.done()),
        "error": snapshot.get("error", ""),
    }


async def initialize(state: ReleaseState):
    await scan(state)


async def scan(state: ReleaseState):
    async with state.db.session(write=True) as session:
        await scan_in_session(session)


async def scan_in_session(session):
    config, snapshot, _, ready = await snapshot_in_session(session)
    checked = snapshot.get("checked_unix", 0)
    due = checked + config.interval_minutes * 60
    row = await session.scalar(select(Schedule).where(Schedule.key == "agent.releases"))
    if row is None:
        row = Schedule(key="agent.releases", name="Agent 版本检查", kind="agent.releases")
        session.add(row)
    row.enabled = ready
    row.interval_seconds = config.interval_minutes * 60
    row.next_run_at = (
        (utc_timestamp(datetime.fromtimestamp(due, UTC)) if due > time.time() else utc_now()) if ready else None
    )


async def run_scheduled(state: ReleaseState, payload):
    config, snapshot, _, ready = await release_snapshot(state)
    if not ready:
        await scan(state)
        return {"checked": False, "reason": "storage_unconfigured"}
    if time.time() >= snapshot.get("checked_unix", 0) + config.interval_minutes * 60:
        result = await check(state)
        if result["status"] == "unconfigured":
            return {"checked": False, "reason": "storage_unconfigured"}
        if result["status"] == "error":
            raise TaskFailure("agent_release_check_failed", "Agent 发布版本检查失败，请检查存储设置、签名和网络")
        return {"checked": True, "latest_version": result["latest_version"]}
    return {"checked": False}


async def check(state: ReleaseState):
    _, _, _, ready = await release_snapshot(state)
    if not ready:
        await scan(state)
        return await status(state)
    if state.task is None or state.task.done():
        state.task = asyncio.create_task(perform(state))
        state.task.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
    await asyncio.shield(state.task)
    await scan(state)
    return await status(state)


async def perform(state: ReleaseState):
    _, snapshot, source, ready = await release_snapshot(state)
    if not ready:
        return
    snapshot = dict(snapshot)
    error = ""
    logger.debug("Agent 发布版本检查开始")
    try:
        async with asyncio.timeout(20):
            _, _, manifest = await release(state.storage)
        published = manifest.get("published_at")
        if not isinstance(published, str) or datetime.fromisoformat(published).tzinfo is None:
            raise ValueError("发布时间无效")
        snapshot.update(latest_version=manifest["version"], published_at=published, last_success_at=iso(time.time()))
        logger.debug("Agent 发布版本检查完成：版本={}", manifest["version"])
    except Conflict as exc:
        error = exc.detail
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - 不保存可能含签名链接/凭据的上游异常
        logger.opt(exception=True).error("Agent 发布版本检查失败：异常={}", type(exc).__name__)
        error = "版本检查失败，请检查 S3 设置、发布清单签名及网络"
    async with state.db.session(write=True) as session:
        storage = await _system_settings.read_in_session(session, STORAGE_KEY, StorageConfiguration)
        current = source_digest(storage)
        if source != current:
            logger.debug("Agent 发布版本检查结果已过期，来源配置已变化")
            return
        snapshot.update(
            source=source,
            status="error" if error else "success",
            error=error,
            checked_at=iso(time.time()),
            checked_unix=time.time(),
        )
        config = await _system_settings.read_in_session(session, CONFIG_KEY, AgentReleaseSetting)
        config.snapshot = ReleaseSnapshot.model_validate(snapshot)
        await _system_settings.write_in_session(session, CONFIG_KEY, config)
