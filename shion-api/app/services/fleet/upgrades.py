"""Signed online upgrades; success requires a fresh authenticated target version."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.fleet.releases import ReleaseState
    from app.services.system.storage import StorageState

import asyncio
import re
import time
from functools import partial

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.fleet.clients as _clients_service
import app.services.fleet.releases as _agent_releases
import app.services.system.storage as _system_storage
from app.common.errors import AgentResponseError, Conflict
from app.models import Task
from app.services.fleet.installation import release
from app.services.fleet.maintenance import client_task
from app.services.fleet.transport import AgentRequestNotSent
from app.services.fleet.upgrade_errors import REASONS, STAGES
from app.services.system.tasks import TaskFailure, TaskState, record


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"v?\d+\.\d+\.\d+", value):
        return None
    return tuple(map(int, value.removeprefix("v").split(".")))


async def _latest_upgrade(db: AsyncSession, client_id):
    return await db.scalar(
        select(Task)
        .where(
            Task.lock_key == f"agent.upgrade:{client_id}",
            Task.kind == "agent.upgrade",
        )
        .order_by(Task.created_at.desc(), Task.id.desc())
        .limit(1)
    )


def _confirmation_result(operation, reported_version, observed_at):
    """Return the operation result to store, or None when nothing changes."""
    if (
        operation is None
        or operation.status not in {"failed", "interrupted"}
        or operation.finished_at is None
        or observed_at < operation.finished_at
    ):
        return None
    current, target = version(reported_version), version(operation.payload.get("version"))
    result = dict(operation.result or {})
    previous = result.get("version_confirmation")
    if current is None or target is None or current < target:
        if "version_confirmation" not in result:
            return None
        result.pop("version_confirmation")
        return result
    if isinstance(previous, dict) and previous.get("version") == reported_version:
        return None
    result["version_confirmation"] = {
        "version": reported_version,
        "target_version": operation.payload["version"],
        "confirmed_at": observed_at,
    }
    return result


async def confirm_reported_version(db, client_id, reported_version, observed_at):
    """Record fresh authenticated evidence without rewriting execution history.

    Called inside the machine-info transaction, never from a cached status read.
    Only the latest operation is relevant; a newer attempt supersedes old ones.
    """
    operation = await _latest_upgrade(db, client_id)
    result = _confirmation_result(operation, reported_version, observed_at)
    if operation is not None and result is not None:
        operation.result = result


class UpgradeState:
    def __init__(
        self, db, clients: ClientState, transport, storage: StorageState, releases: ReleaseState, tasks: TaskState
    ):
        self.db, self.clients, self.transport = db, clients, transport
        self.storage, self.releases, self.tasks = storage, releases, tasks
        _clients_service.on_version_report(clients, confirm_reported_version)
        tasks.register(
            "agent.upgrade", partial(run, self), label="Agent 在线更新", timeout=660, **client_task(settle=settle)
        )


async def settle(db, row, status, explicit):
    if status != "succeeded" and not explicit:
        row.error_message = "升级未完成或目标版本未确认，请核对客户端版本与远端日志；不会自动重试"
    return False


async def get_info(state: UpgradeState, client_id):
    row = await _clients_service.get(state.clients, client_id)
    release_status = await _agent_releases.status(state.releases)
    current, latest = version(row.runtime.agent_version), version(release_status["latest_version"])
    async with state.db.session() as session:
        operation = await session.scalar(
            select(Task)
            .where(Task.lock_key == f"agent.upgrade:{client_id}")
            .order_by(Task.created_at.desc(), Task.id.desc())
            .limit(1)
        )
    return {
        "current": row.runtime.agent_version,
        "latest": release_status["latest_version"],
        "available": bool(current and latest and latest > current),
        "online": _clients_service.is_online(state.clients, row),
        "operation": record(operation) if operation else None,
    }


async def enqueue(state: UpgradeState, client_id, expected, actor, log):
    info = await get_info(state, client_id)
    if not info["online"] or not info["available"] or info["latest"] != expected:
        raise Conflict("客户端离线或发布版本已变化，请刷新后重试")
    return await state.tasks.enqueue(
        "agent.upgrade", "request", actor=actor, log=log, payload={"client_id": client_id, "version": expected}
    )


async def run(state: UpgradeState, payload):
    async with _clients_service.operation_lock(state.clients, payload["client_id"]):
        return await perform(state, payload)


async def perform(state: UpgradeState, payload):
    client_id, target = payload["client_id"], payload["version"]
    logger.debug("Agent 升级准备：客户端={}，目标版本={}", client_id, target)
    try:
        async with asyncio.timeout(30):
            options, signed, manifest = await release(state.storage)
    except Conflict:
        raise
    except Exception as exc:
        raise TaskFailure(
            "agent_release_unavailable", "读取或校验 Agent 发布清单失败，请检查存储设置、签名和网络"
        ) from exc
    if manifest["version"] != target:
        raise TaskFailure("agent_release_changed", "发布版本已变化，请刷新版本信息后重新发起升级")
    try:
        info = await state.transport.call(client_id, "GET", "/api/v1/agent/info", timeout=20)
    except Conflict:
        raise
    except Exception as exc:
        raise TaskFailure("agent_preflight_unavailable", "升级预检无法读取 Agent 版本和架构，请检查连接") from exc
    current = version(info.get("agent_version"))
    target_version = version(target)
    arch = info.get("arch")
    if not current or not target_version or target_version <= current or arch not in {"amd64", "arm64"}:
        raise TaskFailure("agent_upgrade_unsupported", "Agent 当前版本、目标版本或架构不支持本次升级")
    key = "/".join(filter(None, [options["config"].prefix, manifest["files"][arch]["key"]]))
    if not key.endswith(f"shion-agent-linux-{arch}-{target}"):
        raise TaskFailure("agent_release_path_mismatch", "发布清单中的安装包路径与目标版本不一致")
    logger.debug(
        "Agent 升级预检完成：客户端={}，当前版本={}，目标版本={}，架构={}",
        client_id,
        ".".join(map(str, current)),
        target,
        arch,
    )
    try:
        body = {
            "manifest": signed,
            "download_url": await _system_storage.download_url(state.storage, options, key),
            "signature_url": await _system_storage.download_url(state.storage, options, key + ".sig"),
            "expires_at": int(time.time()) + 1800,
        }
    except Conflict:
        raise
    except Exception as exc:
        raise TaskFailure("agent_download_link_failed", "升级安装包下载地址生成失败，请检查对象存储配置") from exc
    # Credentials and signed URLs stay in memory and never enter task records.
    try:
        logger.debug("Agent 升级指令发送中：客户端={}，目标版本={}", client_id, target)
        result = await state.transport.call(client_id, "POST", "/api/v1/agent/upgrade", body, stream=True, timeout=360)
    except AgentResponseError as exc:
        raise TaskFailure("agent_upgrade_rejected", f"Agent 拒绝升级指令（HTTP {exc.status}）") from exc
    except AgentRequestNotSent:
        raise
    except (ConnectionError, TimeoutError) as exc:
        logger.opt(exception=True).warning(
            "Agent 升级指令回执未确认，继续等待版本上报：客户端={}，异常={}", client_id, type(exc).__name__
        )
        result = None
    if result and result["failed"]:
        logger.warning("Agent 升级指令被拒绝：客户端={}，目标版本={}", client_id, target)
        detail = "；".join(
            text for text in (STAGES.get(result.get("stage")), REASONS.get(result.get("reason"))) if text
        )
        raise TaskFailure("agent_upgrade_rejected", detail or "Agent 明确拒绝升级指令，请检查远端维护状态和版本")
    deadline = time.monotonic() + 180
    confirmation_failures = 0
    while time.monotonic() < deadline:
        await asyncio.sleep(5)
        try:
            fresh = await state.transport.call(client_id, "GET", "/api/v1/agent/info", timeout=15)
            if version(fresh.get("agent_version")) == version(target):
                await _clients_service.ingest(state.clients, client_id, "system", fresh)
                logger.debug("Agent 升级版本已确认：客户端={}，版本={}", client_id, target)
                return {"version": target, "message": "目标版本已重新接入并确认"}
        except Conflict:
            raise
        except Exception as exc:  # noqa: BLE001 - retry only read-only confirmation
            confirmation_failures += 1
            if confirmation_failures == 1:
                logger.opt(exception=True).warning(
                    "Agent 升级版本查询失败，将继续等待：客户端={}，异常={}", client_id, type(exc).__name__
                )
    logger.warning(
        "Agent 升级版本确认超时：客户端={}，目标版本={}，查询失败次数={}", client_id, target, confirmation_failures
    )
    raise TaskFailure("agent_version_unconfirmed", "180 秒内未收到目标版本的认证上报；请核对远端版本，升级不会自动重试")
