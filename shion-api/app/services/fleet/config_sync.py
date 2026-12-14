"""配置同步的后台入口；执行身份和回执由所属领域持久化。"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import app.services.xray.service as _xray_service

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


async def synchronize(state: XrayState):
    if state.tasks.closing:
        return
    state.tasks.track(asyncio.current_task())
    await _xray_service.notify_pending(state)
