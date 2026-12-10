from __future__ import annotations

import binascii
from typing import Literal

from cryptography.exceptions import InvalidTag
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.background import BackgroundTask

import app.services.xray.service as _xray_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, DatabaseDep, TasksDep, TransportDep, XrayStateDep, require_admin
from app.common.errors import ServiceError
from app.schemas import xray as dto
from app.schemas.ids import ID
from app.schemas.metrics import DisplayReset, XrayMetricSummary, XrayReset
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse
from app.schemas.xray import Publish, Save, XrayVersionState
from app.schemas.xray_resources import ResourceChoices, ResourceDirectory
from app.services.observability import metrics
from app.services.xray import geodata
from app.services.xray.references import resource_usage as usage
from app.services.xray.resources import choices as resource_choices

router = APIRouter(
    tags=["xray"], prefix="/clients/{client_id}/xray", route_class=AuditedRoute, dependencies=[Depends(require_admin)]
)


@router.get("", response_model=ApiResponse[XrayVersionState])
async def state(xray: XrayStateDep, client_id: ID):
    return ok(await _xray_service.get_state(xray, client_id))


@router.get("/versions", response_model=ApiResponse[list[dto.VersionRecord]])
async def versions(xray: XrayStateDep, client_id: ID, request: Request, offset: int = Query(0, ge=0)):
    return ok(await _xray_service.history(xray, client_id, offset))


@router.get("/versions/{version}", response_model=ApiResponse[dto.VersionDetail])
async def detail(xray: XrayStateDep, client_id: ID, version: int):
    return ok(await _xray_service.get_detail(xray, client_id, version))


@router.post("/versions/{version}/validation", response_model=ApiResponse[dto.ValidationResult])
async def validate(xray: XrayStateDep, client_id: ID, version: int):
    return ok(await _xray_service.validate(xray, client_id, version))


@router.post("/control/{action}", status_code=202, response_model=ApiResponse[TaskCreated])
async def control(
    tasks: TasksDep,
    xray: XrayStateDep,
    client_id: ID,
    action: Literal["start", "stop", "restart", "sync"],
    request: Request,
    actor: Admin,
):
    task_id = await _xray_service.request_control(xray, client_id, action, actor["sub"], request.state.log_id)
    tasks.launch(task_id)
    return ok({"task_id": task_id})


@router.post("/geodata/download", status_code=202, response_model=ApiResponse[TaskCreated])
async def download_geodata(
    tasks: TasksDep,
    xray: XrayStateDep,
    client_id: ID,
    request: Request,
    actor: Admin,
):
    task_id = await geodata.request(xray, client_id, actor["sub"], request.state.log_id)
    tasks.launch(task_id)
    return ok({"task_id": task_id})


remote_router = APIRouter()


@remote_router.post("/remote/xray/sync")
async def remote_sync(transport: TransportDep, request: Request):
    try:
        data, headers = await transport.report(request, "xray/sync")
    except (ValueError, KeyError, TypeError, InvalidTag, binascii.Error):
        raise ServiceError("Xray 同步消息无效", status_code=400, code="invalid_xray_sync") from None
    return Response(data, headers=headers, media_type="application/octet-stream")


@router.post("/versions", status_code=201, response_model=ApiResponse[dto.VersionDetail])
async def save(xray: XrayStateDep, client_id: ID, data: Save, actor: Admin):
    return ok(await _xray_service.save(xray, client_id, data.base, data.editor, data.description, actor["sub"]))


@router.post("/publications", status_code=202, response_model=ApiResponse[dto.PublicationRecord])
async def publish(xray: XrayStateDep, client_id: ID, data: Publish, request: Request):
    publication = await _xray_service.publish(
        xray, client_id, data.version, data.expected, data.retry, request.state.log_id
    )
    return JSONResponse(
        ok(dto.PublicationRecord.model_validate(publication)).model_dump(mode="json"),
        status_code=202,
        background=BackgroundTask(_xray_service.notify_publication, xray, client_id),
    )


@router.get("/resource-usage", response_model=ApiResponse[dto.ResourceUsage])
async def resource_usage(
    db: DatabaseDep,
    client_id: ID,
    scope: Literal["inbounds", "outbounds", "rules"],
    resource_id: str = Query(min_length=1, max_length=200),
):
    return ok(await usage(db, client_id, scope, resource_id))


@router.post("/resources/choices", response_model=ApiResponse[ResourceDirectory])
async def choices(xray: XrayStateDep, client_id: ID, data: ResourceChoices):
    return ok(await resource_choices(xray.resources, client_id, data.configurations))


@router.get("/metrics/summary", response_model=ApiResponse[XrayMetricSummary])
async def metrics_summary(xray: XrayStateDep, client_id: ID):
    return ok(await metrics.xray_summary(xray, client_id))


@router.post("/metrics/display-reset", response_model=ApiResponse[DisplayReset])
async def metrics_reset(xray: XrayStateDep, client_id: ID, payload: XrayReset):
    return ok(await metrics.xray_reset(xray, client_id, payload.object_id))
