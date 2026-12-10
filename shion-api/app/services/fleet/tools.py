"""Controller-dispatched shell tool execution service."""

from __future__ import annotations

from typing import Any

import httpx
from pydantic import ValidationError
from sqlalchemy import delete as sql_delete
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import AgentResponseError, Conflict, Invalid, NotFound, ServiceError
from app.core.database import Database
from app.models.base import new_id, utc_now
from app.models.tools import ClientToolExecution
from app.schemas.tools import ToolRunRequest, ToolStructuredResult
from app.services.fleet import clients as client_service
from app.services.fleet.clients import ClientState
from app.services.fleet.tool_registry import LoadedTool, ToolRegistry
from app.services.xray import service as xray_service
from app.services.xray.service import XrayState

MAX_EXECUTIONS_PER_CLIENT = 50
UPGRADE_MESSAGE = "当前 Agent 版本不支持实用工具，请先升级 Agent"
OFFLINE_MESSAGE = "客户端当前离线"
TERMINAL_STATUSES = {"succeeded", "failed", "timed_out", "cancelled", "unknown"}


class ToolState:
    def __init__(
        self,
        db: Database,
        clients: ClientState,
        xray: XrayState,
        registry: ToolRegistry | None = None,
    ):
        self.db = db
        self.clients = clients
        self.xray = xray
        self.registry = registry or ToolRegistry()
        clients.delete_in_session.append(delete_client_records)


async def delete_client_records(session: AsyncSession, client_id: str) -> None:
    await session.execute(sql_delete(ClientToolExecution).where(ClientToolExecution.client_id == client_id))


def _serialize_tool(tool: LoadedTool) -> dict[str, Any]:
    m = tool.manifest
    return {
        "id": m.id,
        "name": m.name,
        "category": m.category,
        "category_label": m.category_label,
        "description": m.description,
        "mode": m.mode,
        "risk": m.risk,
        "exclusive": m.exclusive,
        "timeout_seconds": m.timeout_seconds,
        "os": list(m.os),
        "has_inspect": tool.inspect_script is not None,
        "inspect_script_preview": tool.inspect_script.content if tool.inspect_script else "",
        "actions": [
            {
                "id": a.id,
                "label": a.label,
                "interpreter": a.interpreter,
                "variant": a.variant,
                "confirm": a.confirm,
                "script_sha256": tool.action_scripts[a.id].sha256,
                "script_preview": tool.action_scripts[a.id].content,
                "params": [p.model_dump() for p in a.params],
            }
            for a in m.actions
        ],
    }


def list_catalog(state: ToolState) -> dict[str, Any]:
    return {"items": [_serialize_tool(tool) for tool in state.registry.list_tools()]}


