"""Administrator alert rules, durable events and bounded template previews."""

from typing import Literal

from fastapi import APIRouter, Depends, Query

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import AlertsStateDep, require_admin
from app.common.errors import Invalid
from app.schemas import alerts as dto
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.services.observability import alert_templates as templates
from app.services.observability import alerts as service

router = APIRouter(tags=["alerts"], prefix="/alerts", route_class=AuditedRoute, dependencies=[Depends(require_admin)])


@router.get("/metrics", response_model=ApiResponse[dict[str, str]])
async def metrics():
    return ok(dto.METRICS)


@router.get("/rules", response_model=ApiResponse[dto.Page[dto.RuleRecord]])
async def rules(state: AlertsStateDep, page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100)):
    return ok(await service.listing(state, offset=(page - 1) * size, limit=size))


@router.post("/rules", response_model=ApiResponse[dto.RuleRecord], status_code=201)
async def create(state: AlertsStateDep, payload: dto.RuleInput):
    return ok(await service.save(state, payload))


@router.put("/rules/{rule_id}", response_model=ApiResponse[dto.RuleRecord])
async def update(state: AlertsStateDep, rule_id: ID, payload: dto.RuleInput):
    return ok(await service.save(state, payload, rule_id))


@router.delete("/rules/{rule_id}", response_model=ApiResponse[None])
async def remove(state: AlertsStateDep, rule_id: ID, revision: ID):
    await service.remove(state, rule_id, revision)
    return ok(None)


@router.get("/events", response_model=ApiResponse[dto.Page[dto.EventRecord]])
async def events(
    state: AlertsStateDep,
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    status: Literal["firing", "closed", "recovered"] | None = None,
    client_id: ID | None = None,
):
    return ok(
        await service.listing(
            state, events=True, offset=(page - 1) * size, limit=size, status=status, client_id=client_id
        )
    )


@router.get("/events/{event_id}", response_model=ApiResponse[dto.EventRecord])
async def event(state: AlertsStateDep, event_id: ID):
    return ok(await service.event_detail(state, event_id))


@router.get("/templates", response_model=ApiResponse[dto.TemplateMetadata])
async def template_metadata():
    return ok({"defaults": templates.DEFAULTS, "variables": templates.VARIABLES})


@router.post("/templates/preview", response_model=ApiResponse[dto.TemplateResult])
async def preview(payload: dto.TemplatePreview):
    try:
        return ok(
            templates.render_notification(
                payload.templates.model_dump(), payload.phase, templates.sample_context(payload.phase)
            )
        )
    except ValueError as exc:
        raise Invalid(str(exc), code="invalid_alert_template") from None
