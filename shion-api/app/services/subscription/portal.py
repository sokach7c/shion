"""Passwordless portal links and isolated portal_link sessions (independent of subscription credentials)."""

from __future__ import annotations

import secrets
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, NotFound
from app.core.database import Database
from app.models import AuthSession, User
from app.models.base import utc_now
from app.models.plans import PortalCredential
from app.services.identity.security import digest
from app.services.subscription.short_links import PORTAL_TOKEN_PATTERN, portal_url, require_origin

if TYPE_CHECKING:
    from app.services.identity.auth import AuthState


async def user_link(db: Database, user_id: str, *, rotate: bool = False) -> str:
    address = await require_origin(db)
    async with db.session(write=True, lock_key="portal") as session:
        user = await session.get(User, user_id)
        if user is None:
            raise NotFound("用户不存在")
        if not user.enabled:
            raise Conflict("账号已停用")
        credential = await session.scalar(select(PortalCredential).where(PortalCredential.user_id == user_id))
        if credential is None:
            credential = PortalCredential(user_id=user_id)
            session.add(credential)
            rotate = True
        if rotate:
            credential.token = "pt1_" + secrets.token_urlsafe(32)
            credential.token_hash = digest(credential.token)
            await session.execute(
                delete(AuthSession).where(AuthSession.user_id == user_id, AuthSession.scope == "portal_link")
            )
        return portal_url(address, credential.token)


async def enter(auth: AuthState, token: str, *, issue: bool):
    if not PORTAL_TOKEN_PATTERN.fullmatch(token):
        raise NotFound("Not found")
    # 使用与链接轮换相同的数据库写事务锁，避免轮换过程中签发旧链接会话。
    async with auth.database.session(write=issue, lock_key="portal") as session:
        user = await session.scalar(
            select(User)
            .join(PortalCredential, PortalCredential.user_id == User.id)
            .where(PortalCredential.token_hash == digest(token), User.enabled.is_(True))
        )
        if user is None:
            raise NotFound("Not found")
        if not issue:
            return None
        credential = "ss1_" + secrets.token_urlsafe(32)
        expires = int(time.time() + auth.config.token_ttl.total_seconds())
        session.add(AuthSession(token=credential, scope="portal_link", user_id=user.id, expires_at=expires))
        user.last_login_at = utc_now()
        return credential, datetime.fromtimestamp(expires, UTC).isoformat()


async def verify(auth: AuthState, token: str) -> dict:
    from app.services.identity.auth import verify as verify_session

    return await verify_session(auth, token, scope="portal_link")


async def revoke_in_session(session: AsyncSession, user_id: str) -> None:
    """Revoke portal link credentials inside a caller-owned write transaction."""
    await session.execute(delete(PortalCredential).where(PortalCredential.user_id == user_id))


async def revoke(db: Database, user_id: str) -> None:
    """撤销门户链接及由链接建立的会话；控制台会话不受影响。"""
    async with db.session(write=True, lock_key="portal") as session:
        await revoke_in_session(session, user_id)
        await session.execute(
            delete(AuthSession).where(AuthSession.user_id == user_id, AuthSession.scope == "portal_link")
        )
