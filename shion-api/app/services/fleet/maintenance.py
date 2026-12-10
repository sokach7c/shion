"""同一客户端的远端维护任务（升级、Xray 操作、WARP、网站、地址迁移）互斥规则。"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.models import Client, Task
from app.services.system.tasks import cancelable

CLIENT_MAINTENANCE_KINDS = (
    "agent.upgrade",
    "warp.operation",
    "fake_sites.operation",
    "xray.control",
    "agent.master-url",
)


def client_scope(payload: dict) -> str:
    return payload.get("client_id", "")


def maintenance_locks(cid, exclude: tuple[str, ...] = ()) -> list[str]:
    return [f"{kind}:{cid}" for kind in CLIENT_MAINTENANCE_KINDS if kind not in exclude]


async def blocking_task_info(db: AsyncSession, cid, exclude: tuple[str, ...] = ()) -> dict | None:
    labels = {
        "agent.upgrade": "Agent 在线更新",
        "warp.operation": "WARP 配置",
        "fake_sites.operation": "伪装网站部署",
        "xray.control": "Xray 管理",
        "agent.master-url": "主控地址迁移",
    }
    row = await db.scalar(
        select(Task)
        .where(Task.lock_key.in_(maintenance_locks(cid, exclude)), Task.status.in_(["pending", "running"]))
        .order_by(Task.id)
        .limit(1)
    )
    if row is None:
        return None
    action = row.payload.get("action", "")
    label = labels[row.kind]
    if row.kind == "xray.control":
        label = {"sync": "强制同步授权", "start": "启动 Xray", "stop": "停止 Xray", "restart": "重启 Xray"}[action]
    return dict(
        id=row.id,
        kind=row.kind,
        label=label,
        status=row.status,
        action=action,
        created_at=row.created_at,
        started_at=row.started_at,
        cancelable=cancelable(row),
    )


async def blocking_task(db, cid, exclude: tuple[str, ...] = ()) -> str | None:
    task = await blocking_task_info(db, cid, exclude)
    return task["label"] if task else None


async def maintenance_busy(db, cid, exclude: tuple[str, ...] = ()) -> bool:
    return bool(await blocking_task(db, cid, exclude))


async def check_client_task(db: AsyncSession, payload: dict) -> None:
    """登记维护任务前检查客户端状态与任务互斥。"""
    cid = payload.get("client_id")
    client = await db.get(Client, cid)
    if client is None or not client.enabled:
        raise Conflict("客户端不存在或已停用")
    if label := await blocking_task(db, cid):
        raise Conflict(f"当前客户端正在执行【{label}】，请等待结束后再操作", code="maintenance_busy")


def client_task(**options) -> dict:
    """客户端维护任务的通用登记参数。"""
    return {"scope": client_scope, "check": check_client_task, **options}
