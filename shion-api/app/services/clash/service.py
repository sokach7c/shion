"""Clash 运行资源与生命周期；业务函数按模板、订阅和编辑器分层。"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from app.core.database import Database
from app.parsers.util import Json
from app.services.clash.builder.rule_catalog import RuleCatalog
from app.services.clash.builder.validation import ClashError as ClashError
from app.services.clash.storage import ClashRepository
from app.services.system.scheduler import ensure_schedule
from app.services.system.tasks import TaskState


class MyInboundsProvider(Protocol):
    """Batch 3 按当前用户授权导出入站，不在 Clash 中重复实现权限。"""

    async def list_inbounds(self, user_id: str) -> Json: ...

    async def export_inbounds(self, user_id: str, keys: list[str]) -> Json: ...


class ClashState:
    def __init__(
        self,
        db: Database,
        tasks: TaskState | None = None,
        *,
        my_inbounds_provider: MyInboundsProvider | None = None,
        origin_provider: Callable[[], Awaitable[str]] | None = None,
        agent_call: Callable[..., Awaitable[dict[str, Any]]] | None = None,
    ) -> None:
        self.db = db
        self.repository = ClashRepository(db)
        self.fetch_slots = asyncio.Semaphore(4)
        self.rules = RuleCatalog(20.0)
        self.locks: dict[str, asyncio.Lock] = {}
        self.stopping = asyncio.Event()
        self.tasks = tasks
        self.my_inbounds_provider = my_inbounds_provider
        self.origin_provider = origin_provider
        # 经节点代拉订阅（fleet transport.call）；未装配时经节点拉取的订阅源按暂时不可用处理。
        self.agent_call = agent_call
        if tasks is not None:
            tasks.register("clash.refresh_scan", self.perform_scan, label="配置订阅刷新", timeout=900)

    async def perform_scan(self, payload: dict) -> dict:
        from app.services.clash.sources.auto_update import scan

        return await scan(self)

    async def origin(self) -> str:
        return (await self.origin_provider()).rstrip("/") if self.origin_provider else ""

    async def my_inbounds(self, user_id: str) -> Json:
        if self.my_inbounds_provider is None:
            return {"items": [], "warnings": ["个人入站导出尚未接入"]}
        return await self.my_inbounds_provider.list_inbounds(user_id)

    async def export_my_inbounds(self, user_id: str, keys: list[str]) -> Json:
        if self.my_inbounds_provider is None:
            return {"keys": [], "content": ""}
        return await self.my_inbounds_provider.export_inbounds(user_id, keys)


async def start(state: ClashState) -> None:
    state.stopping.clear()
    if state.tasks is not None:
        await ensure_schedule(
            state.db, "clash.refresh_scan", "刷新配置订阅", "clash.refresh_scan", 60, first_run_seconds=0
        )


async def stop(state: ClashState) -> None:
    state.stopping.set()
    # 不清除仍由进行中请求持有的锁；避免停机期间重复刷新。
    state.locks = {key: lock for key, lock in state.locks.items() if lock.locked()}


def subscription_lock(state: ClashState, subscription_id: str) -> asyncio.Lock:
    if len(state.locks) >= 4096:
        state.locks = {key: lock for key, lock in state.locks.items() if lock.locked()}
    return state.locks.setdefault(subscription_id, asyncio.Lock())


def is_refreshing(state: ClashState, subscription_id: str) -> bool:
    lock = state.locks.get(subscription_id)
    return bool(lock and lock.locked())
