"""配置同步的后台入口；执行身份和回执由所属领域持久化。"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import app.services.fleet.clients as _clients_service
import app.services.xray.service as _xray_service

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


async def synchronize(state: XrayState):

    if state.tasks.closing:
        return
    state.tasks.track(asyncio.current_task())
    await _xray_service.notify_pending(state)
    clients = await _clients_service.list_items(state.clients)
    ids = [
        c["id"]
        for c in clients
        if c["enabled"]
        and c["online"]
        and (c["agent_address"] or c["id"] in state.transport.peers)
        and _xray_service.fallback_due(state, c["id"])
    ]
    for offset in range(0, len(ids), 4):
        await asyncio.gather(*(_xray_service.sync(state, cid, fallback=True) for cid in ids[offset : offset + 4]))
