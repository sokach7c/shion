"""One-shot commands, receipts, diagnostics and explicit authorization reconciliation."""

from __future__ import annotations

import asyncio
import json
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from loguru import logger

import app.services.fleet.clients as _clients_service
from app.common.errors import Conflict, Invalid
from app.models import XrayPublication
from app.models.base import new_uuid
from app.services.system.tasks import TaskFailure
from app.services.xray import queries
from app.services.xray.policies import LEDGER_ERRORS, LEDGER_RECOVERY_HINT, TERMINAL_SYNC_ERRORS

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


async def settle_control(db, row, status, explicit):
    if status != "succeeded" and not explicit:
        row.error_message = "Xray 操作未确认，请刷新状态并检查远端；不会自动重试"
        if row.payload.get("action") == "sync":
            # force_authorization_sync 只返回代码内固定文案，不含远端响应或异常正文。
            row.error_code = row.result.get("error_code", row.error_code)
            row.error_message = row.result.get("message", "强制同步未确认，请刷新状态并核对授权、账本及 Agent 连接")
    return False


def command_response(command, receipt, result, runtime=None):
    """No awaits: complete a waiting command even while its caller holds the operation lock."""
    if isinstance(receipt, dict):
        result["acknowledged_receipt"] = receipt.get("id")
        if command and receipt.get("id") == command["id"] and not command["future"].done():
            value = receipt.get("success") is True
            if command["action"] in {"start", "stop", "restart"}:
                value = (value, runtime)
            elif value and command["action"] in {"logs", "operation", "retire"}:
                value = receipt.get("result")
            command["future"].set_result(value)
    if command and not command["sent"]:
        command["sent"] = True
        result["command"] = {
            "id": command["id"],
            "action": command["action"],
            "publication": command.get("publication"),
            **command.get("diagnostic", {}),
        }
    return result


async def force_authorization_sync(state: XrayState, cid):
    """Explicit reconciliation, never a bypass of grants or ledger recovery.

    The existing xray.control task lock prevents competing maintenance. Only
    this worker and the authenticated exchange may ignore that task's lock;
    the per-client operation lock still serializes every RPC/config mutation.
    """
    from app.services.xray import service as operations

    started = time.monotonic()
    requested_at = datetime.now(UTC)
    terminal = {}
    state.manual_syncs.add(cid)
    try:
        async with asyncio.timeout(75):
            while True:
                client = await _clients_service.get(state.clients, cid)
                if not client.enabled or not _clients_service.is_online(state.clients, client):
                    return {
                        "confirmed": False,
                        "error_code": "agent_offline",
                        "message": "Agent 已离线，请恢复连接后重新强制同步",
                    }
                if cid in state.transport.peers or (client.agent_address and client.connection_mode != "websocket"):
                    await operations.sync(state, cid, manual=True)
                terminal = max(
                    (
                        value
                        for (client_id, _), value in state.failures.entries.items()
                        if client_id == cid
                        and value.get("last_seen", 0) >= started
                        and value["code"] in TERMINAL_SYNC_ERRORS
                    ),
                    key=lambda value: value["last_seen"],
                    default={},
                )
                if terminal:
                    break
                # HTTP without a callback uses the next existing authenticated
                # exchange. A heartbeat or a sent grant is not confirmation.
                seen, runtime = state.observed.get(cid, (0, None))
                async with state.db.session() as session:
                    auth = await state.authorization.provider.receipt(session, cid)
                    publication = await queries.latest(session, XrayPublication, cid)
                    report = auth.report
                    reported_at = report.get("reported_at")
                    recent = bool(reported_at and datetime.fromisoformat(reported_at) >= requested_at)
                    idle = bool(runtime and (runtime.get("stopped") is True or publication is None))
                    confirmed = bool(
                        recent
                        and not report.get("error")
                        and not report.get("recovery_pending")
                        and state.sync_success.get(cid, 0) >= started
                        and (idle or report.get("applied_revision") == auth.revision)
                    )
                if (
                    confirmed
                    and runtime
                    and seen >= started
                    and time.monotonic() - seen < 35
                    and runtime.get("offline_protection") is False
                ):
                    if (
                        not idle
                        and publication
                        and publication.status != "unknown"
                        and operations.resumable_publication(publication)
                        and runtime.get("desired_revision") != publication.id
                    ):
                        await asyncio.sleep(2)
                        continue
                    if runtime.get("error"):
                        return {
                            "confirmed": False,
                            "authorization_confirmed": True,
                            "error_code": "configuration_not_applied",
                            "message": f"授权已确认，但配置应用仍失败：{runtime['error']}",
                        }
                    message = (
                        "授权已确认；内核保持手动停止，可按需点击启动"
                        if runtime.get("stopped")
                        else "授权同步完成，内核已恢复运行"
                        if runtime.get("running")
                        else "授权已确认；尚无可运行配置，请保存并发布配置"
                    )
                    return {
                        "confirmed": True,
                        "running": bool(runtime.get("running")),
                        "stopped": bool(runtime.get("stopped")),
                        "message": message,
                    }
                await asyncio.sleep(2)
    except TimeoutError:
        pass
    finally:
        state.manual_syncs.discard(cid)
    failures = [
        value
        for (client_id, _), value in state.failures.entries.items()
        if client_id == cid and value.get("last_seen", 0) >= started
    ]
    failure = terminal or max(failures, key=lambda value: value["last_seen"], default={})
    code = failure.get("code", "sync_unconfirmed")
    if code in {
        "ledger_generation_changed",
        "ledger_generation_retired",
        "ledger_sequence_rollback",
        "ledger_recovery_ack_mismatch",
        "ledger_recovery_storage_error",
        "ledger_recovery_limit",
        "ledger_recovery_history_limit",
    }:
        message = "账本校验未通过，自动恢复未完成；请核对配套 Agent 版本、账本状态与主控日志"
    elif failure:
        message = "授权同步未通过，请核对 Agent 连接、授权与账本状态后重试"
    else:
        message = "75 秒内未收到有效授权与运行状态确认，请刷新核对；后台自动同步仍会继续"
    if failure and failure.get("detail"):
        message = failure["detail"]
    if code in LEDGER_ERRORS:
        message = f"{LEDGER_ERRORS[code]}。{LEDGER_RECOVERY_HINT}"
    return {"confirmed": False, "error_code": code, "message": message}


