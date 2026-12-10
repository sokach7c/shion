"""Monitoring console projections and the separately authenticated probe ingress."""

import binascii
from typing import Literal

from cryptography.exceptions import InvalidTag
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from pydantic import AwareDatetime

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import DatabaseDep, MetricsStateDep, TransportDep, require_admin
from app.common.errors import Invalid
from app.schemas import metrics as dto
from app.schemas import monitoring as monitor
from app.schemas.ids import ID
from app.schemas.metric_store import MetricPolicySettings
from app.schemas.monitoring import MonitoringSettings
from app.schemas.response import ApiResponse
from app.services.observability import maintenance, queries, registry, settings, summary, users
from app.services.observability import metrics as service

router = APIRouter(
    tags=["monitoring"], prefix="/monitoring", route_class=AuditedRoute, dependencies=[Depends(require_admin)]
)
settings_router = APIRouter(
    tags=["monitoring"], prefix="/settings/monitoring", route_class=AuditedRoute, dependencies=[Depends(require_admin)]
)
remote_router = APIRouter(tags=["agent-probe"], prefix="/remote/probe")


@settings_router.get("", response_model=ApiResponse[MonitoringSettings])
async def sampling(db: DatabaseDep):
    return ok(await settings.sampling(db))


@settings_router.put("", response_model=ApiResponse[MonitoringSettings])
async def update_sampling(state: MetricsStateDep, payload: MonitoringSettings):
    return ok(await settings.update_sampling(state, payload))


@settings_router.get("/probes", response_model=ApiResponse[dto.ProbeConfig])
async def probes(db: DatabaseDep):
    return ok(await settings.probes(db))


@settings_router.put("/probes", response_model=ApiResponse[dto.ProbeConfig])
async def update_probes(state: MetricsStateDep, payload: dto.ProbeSettings):
    return ok(await settings.update_probes(state, payload))


@settings_router.get("/storage", response_model=ApiResponse[MetricPolicySettings])
async def storage(db: DatabaseDep):
    return ok(await settings.storage_settings(db))


@settings_router.put("/storage", response_model=ApiResponse[MetricPolicySettings])
async def update_storage(db: DatabaseDep, payload: MetricPolicySettings):
    return ok(await settings.update_storage_settings(db, payload))


@router.get("/catalog", response_model=ApiResponse[list[monitor.Definition]])
async def catalog():
    return ok(registry.catalog())


@router.get("/maintenance", response_model=ApiResponse[list[monitor.MaintenanceProgress]])
async def progress(db: DatabaseDep):
    return ok(await maintenance.progress(db))


@router.get("/clients/{client_id}/config", response_model=ApiResponse[monitor.ClientConfig])
async def config(state: MetricsStateDep, client_id: ID):
    return ok(await service.config(state, client_id))


@router.post("/clients/latest", response_model=ApiResponse[list[dto.LatestMetric]])
async def latest(db: DatabaseDep, payload: dto.TrafficQuery):
    return ok(await queries.clients_latest(db, payload.client_ids))


@router.post("/clients/traffic", response_model=ApiResponse[dict[str, dto.ClientTraffic]])
async def traffic(db: DatabaseDep, payload: dto.TrafficQuery):
    return ok(await queries.traffic_batch(db, payload.client_ids))


@router.get("/clients/{client_id}/summary", response_model=ApiResponse[monitor.ClientSummary])
async def client_summary(
    db: DatabaseDep,
    client_id: ID,
    range: monitor.MonitoringRange = "24h",
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
):
    return ok(await summary.client_summary(db, client_id, range, start=start, end=end))


@router.get("/clients/{client_id}/history", response_model=ApiResponse[dto.MetricHistory])
async def client_history(
    db: DatabaseDep,
    client_id: ID,
    range: monitor.MonitoringRange = "24h",
    group: Literal["all", "system", "network", "probe", "inbound", "users"] = "all",
    object_id: ID | None = None,
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
):
    return ok(await queries.client_history(db, client_id, range, group, object_id, start=start, end=end))


@router.post("/clients/{client_id}/display-reset", response_model=ApiResponse[dto.DisplayReset])
async def display_reset(db: DatabaseDep, client_id: ID):
    return ok(await queries.display_reset(db, client_id, "interface"))


@router.post("/query", response_model=ApiResponse[dto.MetricHistory])
async def query(db: DatabaseDep, payload: dto.MetricQuery):
    return ok(await queries.history(db, payload))


@router.get("/user-traffic", response_model=ApiResponse[monitor.UserTrafficResult])
async def user_traffic(
    db: DatabaseDep,
    client_id: ID | None = None,
    inbound_id: ID | None = None,
    user_id: ID | None = None,
    range: monitor.MonitoringRange = "24h",
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
    search: str = Query("", max_length=120),
    sort: Literal["traffic", "uplink_rate", "downlink_rate", "username"] = "traffic",
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
):
    return ok(
        await users.inbounds(
            db,
            cid=client_id,
            iid=inbound_id,
            uid=user_id,
            range_name=range,
            start=start,
            end=end,
            search=search,
            sort=sort,
            offset=offset,
            limit=limit,
        )
    )


@router.get(
    "/clients/{client_id}/inbounds/{inbound_id}/users/{user_id}/history", response_model=ApiResponse[dto.MetricHistory]
)
async def user_history(
    db: DatabaseDep,
    client_id: ID,
    inbound_id: ID,
    user_id: ID,
    range: monitor.MonitoringRange = "24h",
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
):
    return ok(await users.user_history(db, client_id, inbound_id, user_id, range, start=start, end=end))


@router.get("/users/{user_id}/history", response_model=ApiResponse[dto.MetricHistory])
async def user_traffic_history(
    db: DatabaseDep,
    user_id: ID,
    range: monitor.MonitoringRange = "24h",
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
):
    return ok(await users.user_traffic_history(db, user_id, range, start=start, end=end))


@remote_router.post("/{action}", response_class=Response)
async def report(transport: TransportDep, action: Literal["sync", "applied", "epoch", "report"], request: Request):
    try:
        body, headers = await transport.report(request, "probe/" + action)
    except (ValueError, KeyError, TypeError, InvalidTag, binascii.Error):
        raise Invalid("探针消息格式或加密内容无效", code="invalid_probe_message") from None
    return Response(body, headers=headers, media_type="application/octet-stream")
