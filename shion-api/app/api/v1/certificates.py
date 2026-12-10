from __future__ import annotations

from typing import Literal

import httpx
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response

import app.services.certificates.service as _certificates_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, CertificatesStateDep, TasksDep, require_admin
from app.common.errors import ServiceError
from app.schemas import certificates as dto
from app.schemas.certificates import (
    Acme,
    CreateAcme,
    CreateSelfSigned,
    Deployments,
    DeployRequest,
    Flags,
    Manual,
    Material,
    Provider,
    SelfSigned,
)
from app.schemas.ids import ID
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse

router = APIRouter(
    prefix="/certificates", tags=["certificates"], route_class=AuditedRoute, dependencies=[Depends(require_admin)]
)


@router.get("", response_model=ApiResponse[dto.CertificateList])
async def listing(certificates: CertificatesStateDep):
    return ok(await _certificates_service.list_items(certificates))


@router.post("/providers", response_model=ApiResponse[dto.CertificateCreated])
async def provider_create(certificates: CertificatesStateDep, data: Provider):
    return ok(await _certificates_service.provider(certificates, None, data))


@router.put("/providers/{provider_id}", response_model=ApiResponse[dto.CertificateCreated])
async def provider_update(certificates: CertificatesStateDep, provider_id: ID, data: Provider):
    return ok(await _certificates_service.provider(certificates, provider_id, data))


@router.delete("/providers/{provider_id}", response_model=ApiResponse[None])
async def provider_remove(certificates: CertificatesStateDep, provider_id: ID):
    await _certificates_service.remove_provider(certificates, provider_id)
    return ok(None)


@router.post("/acme", response_model=ApiResponse[dto.CertificateCreated])
async def create(tasks: TasksDep, service: CertificatesStateDep, data: CreateAcme, actor: Admin):
    result = await _certificates_service.acme(service, data)
    if data.issue_now:
        task = await _certificates_service.enqueue_issue(service, result["id"], actor["sub"])
        tasks.launch(task)
        result["task_id"] = task
    return ok(result)


@router.post("/self-signed", response_model=ApiResponse[dto.CertificateCreated])
async def create_local(tasks: TasksDep, service: CertificatesStateDep, data: CreateSelfSigned, actor: Admin):
    result = await _certificates_service.local(service, data)
    if data.issue_now:
        task = await _certificates_service.enqueue_issue(service, result["id"], actor["sub"])
        tasks.launch(task)
        result["task_id"] = task
    return ok(result)


@router.put("/{cert_id}/self-signed", response_model=ApiResponse[dto.CertificateCreated])
async def update_local(certificates: CertificatesStateDep, cert_id: ID, data: SelfSigned):
    return ok(await _certificates_service.local(certificates, data, cert_id))


@router.post("/manual", response_model=ApiResponse[dto.CertificateCreated])
async def manual(certificates: CertificatesStateDep, data: Manual):
    return ok(await _certificates_service.manual(certificates, data))


@router.put("/{cert_id}", response_model=ApiResponse[dto.CertificateCreated])
async def update(certificates: CertificatesStateDep, cert_id: ID, data: Acme):
    return ok(await _certificates_service.acme(certificates, data, cert_id))


@router.patch("/{cert_id}", response_model=ApiResponse[None])
async def flags(certificates: CertificatesStateDep, cert_id: ID, data: Flags):
    await _certificates_service.flags(certificates, cert_id, data)
    return ok(None)


@router.put("/{cert_id}/material", response_model=ApiResponse[dto.CertificateCreated])
async def material(
    tasks: TasksDep,
    certificates: CertificatesStateDep,
    cert_id: ID,
    data: Material,
    actor: Admin,
):
    result = await _certificates_service.replace_material(certificates, cert_id, data, actor["sub"])
    if result.get("task_id"):
        tasks.launch(result["task_id"])
    return ok(result)


@router.put("/{cert_id}/deployments", response_model=ApiResponse[None])
async def deployments(certificates: CertificatesStateDep, cert_id: ID, data: Deployments):
    await _certificates_service.get_targets(certificates, cert_id, data)
    return ok(None)


@router.post("/{cert_id}/issue", status_code=202, response_model=ApiResponse[TaskCreated])
async def issue(
    tasks: TasksDep,
    service: CertificatesStateDep,
    cert_id: ID,
    request: Request,
    actor: Admin,
):
    task = await _certificates_service.enqueue_issue(service, cert_id, actor["sub"], request.state.log_id)
    tasks.launch(task)
    return ok({"task_id": task})


@router.post("/{cert_id}/deploy", status_code=202, response_model=ApiResponse[TaskCreated])
async def deploy(
    tasks: TasksDep,
    service: CertificatesStateDep,
    cert_id: ID,
    data: DeployRequest,
    request: Request,
    actor: Admin,
):
    task = await _certificates_service.enqueue_deploy(
        service, cert_id, data.target_ids, actor["sub"], request.state.log_id
    )
    tasks.launch(task)
    return ok({"task_id": task})


@router.post("/{cert_id}/executions/{execution_id}/reconcile", response_model=ApiResponse[dto.CertificateCreated])
async def reconcile(certificates: CertificatesStateDep, cert_id: ID, execution_id: ID):
    try:
        return ok(await _certificates_service.reconcile(certificates, cert_id, execution_id))
    except (ConnectionError, TimeoutError, httpx.HTTPError) as exc:
        raise ServiceError(
            "Agent 暂不可达，请检查客户端在线状态与网络后重试", status_code=409, code="agent_unavailable"
        ) from exc


@router.get("/{cert_id}/executions", response_model=ApiResponse[dto.ExecutionHistory])
async def history(certificates: CertificatesStateDep, cert_id: ID, offset: int = Query(default=0, ge=0)):
    return ok(await _certificates_service.history(certificates, cert_id, offset))


@router.post(
    "/{cert_id}/executions/{execution_id}/retry-command", status_code=202, response_model=ApiResponse[TaskCreated]
)
async def retry(
    tasks: TasksDep,
    certificates: CertificatesStateDep,
    cert_id: ID,
    execution_id: ID,
    request: Request,
    actor: Admin,
):
    task = await _certificates_service.retry_command(
        certificates, cert_id, execution_id, actor["sub"], request.state.log_id
    )
    tasks.launch(task)
    return ok({"task_id": task})


@router.delete("/{cert_id}", response_model=ApiResponse[None])
async def remove(certificates: CertificatesStateDep, cert_id: ID):
    await _certificates_service.remove(certificates, cert_id)
    return ok(None)


@router.get("/{cert_id}/download/{kind}")
async def download(
    certificates: CertificatesStateDep, cert_id: ID, kind: Literal["bundle", "fullchain", "private-key"]
):
    data = await _certificates_service.download(certificates, cert_id, kind)
    ext = "zip" if kind == "bundle" else "pem"
    return Response(
        data,
        media_type="application/zip" if kind == "bundle" else "application/x-pem-file",
        headers={"Content-Disposition": f'attachment; filename="certificate-{cert_id}-{kind}.{ext}"'},
    )
