"""Built-in GitHub resource CDN acceleration settings."""

from __future__ import annotations

from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.system.settings as _system_settings
from app.core.database import Database
from app.models import Schedule
from app.models.base import new_id, utc_now
from app.schemas.persistent_settings import GeoDataSetting
from app.schemas.system_settings import CDN_PRESETS, CdnSettings

KEY = "system.cdn"
GEODATA_KEY = "geodata.config"


def is_github_url(raw_url: str) -> bool:
    try:
        parts = urlsplit(raw_url)
    except ValueError:
        return False
    if parts.scheme not in {"http", "https"}:
        return False
    host = (parts.hostname or "").lower()
    return host in {"github.com", "githubusercontent.com"} or host.endswith((".github.com", ".githubusercontent.com"))


def resolve_url(raw_url: str, config: CdnSettings) -> str:
    """Rewrite a built-in GitHub download URL through the configured CDN proxy prefix when enabled."""
    if not raw_url or not config.enabled or not config.base_url:
        return raw_url
    if not is_github_url(raw_url):
        return raw_url
    return config.base_url + raw_url


def effective_prefix(config: CdnSettings) -> str:
    return config.base_url if config.enabled else ""


async def read_in_session(session: AsyncSession) -> CdnSettings:
    return await _system_settings.read_in_session(session, KEY, CdnSettings)


async def read(db: Database) -> CdnSettings:
    return await _system_settings.read_setting(db, KEY, CdnSettings)


async def get(db: Database) -> dict:
    config = await read(db)
    return {**config.model_dump(), "presets": [dict(item) for item in CDN_PRESETS]}


async def update(db: Database, payload: CdnSettings) -> dict:
    async with db.session(write=True) as session:
        previous = await read_in_session(session)
        await _system_settings.write_in_session(session, KEY, payload)
        if effective_prefix(previous) != effective_prefix(payload):
            geo = await _system_settings.read_in_session(session, GEODATA_KEY, GeoDataSetting)
            geo.revision = new_id()
            await _system_settings.write_in_session(session, GEODATA_KEY, geo)
            schedule = await session.scalar(select(Schedule).where(Schedule.key == "geodata.sync"))
            if schedule is not None and geo.geo_auto_sync:
                schedule.next_run_at = utc_now()
    return await get(db)
