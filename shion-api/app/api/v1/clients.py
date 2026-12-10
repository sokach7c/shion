from __future__ import annotations

import asyncio
import binascii
import shlex
from typing import Literal

from cryptography.exceptions import InvalidTag
from fastapi import APIRouter, Depends, Query, Request, WebSocket
from fastapi.responses import JSONResponse, Response

import app.services.fleet.clients as _clients_service
import app.services.fleet.upgrades as _agent_upgrades
import app.services.xray.service as _xray_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import (
    Admin,
    AgentUpgradeStateDep,
    BootstrapSlotsDep,
    ClientsStateDep,
    OriginDep,
    StorageStateDep,
    TasksDep,
    TransportDep,
    XrayStateDep,
    require_admin,
)
from app.common.errors import ServiceError
from app.schemas import clients as dto
from app.schemas.clients import (
    AgentUpgradeRequest,
    ClientCreate,
    ClientFlags,
    ClientUpdate,
    LogAction,
    MachineBindingRequest,
)
from app.schemas.ids import ID
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse
from app.services.fleet import installation as agent_installation

router = APIRouter(tags=["clients"], route_class=AuditedRoute, dependencies=[Depends(require_admin)])
remote_router = APIRouter(prefix="/remote")


@router.get("/clients", response_model=ApiResponse[list[dto.ClientRecord]])
async def list_clients(clients: ClientsStateDep):
    return ok(await _clients_service.list_items(clients))


@router.post("/clients", status_code=201, response_model=ApiResponse[dto.ClientRecord])
async def create_client(clients: ClientsStateDep, payload: ClientCreate):
    return ok(await _clients_service.save(clients, payload))


@router.get("/clients/{client_id}", response_model=ApiResponse[dto.ClientRecord])
async def get_client(service: ClientsStateDep, client_id: ID):
    return ok(_clients_service.public(service, await _clients_service.get(service, client_id)))


@router.put("/clients/{client_id}", response_model=ApiResponse[dto.ClientRecord])
async def update_client(clients: ClientsStateDep, client_id: ID, payload: ClientUpdate):
    return ok(await _clients_service.save(clients, payload, client_id))


@router.patch("/clients/{client_id}", response_model=ApiResponse[dto.ClientRecord])
async def flags(clients: ClientsStateDep, client_id: ID, payload: ClientFlags):
    return ok(await _clients_service.flags(clients, client_id, payload))


@router.delete("/clients/{client_id}", response_model=ApiResponse[None])
async def remove(clients: ClientsStateDep, client_id: ID):
    await _clients_service.remove(clients, client_id)
    return ok(None)


@router.post("/clients/{client_id}/refresh", response_model=ApiResponse[dto.ClientRecord])
async def refresh(transport: TransportDep, client_id: ID):
    try:
        return ok(await transport.refresh(client_id))
    except (ConnectionError, TimeoutError):
        raise ServiceError("Agent 未连接或未响应，请检查接入状态", status_code=409, code="agent_unavailable") from None


@router.post("/clients/{client_id}/installation", response_model=ApiResponse[dto.InstallationCommand])
async def installation(clients: ClientsStateDep, storage: StorageStateDep, client_id: ID, public_origin: OriginDep):
    return ok(await agent_installation.installation(clients, storage, client_id, public_origin))


@router.post("/clients/{client_id}/uninstallation", response_model=ApiResponse[dto.UninstallationCommand])
async def uninstall(clients: ClientsStateDep, client_id: ID, public_origin: OriginDep):
    await _clients_service.get(clients, client_id)
    url = public_origin + agent_installation.SCRIPT_PATH
    return ok({"command": f"curl -fsSL {shlex.quote(url)} | bash -s -- -U"})


@remote_router.get("/agent.sh")
async def script(public_origin: OriginDep):
    return Response(
        agent_installation.script(public_origin),
        media_type="text/x-shellscript",
    )


