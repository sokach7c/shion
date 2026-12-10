"""Clash 取源设置；供系统设置路由装配，默认拒绝不安全取源。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.core.database import Database
from app.schemas.clash import SourceSecuritySettings
from app.services.system.settings import read_setting, write_setting

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

SETTING_KEY = "clash.source_security"


async def source_settings(database: Database) -> SourceSecuritySettings:
    return await read_setting(database, SETTING_KEY, SourceSecuritySettings)


async def update_source_settings(database: Database, payload: SourceSecuritySettings) -> SourceSecuritySettings:
    return await write_setting(database, SETTING_KEY, payload)


async def allow_unsafe_sources(state: ClashState) -> bool:
    return (await source_settings(state.db)).allowUnsafeSubscriptionSources