async def logs(state: XrayState, cid, service, lines=500, action="", name=""):
    """读取或清理 Agent / Xray 日志；正文不持久化，清理请求失败不自动重放。"""
    from app.services.xray import service as operations

    row = await _clients_service.get(state.clients, cid)
    if not _clients_service.is_online(state.clients, row):
        raise Conflict("客户端离线，无法读取日志")
    try:
        async with operations.lock(state, cid):
            if row.agent_address or cid in state.transport.peers:
                result = await state.transport.call(
                    cid,
                    "POST" if action else "GET",
                    ("/api/v1/logs/files/cleanup" if action else "/api/v1/logs/files")
                    if service == "files"
                    else "/api/v1/logs",
                    {"action": action, "name": name} if action else None,
                    query={"service": service, "lines": lines},
                    timeout=20,
                )
            else:
                result = await _await_command(
                    state,
                    cid,
                    "logs",
                    25,
                    diagnostic={"service": service, "lines": lines, "operation": action, "name": name},
                )
            if not isinstance(result, dict) or len(json.dumps(result).encode()) > 2 * 1024 * 1024:
                raise ValueError("invalid diagnostic result")
            return result
    except Conflict:
        raise
    except Exception as exc:
        logger.opt(exception=True).warning(
            "Xray 日志请求失败：客户端={}，服务={}，动作={}，异常={}",
            cid,
            service,
            action or "read",
            type(exc).__name__,
        )
        raise Conflict(
            "日志请求未完成，请检查连接；清理操作不会自动重放",
            code="xray_logs_failed",
        ) from None


async def request_control(state: XrayState, cid, action, actor, log):
    """登记 Xray 启停 / 强制同步任务，返回任务 ID；由调用方启动执行。"""
    from app.services.xray import service as operations

    client = await _clients_service.get(state.clients, cid)
    if not _clients_service.is_online(state.clients, client):
        raise Conflict("客户端不在线", code="agent_offline")
    payload = {"client_id": cid, "action": action}
    if action == "sync":
        # Enqueue immediately; the worker waits on the operation lock. Do not
        # hold this HTTP request behind a slow in-flight Agent RPC.
        return await state.tasks.enqueue("xray.control", "request", actor=actor, log=log, payload=payload)
    async with operations.lock(state, cid):
        return await state.tasks.enqueue("xray.control", "request", actor=actor, log=log, payload=payload)