def _parse_structured_result(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    try:
        return ToolStructuredResult.model_validate(raw).model_dump()
    except ValidationError:
        return None


def _slice_utf8(text: str, byte_offset: int) -> tuple[str, int]:
    raw = text.encode("utf-8")
    total = len(raw)
    if byte_offset <= 0:
        return text, total
    if byte_offset >= total:
        return "", total
    return raw[byte_offset:].decode("utf-8", errors="ignore"), total


def _execution_view(row: ClientToolExecution, *, log_offset: int = 0) -> dict[str, Any]:
    delta, next_offset = _slice_utf8(row.output or "", log_offset)
    return {
        "id": row.id,
        "client_id": row.client_id,
        "tool_id": row.tool_id,
        "action": row.action,
        "status": row.status,
        "actor": row.actor,
        "script_sha256": row.script_sha256,
        "params": row.params or {},
        "exit_code": row.exit_code,
        "duration_ms": row.duration_ms,
        "output": delta,
        "next_offset": next_offset,
        "truncated": row.truncated,
        "result": row.result,
        "error_message": row.error_message,
        "created_at": row.created_at,
        "finished_at": row.finished_at,
    }


async def _call_agent(
    state: ToolState, client_id: str, payload: dict[str, Any], *, timeout: int = 25
) -> dict[str, Any]:
    async with client_service.operation_lock(state.clients, client_id):
        result = await xray_service.send_managed(
            state.xray, client_id, {"kind": "tool", "payload": payload}, timeout=timeout
        )
    if not isinstance(result, dict):
        raise Conflict("Agent 未返回有效的工具响应", code="agent_unconfirmed")
    return result


def _map_agent_error(error: AgentResponseError) -> ServiceError:
    if error.status == 404:
        return ServiceError(UPGRADE_MESSAGE, status_code=409, code="agent_upgrade_required")
    if error.status == 409:
        return Conflict("客户端正在执行其他维护任务，请稍后重试", code="agent_maintenance_busy")
    return ServiceError(
        error.detail or str(error),
        status_code=error.status if error.status in {400, 409, 500} else 502,
        code="agent_tool_failed",
    )


async def inspect_tool(state: ToolState, client_id: str, tool_id: str) -> dict[str, Any]:
    tool = state.registry.get(tool_id)
    if tool.inspect_script is None:
        raise Invalid("该工具不提供状态探测")
    client = await client_service.get(state.clients, client_id)
    if not client_service.is_online(state.clients, client):
        return {
            "online": False,
            "supported_by_agent": True,
            "tool_id": tool_id,
            "status": "offline",
            "error": OFFLINE_MESSAGE,
        }
    try:
        res = await _call_agent(
            state,
            client_id,
            {
                "action": "inspect",
                "tool_id": tool_id,
                "interpreter": tool.inspect_script.interpreter,
                "script": tool.inspect_script.content,
                "sha256": tool.inspect_script.sha256,
                "timeout_seconds": 15,
            },
            timeout=20,
        )
    except AgentResponseError as error:
        if error.status == 404:
            return {
                "online": True,
                "supported_by_agent": False,
                "tool_id": tool_id,
                "status": "unsupported",
                "error": UPGRADE_MESSAGE,
                "error_code": "agent_upgrade_required",
            }
        raise _map_agent_error(error) from None
    except (ConnectionError, TimeoutError, httpx.TransportError):
        return {
            "online": False,
            "supported_by_agent": True,
            "tool_id": tool_id,
            "status": "offline",
            "error": OFFLINE_MESSAGE,
        }

    return {
        "online": True,
        "supported_by_agent": True,
        "tool_id": tool_id,
        "status": str(res.get("status") or "failed"),
        "exit_code": res.get("exit_code"),
        "output": str(res.get("output") or ""),
        "truncated": bool(res.get("truncated")),
        "duration_ms": int(res.get("duration_ms") or 0),
        "result": _parse_structured_result(res.get("result")),
        "error": str(res.get("error") or ""),
        "error_code": str(res.get("error_code") or ""),
    }


async def run_tool(
    state: ToolState,
    client_id: str,
    tool_id: str,
    payload: ToolRunRequest,
    *,
    actor: str = "",
) -> dict[str, Any]:
    tool = state.registry.get(tool_id)
    action, script = state.registry.get_action(tool, payload.action)
    normalized_params, env = state.registry.validate_params(action, payload.params)

    client = await client_service.get(state.clients, client_id)
    if not client.enabled:
        raise Conflict("客户端已停用接入")
    if not client_service.is_online(state.clients, client):
        raise Conflict(OFFLINE_MESSAGE, code="agent_offline")

    exec_id = new_id()
    try:
        res = await _call_agent(
            state,
            client_id,
            {
                "id": exec_id,
                "action": "run",
                "tool_id": tool.manifest.id,
                "interpreter": script.interpreter,
                "script": script.content,
                "sha256": script.sha256,
                "env": env,
                "timeout_seconds": tool.manifest.timeout_seconds,
                "exclusive": tool.manifest.exclusive,
            },
            timeout=20,
        )
    except AgentResponseError as error:
        raise _map_agent_error(error) from None
    except (ConnectionError, TimeoutError, httpx.TransportError):
        raise Conflict("Agent 未响应，无法启动工具执行", code="agent_unreachable") from None

    if res.get("error_code") == "tools_disabled":
        raise Conflict("该客户端已在配置中禁用实用工具执行", code="tools_disabled")

    status = str(res.get("status") or "running")
    if status not in TERMINAL_STATUSES and status != "running":
        status = "unknown"

    async with state.db.session(write=True, lock_key=f"client:{client_id}") as session:
        row = ClientToolExecution(
            id=exec_id,
            client_id=client_id,
            tool_id=tool.manifest.id,
            action=action.id,
            status=status,
            actor=actor,
            script_sha256=script.sha256,
            params=normalized_params,
            exit_code=res.get("exit_code"),
            duration_ms=int(res.get("duration_ms") or 0),
            output=str(res.get("output") or ""),
            truncated=bool(res.get("truncated")),
            result=_parse_structured_result(res.get("result")),
            error_message=str(res.get("error") or ""),
            finished_at=utc_now() if status in TERMINAL_STATUSES else None,
        )
        session.add(row)
        await session.flush()
        # Keep the latest MAX_EXECUTIONS_PER_CLIENT rows per client.
        stale_ids = list(
            await session.scalars(
                select(ClientToolExecution.id)
                .where(ClientToolExecution.client_id == client_id)
                .order_by(ClientToolExecution.id.desc())
                .offset(MAX_EXECUTIONS_PER_CLIENT)
            )
        )
        if stale_ids:
            await session.execute(sql_delete(ClientToolExecution).where(ClientToolExecution.id.in_(stale_ids)))
        return _execution_view(row)


async def list_executions(
    state: ToolState,
    client_id: str,
    *,
    tool_id: str | None = None,
    limit: int = 20,
) -> dict[str, Any]:
    await client_service.get(state.clients, client_id)
    stmt = (
        select(ClientToolExecution)
        .where(ClientToolExecution.client_id == client_id)
        .order_by(ClientToolExecution.id.desc())
        .limit(max(1, min(limit, MAX_EXECUTIONS_PER_CLIENT)))
    )
    if tool_id:
        state.registry.get(tool_id)
        stmt = stmt.where(ClientToolExecution.tool_id == tool_id)
    async with state.db.session() as session:
        rows = list(await session.scalars(stmt))
    return {"items": [_execution_view(row) for row in rows]}


async def get_execution(
    state: ToolState,
    client_id: str,
    execution_id: str,
    *,
    log_offset: int = 0,
) -> dict[str, Any]:
    await client_service.get(state.clients, client_id)
    async with state.db.session() as session:
        row = await session.get(ClientToolExecution, execution_id)
        if row is None or row.client_id != client_id:
            raise NotFound("执行记录不存在")
        if row.status != "running":
            return _execution_view(row, log_offset=log_offset)
        current_bytes = len((row.output or "").encode("utf-8"))

    # Execution is still running: query live incremental state from Agent.
    try:
        res = await _call_agent(
            state,
            client_id,
            {"id": execution_id, "action": "status", "log_offset": current_bytes},
            timeout=15,
        )
    except (AgentResponseError, ConnectionError, TimeoutError, httpx.TransportError):
        async with state.db.session() as session:
            row = await session.get(ClientToolExecution, execution_id)
            if row is None or row.client_id != client_id:
                raise NotFound("执行记录不存在") from None
            return _execution_view(row, log_offset=log_offset)

    return await _merge_agent_status(
        state, client_id, execution_id, res, log_offset=log_offset, expected_offset=current_bytes
    )


async def cancel_execution(state: ToolState, client_id: str, execution_id: str) -> dict[str, Any]:
    await client_service.get(state.clients, client_id)
    async with state.db.session() as session:
        row = await session.get(ClientToolExecution, execution_id)
        if row is None or row.client_id != client_id:
            raise NotFound("执行记录不存在")
        if row.status != "running":
            return _execution_view(row)

    try:
        res = await _call_agent(
            state,
            client_id,
            {"id": execution_id, "action": "cancel"},
            timeout=15,
        )
    except AgentResponseError as error:
        raise _map_agent_error(error) from None
    except (ConnectionError, TimeoutError, httpx.TransportError):
        raise Conflict("Agent 未响应，无法确认取消结果", code="agent_unreachable") from None

    return await _merge_agent_status(state, client_id, execution_id, res, replace_output=True)


async def _merge_agent_status(
    state: ToolState,
    client_id: str,
    execution_id: str,
    res: dict[str, Any],
    *,
    log_offset: int = 0,
    replace_output: bool = False,
    expected_offset: int | None = None,
) -> dict[str, Any]:
    next_status = str(res.get("status") or "unknown")
    if next_status not in TERMINAL_STATUSES and next_status != "running":
        next_status = "unknown"
    chunk = str(res.get("output") or "")
    async with state.db.session(write=True, lock_key=f"client:{client_id}") as session:
        row = await session.get(ClientToolExecution, execution_id)
        if row is None or row.client_id != client_id:
            raise NotFound("执行记录不存在")
        if row.status != "running":
            return _execution_view(row, log_offset=log_offset)
        if replace_output:
            if chunk:
                row.output = chunk
        elif chunk:
            current_bytes = len((row.output or "").encode("utf-8"))
            if expected_offset is None or current_bytes == expected_offset:
                row.output = (row.output or "") + chunk
            elif current_bytes > expected_offset:
                chunk_bytes = chunk.encode("utf-8")
                skip = current_bytes - expected_offset
                if len(chunk_bytes) > skip:
                    row.output = (row.output or "") + chunk_bytes[skip:].decode("utf-8", errors="replace")
        row.truncated = row.truncated or bool(res.get("truncated"))
        if res.get("duration_ms") is not None:
            row.duration_ms = int(res["duration_ms"])
        if res.get("exit_code") is not None:
            row.exit_code = int(res["exit_code"])
        parsed_result = _parse_structured_result(res.get("result"))
        if parsed_result is not None:
            row.result = parsed_result
        if res.get("error"):
            row.error_message = str(res["error"])
        row.status = next_status
        if next_status in TERMINAL_STATUSES and row.finished_at is None:
            row.finished_at = utc_now()
        return _execution_view(row, log_offset=log_offset)
