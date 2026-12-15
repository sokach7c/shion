"""External short-link credentials, URL specs, origin resolution, and User-Agent detection."""

from __future__ import annotations

import re
import secrets
from datetime import datetime
from typing import Literal
from urllib.parse import quote

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.core.database import Database
from app.models import SubscriptionLink
from app.models.base import utc_now
from app.models.plans import PortalCredential
from app.models.storage_types import utc_timestamp
from app.schemas.links import ShortLinkKind, SubscriptionTarget
from app.services.identity.security import digest
from app.services.system.access import subscription_origin

SHORT_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{16,128}")
PORTAL_TOKEN_PATTERN = re.compile(r"pt1_[A-Za-z0-9_-]{43}")

DetectedTarget = Literal["clash", "singbox", "base64"]
_CLASH_UA_RE = re.compile(r"(?:clash|mihomo|stash|flclash|verge|metacubex)", re.IGNORECASE)
# 官方 sing-box 客户端（SFA / SFI / SFM / SFT）与命令行均带有 sing-box 字样或 SF* 前缀。
_SINGBOX_UA_RE = re.compile(r"(?:sing-box|singbox|^SF[AIMT]/)", re.IGNORECASE)

_PERSONAL_FORMATS: tuple[tuple[SubscriptionTarget, str, str, SubscriptionTarget | None], ...] = (
    (
        "auto",
        "自动识别（推荐）",
        "Clash 客户端返回 Clash 配置，sing-box 客户端返回 sing-box 配置，其他客户端返回通用 Base64 节点订阅。",
        None,
    ),
    ("clash", "Clash / Mihomo", "输出 Clash / Mihomo YAML 配置。", "clash"),
    (
        "singbox",
        "sing-box",
        "输出 sing-box 1.14+ 完整 JSON 配置；xhttp、mKCP 传输的节点不会导出。",
        "singbox",
    ),
    ("base64", "通用 Base64", "输出原始节点分享链接的通用 Base64 订阅。", "base64"),
)

_CLASH_FORMATS: tuple[tuple[SubscriptionTarget, str, str, SubscriptionTarget | None], ...] = (
    ("clash", "Clash / Mihomo", "输出 Clash / Mihomo YAML 配置。", None),
)


def short_path(token: str) -> str:
    return f"/s/{quote(token, safe='')}"


def short_url(origin: str, token: str, *, target: SubscriptionTarget | None = None) -> str:
    base = origin.rstrip("/") + short_path(token)
    return f"{base}?target={target}" if target else base


def shared_file_path(path: str) -> str:
    return f"/f/{quote(path, safe='/')}"


def shared_file_url(origin: str, path: str) -> str:
    return origin.rstrip("/") + shared_file_path(path)


def portal_url(origin: str, token: str) -> str:
    return f"{origin.rstrip('/')}/portal/?token={token}"


def build_subscription_formats(token: str, origin: str, *, kind: ShortLinkKind) -> list[dict[str, str]]:
    """Build ordered subscription link variants sharing one short-link token."""
    entries = _PERSONAL_FORMATS if kind == "personal" else _CLASH_FORMATS
    return [
        {
            "target": target,
            "name": name,
            "description": description,
            "url": short_url(origin, token, target=query_target),
        }
        for target, name, description, query_target in entries
    ]


async def public_origin(db: Database) -> str:
    """Return configured subscription origin (or public_url fallback), or empty string if unset."""
    return await subscription_origin(db)


async def require_origin(db: Database) -> str:
    """Return configured subscription origin or raise Conflict when public address is unset."""
    address = await subscription_origin(db)
    if not address:
        raise Conflict("请先配置公共地址")
    return address


def detect_target_from_user_agent(user_agent: str | None, *, default: DetectedTarget = "base64") -> DetectedTarget:
    agent = (user_agent or "").strip()
    if agent and _SINGBOX_UA_RE.search(agent):
        return "singbox"
    if agent and _CLASH_UA_RE.search(agent):
        return "clash"
    return default


def _format_expiry(expires_at: str | datetime | None) -> str | None:
    if expires_at is None:
        return None
    return str(utc_timestamp(expires_at)) if isinstance(expires_at, datetime) else expires_at


async def get(session: AsyncSession, kind: ShortLinkKind, target_id: str) -> SubscriptionLink | None:
    return await session.scalar(
        select(SubscriptionLink).where(
            SubscriptionLink.kind == kind,
            SubscriptionLink.target_id == target_id,
        )
    )


def rotate(row: SubscriptionLink, expires_at: str | datetime | None = None) -> SubscriptionLink:
    row.token_secret = secrets.token_urlsafe(12)
    row.token_digest = digest(row.token_secret)
    row.expires_at = _format_expiry(expires_at)
    row.last_accessed_at = None
    return row


async def issue(
    session: AsyncSession, kind: ShortLinkKind, target_id: str, expires_at: str | datetime | None = None
) -> SubscriptionLink:
    row = await get(session, kind, target_id)
    if row is None:
        row = rotate(SubscriptionLink(kind=kind, target_id=target_id), expires_at)
        session.add(row)
        await session.flush()
    return row


def renew(row: SubscriptionLink, expires_at: str | datetime | None) -> None:
    if row.expires_at is not None and row.expires_at <= utc_now():
        row.expires_at = _format_expiry(expires_at)


async def resolve(session: AsyncSession, token: str) -> dict[str, str] | None:
    if not SHORT_TOKEN_PATTERN.fullmatch(token):
        return None
    row = await session.scalar(select(SubscriptionLink).where(SubscriptionLink.token_digest == digest(token)))
    if row is None or (row.expires_at is not None and row.expires_at <= utc_now()):
        return None
    return {"id": row.id, "kind": row.kind, "target_id": row.target_id}


async def revoke_by_target(session: AsyncSession, kind: ShortLinkKind, target_id: str) -> None:
    await session.execute(
        delete(SubscriptionLink).where(
            SubscriptionLink.kind == kind,
            SubscriptionLink.target_id == target_id,
        )
    )


async def revoke_user_links(session: AsyncSession, user_id: str) -> None:
    """Revoke all user-scoped external links (portal credential + personal subscription short link)."""
    await session.execute(delete(PortalCredential).where(PortalCredential.user_id == user_id))
    await revoke_by_target(session, "personal", user_id)


async def touch(session: AsyncSession, token: str) -> bool:
    return (
        await session.scalar(
            update(SubscriptionLink)
            .where(
                SubscriptionLink.token_digest == digest(token),
                (SubscriptionLink.expires_at.is_(None)) | (SubscriptionLink.expires_at > utc_now()),
            )
            .values(last_accessed_at=utc_now())
            .returning(SubscriptionLink.id)
        )
        is not None
    )