@remote_router.get("/installation")
async def bootstrap(
    bootstrap_slots: BootstrapSlotsDep,
    clients: ClientsStateDep,
    transport: TransportDep,
    storage: StorageStateDep,
    request: Request,
    public_origin: OriginDep,
    arch: Literal["amd64", "arm64"] = Query(...),
    format: Literal["json", "shell"] = Query("json"),
):
    authorization = request.headers.get("authorization", "")
    if not authorization.startswith("Bearer "):
        raise ServiceError("缺少接入凭据", status_code=401, code="agent_credentials_required")
    async with bootstrap_slots:
        async with asyncio.timeout(30):
            result = await agent_installation.bootstrap(
                clients, storage, transport.public_key, authorization[7:], public_origin, arch
            )
    if format == "shell":
        return Response(agent_installation.shell_bootstrap(result), media_type="text/plain")
    return JSONResponse(result)


@remote_router.websocket("/ws")
async def websocket(transport: TransportDep, socket: WebSocket):
    await transport.websocket(socket)


async def _handle_remote_report(transport: TransportDep, request: Request, kind: str) -> Response:
    try:
        data, headers = await transport.report(request, kind)
    except (ValueError, KeyError, InvalidTag, binascii.Error):
        raise ServiceError("上报格式或加密校验失败", status_code=400, code="invalid_agent_report") from None
    except TimeoutError:
        raise ServiceError("上报超时", status_code=408, code="agent_report_timeout") from None
    return Response(data, headers=headers, media_type="application/octet-stream")


@remote_router.post("/heartbeat")
async def report(transport: TransportDep, request: Request):
    return await _handle_remote_report(transport, request, "heartbeat")


@remote_router.post("/disconnect")
async def disconnect_push(transport: TransportDep, request: Request):
    return await _handle_remote_report(transport, request, "disconnect")


@router.get("/clients/{client_id}/agent-upgrade", response_model=ApiResponse[dto.AgentUpgradeInfo])
async def upgrade_info(agent_upgrades: AgentUpgradeStateDep, client_id: ID):
    return ok(await _agent_upgrades.get_info(agent_upgrades, client_id))


@router.post("/clients/{client_id}/agent-upgrade", status_code=202, response_model=ApiResponse[TaskCreated])
async def upgrade_agent(
    agent_upgrades: AgentUpgradeStateDep,
    tasks: TasksDep,
    client_id: ID,
    payload: AgentUpgradeRequest,
    request: Request,
    claims: Admin,
):
    task_id = await _agent_upgrades.enqueue(
        agent_upgrades, client_id, payload.version, claims["sub"], request.state.log_id
    )
    tasks.launch(task_id)
    return ok({"task_id": task_id})


@router.get("/clients/{client_id}/logs", response_model=ApiResponse[dto.AgentLogs])
async def logs(
    xray: XrayStateDep,
    client_id: ID,
    service: Literal["agent", "xray-error", "xray-access", "xray"] = "agent",
    lines: int = Query(500, ge=1, le=2000),
):
    return ok(await _xray_service.logs(xray, client_id, service, lines))


@router.get("/clients/{client_id}/logs/files", response_model=ApiResponse[dto.AgentLogFiles])
async def log_files(xray: XrayStateDep, client_id: ID):
    return ok(await _xray_service.logs(xray, client_id, "files"))


@router.post(
    "/clients/{client_id}/logs/files/cleanup",
    response_model=ApiResponse[dto.AgentLogCleanup],
    response_model_exclude_unset=True,
)
async def clear_logs(xray: XrayStateDep, client_id: ID, payload: LogAction):
    return ok(await _xray_service.logs(xray, client_id, "files", action=payload.action, name=payload.name))


@router.post("/clients/{client_id}/token/rotate", response_model=ApiResponse[dto.ClientRecord])
async def rotate_token(clients: ClientsStateDep, client_id: ID):
    return ok(await _clients_service.rotate_token(clients, client_id))


@router.post("/clients/{client_id}/machine/unbind", response_model=ApiResponse[dto.ClientRecord])
async def unbind_machine(clients: ClientsStateDep, client_id: ID, payload: MachineBindingRequest | None = None):
    target = payload.machine_id if payload is not None else None
    return ok(await _clients_service.unbind_machine(clients, client_id, machine_id=target))


@router.delete("/clients/{client_id}/token-conflict", response_model=ApiResponse[dto.ClientRecord])
async def clear_token_conflict(clients: ClientsStateDep, client_id: ID):
    return ok(await _clients_service.dismiss_token_conflict(clients, client_id))
