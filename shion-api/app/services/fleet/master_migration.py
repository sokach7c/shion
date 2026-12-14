"""Bounded, authenticated migration of Agent controller URLs."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.xray.service import XrayState

import asyncio
import hashlib
import re
import secrets
from functools import partial

from loguru import logger
from sqlalchemy import select

import app.services.fleet.clients as _clients_service
import app.services.xray.service as _xray_service
from app.common.errors import Conflict
from app.models import Task
from app.services.fleet.maintenance import client_task
from app.services.fleet.transport import MigrationRejected
from app.services.system.access import public_url
from app.services.system.tasks import TaskState

KIND = "agent.master-url"
PATH = "/api/v1/agent/master-url"
REASONS = {
    "upgrade_required": "当前 Agent 版本不支持在线主控地址迁移，请先升级 Agent",
    "cli_override": "Agent 通过命令行参数指定了主控地址，请调整启动参数后迁移",
    "maintenance_busy": "Agent 正在维护，请稍后人工重试",
    "config_unavailable": "Agent 配置文件不可读取，未迁移",
    "migration_conflict": "迁移编号冲突，请人工核对配置",
    "restart_pending": "配置已变化或等待重启，请人工核对",
    "target_unreachable": "Agent 无法访问新主控，请检查地址、证书及防火墙",
    "identity_mismatch": "新地址的主控身份验证失败，未修改配置",
    "config_write_failed": "配置写入失败或已变化，请核对文件后手动恢复",
    "config_sync_failed": "配置已替换，但目录同步失败，请检查磁盘并核对配置后重启",
}


def url_digest(value):
    return hashlib.sha256(value.strip().rstrip("/").encode()).hexdigest()


class MigrationState:
    def __init__(self, db, clients: ClientState, transport, tasks: TaskState, xray: XrayState, *, base_path: str = ""):
        self.db, self.clients, self.transport, self.tasks, self.xray = db, clients, transport, tasks, xray
        self.base_path = base_path
        tasks.register(
            KIND,
            partial(execute, self),
            label="Agent 接入地址迁移",
            timeout=110,
            confirmed=lambda payload, result: result.get("confirmed") is True,
            timeout_result={
                "confirmed": False,
                "error_code": "confirmation_timeout",
                "message": "迁移等待已超时，结果待核对；不会自动重发或回退",
            },
            **client_task(settle=settle),
        )


async def _target_url(state: MigrationState) -> str:
    configured = await public_url(state.db)
    return (
        configured.rstrip("/") + getattr(state, "base_path", "")
        if configured and configured.startswith("https://")
        else ""
    )


async def verify_probe(state: MigrationState, token, target_digest):
    await _clients_service.authenticate(state.clients, token)
    target = await _target_url(state)
    if not target or url_digest(target) != target_digest:
        raise Conflict("接入地址与目标不一致")


async def settle(db, row, status, explicit):
    """迁移结果码与说明来自处理器返回的固定文案。"""
    if status == "succeeded":
        row.error_code = row.error_message = None
    else:
        row.error_code = row.result.get("error_code", row.error_code)
        row.error_message = row.result.get("message", row.error_message)
    return False


async def enqueue(state: MigrationState, cid, actor=None, log=None):
    target = await _target_url(state)
    if not target:
        raise Conflict("请先配置 HTTPS 公共访问地址")
    await _clients_service.get(state.clients, cid)
    task = await state.tasks.enqueue(
        KIND,
        "request" if actor else "system",
        actor=actor,
        log=log,
        payload={"client_id": cid, "target": target, "migration_id": secrets.token_hex(16)},
    )
    state.tasks.launch(task)
    return task


async def execute(state: MigrationState, payload):
    cid, target = payload["client_id"], payload["target"]

    def result(code, message, confirmed=False):
        return {"confirmed": confirmed, "error_code": code, "message": message}

    if target != await _target_url(state):
        return result("target_changed", "接入地址已变化，请重新提交")
    logger.debug("Agent 主控地址迁移预检开始：客户端={}", cid)
    async with _xray_service.lock(state.xray, cid):
        call = state.transport.call
        try:
            before = await call(cid, "GET", PATH, migration=True, timeout=10)
        except MigrationRejected as exc:
            logger.warning("Agent 主控地址迁移预检被拒绝：客户端={}，原因={}", cid, exc.code)
            return result(exc.code, REASONS.get(exc.code, "Agent 拒绝主控地址迁移预检，请核对远端状态"))
        except Exception as exc:
            logger.opt(exception=True).error("Agent 主控地址迁移预检失败：客户端={}，异常={}", cid, type(exc).__name__)
            return result("unreachable_or_unsupported", "Agent 未连接或不支持迁移，请检查 WebSocket 连接及 Agent 版本")
        if not before.get("stored_digest"):
            return result("config_unavailable", REASONS["config_unavailable"])
        if before["stored_digest"] != before.get("digest"):
            return result("restart_pending", "Agent 配置与运行地址不同，请先人工核对或重启；未重复修改")
        if before["digest"] == url_digest(target):
            return result("already_current", "Agent 已使用目标地址，无需重启", True)
        if not isinstance(before.get("boot_id"), str) or not re.fullmatch(r"[a-f0-9]{32}", before["boot_id"]):
            return result("invalid_status", "Agent 返回的进程信息无效，未修改配置")
        try:
            logger.debug("Agent 主控地址迁移指令发送中：客户端={}", cid)
            request = {
                "master_url": target,
                "expected_digest": before["digest"],
                "migration_id": payload["migration_id"],
            }
            for attempt in range(2):
                try:
                    await call(cid, "POST", PATH, request, migration=True, timeout=15)
                    break
                except MigrationRejected as exc:
                    if attempt or exc.code != "config_sync_failed":
                        raise
        except MigrationRejected as exc:
            logger.warning("Agent 主控地址迁移指令被拒绝：客户端={}，原因={}", cid, exc.code)
            return result(exc.code, REASONS.get(exc.code, "Agent 拒绝主控地址迁移指令，请核对远端状态"))
        except Exception as exc:
            logger.opt(exception=True).warning(
                "Agent 主控地址迁移回执未确认，等待重启后查询状态：客户端={}，异常={}", cid, type(exc).__name__
            )
            # Lost replies are ambiguous; never replay the write.
        expected_digest = url_digest(target)
        try:
            async with asyncio.timeout(60):
                while True:
                    await asyncio.sleep(2)
                    try:
                        report = await call(cid, "GET", PATH, migration=True, timeout=5)
                    except (ConnectionError, TimeoutError):
                        continue
                    if not isinstance(report, dict):
                        continue
                    boot = report.get("boot_id")
                    if (
                        report.get("digest") == expected_digest
                        and isinstance(boot, str)
                        and re.fullmatch(r"[a-f0-9]{32}", boot)
                        and boot != before["boot_id"]
                        and report.get("migration_id", payload["migration_id"]) == payload["migration_id"]
                    ):
                        return result("confirmed", "Agent 已重启并通过新地址重新认证", True)
        except TimeoutError:
            pass
        logger.warning("Agent 主控地址迁移等待确认超时：客户端={}", cid)
        return result(
            "confirmation_pending",
            "迁移结果待核对；未自动回退或重发。可检查任务、Agent 配置或使用 --set-master-url 手工恢复",
        )


async def status(state: MigrationState, cid):
    target = await _target_url(state)
    client = await _clients_service.get(state.clients, cid)
    can_migrate = bool(target and client.enabled)
    async with state.db.session() as s:
        row = await s.scalar(
            select(Task).where(Task.kind == KIND, Task.lock_key == f"{KIND}:{cid}").order_by(Task.id.desc()).limit(1)
        )
        detail = dict(row.result or {}) if row else {}
        if row and not detail.get("message") and row.error_message:
            detail["message"] = row.error_message
        if not client.enabled:
            detail = {"message": "客户端已停用，不能迁移地址"}
        return {
            "target": target,
            "can_migrate": can_migrate,
            "task_id": row.id if row else None,
            "status": row.status if row else "unconfigured" if not target else "idle",
            "result": detail,
            "manual_command": "shion-agent --config /etc/shion-agent/config.yml --set-master-url <新的主控接入地址>",
        }
