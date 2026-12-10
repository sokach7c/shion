from __future__ import annotations

import httpx
from fastapi import APIRouter, Depends, Request

import app.services.xray.service as _xray_service
import app.services.xray.warp as _xray_warp
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, TasksDep, WarpStateDep, XrayStateDep, require_admin
from app.common.errors import ServiceError
from app.schemas.ids import ID
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse
from app.schemas.warp import Draft, DraftResponse, Operation, Reconcile, WarpView

router = APIRouter(
    prefix="/clients/{client_id}/warp", tags=["warp"], route_class=AuditedRoute, dependencies=[Depends(require_admin)]
)


@router.get("", response_model=ApiResponse[WarpView])
async def state(warp: WarpStateDep, client_id: ID):
    return ok(await _xray_warp.get_state(warp, client_id))


@router.post("/operations", status_code=202, response_model=ApiResponse[TaskCreated])
async def operation(
    tasks: TasksDep,
    warp: WarpStateDep,
    client_id: ID,
    data: Operation,
    request: Request,
    actor: Admin,
):
    task = await _xray_warp.enqueue(warp, client_id, data, actor["sub"], request.state.log_id)
    tasks.launch(task)
    return ok({"task_id": task})


@router.post("/reconcile", response_model=ApiResponse[WarpView])
async def reconcile(warp: WarpStateDep, client_id: ID, data: Reconcile):
    try:
        return ok(await _xray_warp.reconcile(warp, client_id, data.operation_id))
    except (ConnectionError, TimeoutError, httpx.HTTPError) as exc:
        raise ServiceError(
            "Agent 暂不可达，请检查客户端在线状态与网络后重试", status_code=409, code="agent_unavailable"
        ) from exc


@router.post("/draft", response_model=ApiResponse[DraftResponse])
async def draft(warp: WarpStateDep, xray: XrayStateDep, client_id: ID, data: Draft):
    async with _xray_service.lock(xray, client_id):
        return ok(await _xray_warp.build_draft(warp, client_id, data.base, data.editor, data.outbound_template))
