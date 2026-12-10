"""Repository catalog, manual sync and scoped Agent downloads."""

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, Response

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, FakeSitesStateDep, SecurityDep, TasksDep, require_admin
from app.common.errors import ServiceError
from app.schemas import fake_sites as dto
from app.schemas.ids import ID
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_sites as service

router = APIRouter(tags=["fake-sites"], route_class=AuditedRoute, dependencies=[Depends(require_admin)])
public_router = APIRouter(tags=["fake-sites"])


@router.get("/settings/fake-sites", response_model=ApiResponse[dto.FakeSiteRepoStatus])
async def repo_settings(sites: FakeSitesStateDep):
    return ok(await repository.status(sites))


@router.put("/settings/fake-sites", response_model=ApiResponse[dto.FakeSiteRepoStatus])
async def update_repo(sites: FakeSitesStateDep, data: dto.FakeSiteRepoSettings):
    return ok(await repository.update(sites, data))


@router.get("/fake-sites", response_model=ApiResponse[list[dto.SiteView]])
async def listing(sites: FakeSitesStateDep):
    return ok(await repository.listing(sites))


@router.post("/fake-sites/sync", status_code=202, response_model=ApiResponse[dto.FakeSiteSyncCreated])
async def sync(sites: FakeSitesStateDep, tasks: TasksDep, actor: Admin, request: Request):
    task = await repository.enqueue(sites, actor["sub"], request.state.log_id)
    tasks.launch(task)
    return ok({"syncing": True, "task_id": task})


@router.get("/fake-sites/covers/{site_id}")
async def cover(sites: FakeSitesStateDep, site_id: str):
    data, media = await repository.cover(sites, site_id)
    return Response(data, media_type=media)


@router.get("/clients/{client_id}/fake-site", response_model=ApiResponse[dto.ClientSiteResponse])
async def state(sites: FakeSitesStateDep, client_id: ID):
    return ok(await service.client_state(sites, client_id))


@router.post("/clients/{client_id}/fake-site/operations", status_code=202, response_model=ApiResponse[TaskCreated])
async def operate(
    sites: FakeSitesStateDep, tasks: TasksDep, client_id: ID, data: dto.Operation, actor: Admin, request: Request
):
    task = await service.enqueue(sites, client_id, data, actor["sub"], request.state.log_id)
    tasks.launch(task)
    return ok({"task_id": task})


@router.post("/clients/{client_id}/fake-site/reconcile", response_model=ApiResponse[dto.SiteReport])
async def reconcile(sites: FakeSitesStateDep, client_id: ID):
    try:
        return ok(await service.reconcile(sites, client_id))
    except (ConnectionError, TimeoutError, httpx.HTTPError) as exc:
        raise ServiceError(
            "Agent 暂不可达，请检查客户端在线状态与网络后重试", status_code=409, code="agent_unavailable"
        ) from exc


@public_router.get("/fake-site-download/{token}")
async def download(sites: FakeSitesStateDep, security: SecurityDep, request: Request, token: str):
    security.external(request.client.host if request.client else "unknown", "fake-site", token)
    return FileResponse(await service.download(sites, token), media_type="application/zip")
