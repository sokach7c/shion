"""审计记录、后台任务与通知投递记录的分页查询及失败任务重试。"""

from datetime import datetime
from typing import Any

from sqlalchemy import func, or_, select

from app.common.errors import Conflict, Invalid, NotFound
from app.core.database import Database
from app.models import Log, Notification, Task
from app.models.storage_types import utc_timestamp
from app.schemas.ids import canonical_id
from app.services.system.notifications import delivery_info
from app.services.system.tasks import TaskState, record


def log_conditions(
    *,
    status: str | None = None,
    action: str | None = None,
    resource: str | None = None,
    actor_id: str | None = None,
    actor: str | None = None,
    target_id: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> list[Any]:
    """审计筛选条件：精确字段、操作人（名称包含或账号 ID）与带时区的时间范围。"""
    exact = {"status": status, "action": action, "resource": resource, "actor_id": actor_id, "target_id": target_id}
    conditions: list[Any] = [getattr(Log, key) == value for key, value in exact.items() if value]
    if actor and actor.strip():
        needle = actor.strip()
        match = func.lower(Log.actor_name).contains(needle.lower(), autoescape=True)
        try:
            match = or_(match, Log.actor_id == canonical_id(needle))
        except ValueError:
            pass
        conditions.append(match)
    if start and end and start > end:
        raise Invalid("起始时间不能晚于结束时间")
    if start:
        conditions.append(Log.created_at >= utc_timestamp(start))
    if end:
        conditions.append(Log.created_at <= utc_timestamp(end))
    return conditions


def task_conditions(*, status: str | None = None, kind: str | None = None) -> list[Any]:
    return [getattr(Task, key) == value for key, value in {"status": status, "kind": kind}.items() if value]


async def page(db: Database, model, page: int, size: int, conditions: list[Any]) -> dict[str, Any]:
    """按创建时间倒序分页；通知记录附带投递任务状态。"""
    async with db.session() as session:
        total = await session.scalar(select(func.count()).select_from(model).where(*conditions))
        rows = await session.scalars(
            select(model)
            .where(*conditions)
            .order_by(model.created_at.desc(), model.id.desc())
            .offset((page - 1) * size)
            .limit(size)
        )
        rows = list(rows)
        items = [record(row) for row in rows]
        if model is Notification:
            task_ids = [item["task_id"] for item in items if item["task_id"]]
            states = (
                {row.id: row for row in await session.scalars(select(Task).where(Task.id.in_(task_ids)))}
                if task_ids
                else {}
            )
            for item, notice in zip(items, rows, strict=True):
                info = delivery_info(notice, states.get(item["task_id"]))
                item.update(user_id=None, read_at=None)
                item["delivery_status"] = info["status"]
                item["delivery_reason"] = info["reason"]
        return {"items": items, "total": total, "page": page, "size": size}


async def detail(db: Database, model, item_id: str) -> dict[str, Any]:
    async with db.session() as session:
        row = await session.get(model, item_id)
        if row is None:
            raise NotFound("记录不存在")
        return record(row)


async def retry_task(state: TaskState, item_id: str, actor: str, log_id: str | None) -> str:
    """为失败或中断的任务创建新的重试任务（新记录，原任务保留），返回新任务 ID；调用方负责启动执行。"""
    async with state.db.session() as session:
        row = await session.get(Task, item_id)
        if row is None:
            raise NotFound("任务不存在")
        if row.status not in ("failed", "interrupted"):
            raise Conflict("仅失败或中断任务允许重试")
        kind, payload, schedule = row.kind, row.payload, row.schedule_id
    return await state.enqueue(
        kind, "retry", actor=actor, log=log_id, schedule=schedule, parent=item_id, payload=payload
    )
