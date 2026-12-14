from __future__ import annotations

from fastapi import APIRouter, Depends, Request

import app.services.fleet.master_migration as _agent_master_migration
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, MasterMigrationStateDep, require_admin
from app.schemas.clients import MasterMigrationStatus, MasterProbe
from app.schemas.ids import ID
from app.schemas.records import TaskCreated
from app.schemas.response import ApiResponse
from app.services.fleet.transport import bearer_token

router = APIRouter(tags=["master-migration"], route_class=AuditedRoute, dependencies=[Depends(require_admin)])
remote_router = APIRouter()


@remote_router.post("/remote/master-probe")
async def probe(master_migration: MasterMigrationStateDep, payload: MasterProbe, request: Request):
    token = bearer_token(request.headers.get("authorization", ""))
    await _agent_master_migration.verify_probe(master_migration, token, payload.target_digest)
    return {"ok": True}


@router.get(
    "/clients/{client_id}/master-url",
    response_model=ApiResponse[MasterMigrationStatus],
    response_model_exclude_unset=True,
)
async def status(master_migration: MasterMigrationStateDep, client_id: ID):
    return ok(await _agent_master_migration.status(master_migration, client_id))


@router.post("/clients/{client_id}/master-url", status_code=202, response_model=ApiResponse[TaskCreated])
async def migrate(master_migration: MasterMigrationStateDep, client_id: ID, request: Request, actor: Admin):
    return ok(
        {
            "task_id": await _agent_master_migration.enqueue(
                master_migration, client_id, actor["sub"], request.state.log_id
            )
        }
    )
