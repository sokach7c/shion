from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from pydantic import AwareDatetime

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, DatabaseDep, TasksDep, require_admin
from app.models import Log, Notification, Task
from app.schemas.ids import ID
from app.schemas.records import (
    DeliveryRecord,
    LogRecord,
    NotificationInbox,
    Page,
    TaskCreated,
    TaskRecord,
)
from app.schemas.response import ApiResponse
from app.services.system import inbox, records

router = APIRouter(tags=["infrastructure"], route_class=AuditedRoute, dependencies=[Depends(require_admin)])


@router.get("/logs", response_model=ApiResponse[Page[LogRecord]])
async def logs(
    database: DatabaseDep,
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    status: str | None = None,
    action: str | None = None,
    resource: str | None = None,
    actor_id: ID | None = None,
    actor: str | None = Query(None, max_length=64),
    target_id: ID | None = None,
    start: AwareDatetime | None = None,
    end: AwareDatetime | None = None,
):
    conditions = records.log_conditions(
        status=status,
        action=action,
        resource=resource,
        actor_id=actor_id,
        actor=actor,
        target_id=target_id,
        start=start,
        end=end,
    )
    return ok(await records.page(database, Log, page, size, conditions))


@router.get("/tasks", response_model=ApiResponse[Page[TaskRecord]])
async def tasks(
    database: DatabaseDep,
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    status: str | None = None,
    kind: str | None = None,
):
    return ok(await records.page(database, Task, page, size, records.task_conditions(status=status, kind=kind)))


@router.get("/logs/{log_id}", response_model=ApiResponse[LogRecord])
async def log_detail(
    log_id: ID,
    database: DatabaseDep,
):
    return ok(await records.detail(database, Log, log_id))


@router.get("/tasks/{task_id}", response_model=ApiResponse[TaskRecord])
async def task_detail(
    task_id: ID,
    database: DatabaseDep,
):
    return ok(await records.detail(database, Task, task_id))


@router.post("/tasks/{task_id}/retry", response_model=ApiResponse[TaskCreated], status_code=202)
async def retry(task_id: ID, runner: TasksDep, request: Request, claims: Admin):
    task_id = await records.retry_task(runner, task_id, claims["sub"], request.state.log_id)
    runner.launch(task_id)
    return ok({"task_id": task_id})


@router.post("/tasks/{task_id}/cancel", response_model=ApiResponse[TaskRecord])
async def cancel(task_id: ID, runner: TasksDep):
    return ok(await runner.cancel(task_id))


@router.get("/notifications/deliveries", response_model=ApiResponse[Page[DeliveryRecord]])
async def deliveries(database: DatabaseDep, page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100)):
    return ok(await records.page(database, Notification, page, size, [Notification.channel == "bark"]))


@router.get("/notifications/inbox", response_model=ApiResponse[NotificationInbox])
async def notification_inbox(database: DatabaseDep):
    return ok(await inbox.summary(database))