async def control(state: XrayState, payload):
    from app.services.xray import service as operations

    cid, action = payload["client_id"], payload["action"]
    logger.debug("Xray 控制开始：客户端={}，动作={}", cid, action)
    if action == "sync":
        result = await force_authorization_sync(state, cid)
        logger.log(
            "DEBUG" if result.get("confirmed") else "WARNING",
            "Xray 授权同步结束：客户端={}，已确认={}，错误码={}",
            cid,
            result.get("confirmed") is True,
            result.get("error_code", "none"),
        )
        return result
    async with operations.lock(state, cid):
        # Never replay start/stop/restart after an ambiguous transport failure.
        client = await _clients_service.get(state.clients, cid)
        if client.agent_address or cid in state.transport.peers:
            try:
                await state.transport.call(cid, "POST", f"/api/v1/xray/{action}", timeout=60)
            except Exception as exc:
                raise TaskFailure(
                    "xray_command_unconfirmed", "Xray 控制指令未收到确认，请核对远端状态；不会自动重发"
                ) from exc
            logger.debug("Xray 控制指令已回执，正在核对状态：客户端={}，动作={}", cid, action)
            try:
                snapshot = await operations.observe(
                    state, cid, await state.transport.call(cid, "GET", "/api/v1/xray", timeout=15)
                )
            except Exception as exc:
                raise TaskFailure(
                    "xray_state_unavailable", "Xray 指令已回执，但读取运行状态失败；请核对远端结果"
                ) from exc
        else:
            try:
                accepted, runtime = await _await_command(state, cid, action, 65)
            except TimeoutError as exc:
                raise TaskFailure(
                    "xray_command_timeout", "65 秒内未收到 Xray 控制回执，请核对远端状态；不会自动重发"
                ) from exc
            if not accepted:
                raise TaskFailure("xray_command_rejected", "Agent 明确拒绝 Xray 控制指令，请检查远端状态")
            logger.debug("Xray 控制指令已回执，正在核对状态：客户端={}，动作={}", cid, action)
            try:
                snapshot = await operations.observe(state, cid, runtime)
            except (ValueError, Invalid) as exc:
                raise TaskFailure("xray_state_unavailable", "Xray 指令已回执，但尚无可验证的运行状态") from exc
        if error := snapshot.get("error"):
            raise TaskFailure(snapshot.get("error_code") or "xray_state_unconfirmed", error)
        if snapshot["running"] != (action != "stop") or snapshot.get("sync_status") == "recovery_failed":
            raise TaskFailure("xray_state_unconfirmed", "Xray 控制后的运行状态与目标不一致，或授权恢复失败；请核对远端")
        logger.debug("Xray 控制状态已确认：客户端={}，动作={}，运行中={}", cid, action, snapshot["running"])
        return {"message": "Xray 状态已确认", "running": snapshot["running"]}


async def send_managed(state: XrayState, cid, payload, timeout=360):
    """Keep long Agent work independent from transport and valid lease confirmation."""
    from app.services.xray import service as operations

    kind = payload.get("kind")
    params = payload.get("payload", {})
    if kind not in {"geodata", "certificate", "certificate_receipt", "fake_site", "warp", "source_ips", "tool"}:
        raise Invalid("此托管能力尚未开放", code="managed_kind_unavailable")
    receipt = None
    if kind == "certificate":
        receipt = {"kind": "certificate_receipt", "payload": {"id": params.get("id")}}
    elif kind in {"warp", "fake_site"} and params.get("action") not in {"status", "receipt"}:
        receipt_payload = {"id": params.get("id"), "action": "receipt"}
        if kind == "fake_site":
            receipt_payload["instance_id"] = params.get("instance_id")
        receipt = {"kind": kind, "payload": receipt_payload}
    deadline = time.monotonic() + timeout
    result = await operations._managed_once(state, cid, payload, timeout=min(timeout, 25))
    while isinstance(result, dict) and result.get("status") in {"running", "preparing"} and receipt:
        remaining = deadline - time.monotonic()
        if remaining <= 5:
            raise TimeoutError("managed operation receipt pending")
        await asyncio.sleep(min(2, remaining))
        remaining = deadline - time.monotonic()
        if remaining <= 5:
            raise TimeoutError("managed operation receipt pending")
        result = await operations._managed_once(state, cid, receipt, timeout=min(25, remaining))
    return result


async def _managed_once(state: XrayState, cid, payload, timeout: float = 25):
    """Caller holds the shared client lock. Commands are sent only once."""
    client = await _clients_service.get(state.clients, cid)
    if cid in state.transport.peers or (client.agent_address and client.connection_mode != "websocket"):
        return await state.transport.call(
            cid, "POST", f"/api/v1/operations/{payload['kind']}", payload["payload"], timeout=timeout
        )
    if not _clients_service.is_online(state.clients, client):
        raise Conflict("客户端不在线", code="agent_offline")
    result = await _await_command(state, cid, "operation", timeout, diagnostic={"payload": payload})
    if not isinstance(result, dict):
        raise Conflict("Agent 未确认操作结果", code="agent_unconfirmed")
    return result


async def _await_command(state: XrayState, cid, action, timeout: float, **fields):
    """Queue one command for the next Agent sync and wait for its receipt; never resent."""
    command = {
        "id": new_uuid(),
        "action": action,
        "sent": False,
        **fields,
        "future": asyncio.get_running_loop().create_future(),
    }
    state.commands[cid] = command
    try:
        return await asyncio.wait_for(command["future"], timeout)
    finally:
        state.commands.pop(cid, None)
