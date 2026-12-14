from typing import Annotated

from fastapi import APIRouter, Depends, Query

import app.services.plans.service as _plans_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import (
    DatabaseDep,
    PlansResourcesDep,
    SubscriptionResourcesDep,
    XrayStateDep,
    require_admin,
)
from app.schemas import plans as dto
from app.schemas.ids import ID
from app.schemas.plans import (
    Assignment,
    CredentialRotation,
    DirectInbound,
    Enabled,
    PlanPatch,
    PlanPayload,
    PlanUpdate,
    ReleaseSource,
    Renew,
    Reset,
)
from app.schemas.response import ApiResponse
from app.schemas.subscription import SubscriptionLinks
from app.services.plans import direct, relays
from app.services.subscription import personal

router = APIRouter(route_class=AuditedRoute, prefix="/plans", tags=["plans"], dependencies=[Depends(require_admin)])


@router.get("/relay-forwards", response_model=ApiResponse[dto.RelayForwardCatalog])
async def relay_forwards(plans: PlansResourcesDep):
    return ok(await relays.catalog(plans))


@router.get("/users/{user_id}/source-ips", response_model=ApiResponse[dto.SourceBindings])
async def source_ips(
    user_id: ID,
    database: DatabaseDep,
    xray: XrayStateDep,
    key: dto.InboundKey,
    after: str = Query(default="", max_length=45),
):
    return ok(await direct.source_bindings(database, xray, user_id, key, after=after))


@router.post("/users/{user_id}/source-ips/release", response_model=ApiResponse[dto.ReleasedBinding])
async def release_source(user_id: ID, payload: ReleaseSource, database: DatabaseDep, xray: XrayStateDep):
    return ok(await direct.source_bindings(database, xray, user_id, payload.key, binding=payload.binding))


@router.get("/direct-bindings", response_model=ApiResponse[dto.DirectData])
async def direct_bindings(database: DatabaseDep):
    return ok(await direct.listing(database))


@router.put("/users/{user_id}/inbounds", response_model=ApiResponse[dto.IDResult])
async def bind_inbound(user_id: ID, payload: DirectInbound, plans: PlansResourcesDep):
    return ok(await direct.save(plans, user_id, payload))


@router.delete("/users/{user_id}/inbounds/{binding_id}", response_model=ApiResponse[None])
async def unbind_inbound(
    user_id: ID,
    binding_id: ID,
    database: DatabaseDep,
    expected_updated_at: Annotated[str, Query(min_length=1, max_length=40)],
):
    await direct.remove(database, user_id, binding_id, expected_updated_at)
    return ok(None)


@router.post("/users/{user_id}/rotate-credentials", response_model=ApiResponse[dto.CredentialResult])
async def rotate_credentials(user_id: ID, payload: CredentialRotation, database: DatabaseDep):
    return ok(await direct.rotate(database, user_id, payload.expected_version))


@router.get("/users/{user_id}/subscription/links", response_model=ApiResponse[SubscriptionLinks])
async def user_links(user_id: ID, service: SubscriptionResourcesDep):
    return ok(await personal.links(service, user_id))


@router.post("/users/{user_id}/subscription/reset-link", response_model=ApiResponse[None])
async def user_reset_link(user_id: ID, service: SubscriptionResourcesDep):
    await personal.ensure_link(service, user_id, rotate=True)
    return ok(None)


@router.post("/users/{user_id}/subscription/renew-link", response_model=ApiResponse[None])
async def user_renew_link(user_id: ID, service: SubscriptionResourcesDep):
    await personal.renew_link(service, user_id)
    return ok(None)


@router.get("", response_model=ApiResponse[dto.PlanData])
async def list_plans(plans: PlansResourcesDep):
    return ok(
        await _plans_service.list_items(
            plans,
        )
    )


@router.post("", response_model=ApiResponse[dto.IDResult], status_code=201)
async def create(payload: PlanPayload, plans: PlansResourcesDep):
    return ok({"id": await _plans_service.save_plan(plans, payload)})


@router.put("/{plan_id}", response_model=ApiResponse[dto.IDResult])
async def update(plan_id: ID, payload: PlanUpdate, plans: PlansResourcesDep):
    return ok({"id": await _plans_service.save_plan(plans, payload, plan_id)})


@router.patch("/{plan_id}", response_model=ApiResponse[dto.IDResult])
async def patch(plan_id: ID, payload: PlanPatch, plans: PlansResourcesDep):
    return ok({"id": await _plans_service.save_plan(plans, payload, plan_id, partial=True)})


@router.delete("/{plan_id}", response_model=ApiResponse[None])
async def remove(plan_id: ID, plans: PlansResourcesDep):
    await _plans_service.delete_plan(plans, plan_id)
    return ok(None)


@router.put("/users/{user_id}", response_model=ApiResponse[dto.IDResult])
async def assign(user_id: ID, payload: Assignment, plans: PlansResourcesDep, assignment_id: ID | None = None):
    return ok({"id": await _plans_service.assign(plans, user_id, payload, assignment_id)})


@router.patch("/assignments/{assignment_id}/enabled", response_model=ApiResponse[None])
async def enabled(assignment_id: ID, payload: Enabled, plans: PlansResourcesDep):
    await _plans_service.set_assignment_enabled(plans, assignment_id, payload.enabled)
    return ok(None)


@router.post("/assignments/{assignment_id}/renew", response_model=ApiResponse[None])
async def renew(assignment_id: ID, payload: Renew, plans: PlansResourcesDep):
    await _plans_service.renew_assignment(plans, assignment_id, payload.days)
    return ok(None)


@router.delete("/assignments/{assignment_id}", response_model=ApiResponse[None])
async def unassign(assignment_id: ID, plans: PlansResourcesDep):
    await _plans_service.remove_assignment(plans, assignment_id)
    return ok(None)


@router.post("/assignments/{assignment_id}/usage/reset", response_model=ApiResponse[dto.AcceptedResult])
async def reset(assignment_id: ID, payload: Reset, plans: PlansResourcesDep):
    await _plans_service.reset_usage(plans, assignment_id, payload.key)
    return ok({"accepted": True})


@router.put("/users/{user_id}/{assignment_id}", response_model=ApiResponse[dto.IDResult])
async def update_assignment(user_id: ID, assignment_id: ID, payload: Assignment, plans: PlansResourcesDep):
    return ok({"id": await _plans_service.assign(plans, user_id, payload, assignment_id)})
