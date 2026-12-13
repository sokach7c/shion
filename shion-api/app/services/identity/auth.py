from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import secrets
import string
import time
from datetime import UTC, datetime
from functools import partial
from typing import Any

from loguru import logger
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select, update

from app.common.errors import Conflict, Forbidden, ServiceError, Unauthorized
from app.common.permissions import permissions_for
from app.core.config import ConfigError
from app.core.database import Database
from app.core.passwords import hash_password, verify_password
from app.models import AuthSession, User
from app.models.base import utc_now
from app.schemas.config import AuthConfig
from app.schemas.persistent_settings import AccessSetting
from app.services.identity import turnstile
from app.services.identity.security import SecurityState
from app.services.identity.users import public_user
from app.services.system import access, settings
from app.services.system.tasks import TaskState


def strong_password() -> str:
    groups = (string.ascii_lowercase, string.ascii_uppercase, string.digits, "!@#$%*-_+")
    password = [secrets.choice(group) for group in groups]
    password += [secrets.choice("".join(groups)) for _ in range(20)]
    secrets.SystemRandom().shuffle(password)
    return "".join(password)


class AuthState:
    def __init__(self, config: AuthConfig, database: Database, security: SecurityState, tasks: TaskState):
        self.config = config
        self.database = database
        self.security = security
        self.dummy_hash = ""
        self.turnstile_slots = asyncio.Semaphore(16)
        tasks.register("sessions.cleanup", partial(cleanup_sessions, self), label="清理过期会话", retryable=True)


async def cleanup_sessions(state: AuthState, payload):
    async with state.database.session(write=True) as session:
        await session.execute(sql_delete(AuthSession).where(AuthSession.expires_at <= int(time.time())))
    return {"message": "过期会话已清理"}


async def is_initialized(db: Database) -> bool:
    async with db.session() as session:
        return await session.scalar(select(User.id).where(User.builtin.is_(True))) is not None


async def initialize(state: AuthState) -> None:
    state.dummy_hash = await asyncio.to_thread(hash_password, secrets.token_urlsafe(24))


async def create_builtin_admin(
    state: AuthState,
    *,
    username: str = "admin",
    password: str,
    initial_access: AccessSetting | None = None,
    nickname: str = "超级管理员",
    email: str = "",
    phone: str = "",
) -> tuple[str, dict[str, Any]]:
    hashed = await asyncio.to_thread(hash_password, password)
    now = time.time()
    expires = int(now + state.config.token_ttl.total_seconds())
    session_token = "ss1_" + secrets.token_urlsafe(32)
    async with state.database.session(write=True, lock_key=("setup", "default")) as session:
        if await session.scalar(select(User.id).where(User.builtin.is_(True))) is not None:
            raise Conflict("系统已完成初始化，请直接登录", code="already_initialized")
        if initial_access is not None:
            await settings.write_in_session(session, access.KEY, initial_access)
        user = User(
            username=username,
            nickname=nickname or username,
            email=email,
            phone=phone,
            password_hash=hashed,
            role="admin",
            builtin=True,
            enabled=True,
            login_enabled=True,
            last_login_at=utc_now(),
        )
        session.add(user)
        await session.flush()
        login_session = AuthSession(token=session_token, user_id=user.id, expires_at=expires, scope="console")
        session.add(login_session)
        await session.flush()
        await session.refresh(user)
        data = public_user(user).model_dump(mode="json")
    return session_token, {
        "session_id": login_session.id,
        "csrf_token": csrf_token(state, session_token),
        "expires_at": datetime.fromtimestamp(expires, UTC).isoformat(),
        "user": data,
        "permissions": permissions_for(data["role"]),
    }


async def reset_admin(db: Database) -> None:
    password = strong_password()
    hashed = await asyncio.to_thread(hash_password, password)
    async with db.session(write=True, lock_key=("default", "portal")) as session:
        user = await session.scalar(select(User).where(User.builtin.is_(True)))
        if user is None:
            raise ConfigError("管理员账号尚未初始化，请先访问初始化页面完成配置")
        user.password_hash = hashed
        username = user.username
        await session.execute(sql_delete(AuthSession).where(AuthSession.user_id == user.id))
    logger.bind(credential=True).info("已重置管理员账号 {}，密码：{}", username, password)


async def login(
    state: AuthState,
    username: str,
    password: str,
    client: str,
    previous_session: str = "",
    *,
    turnstile_token: str = "",
    hostname: str = "",
):
    attempt = state.security.begin_login(client, username)
    outcome = "aborted"
    try:
        config, revision = await turnstile.read(state.database)
        await turnstile.verify_turnstile(config, state.turnstile_slots, turnstile_token, hostname, client)
        result = await _login(state, username, password, time.time(), previous_session, revision)
        outcome = "success"
        return result
    except ServiceError as error:
        if error.status_code == 401:
            outcome = "failed"
        raise
    finally:
        state.security.finish_login(attempt, outcome)


def csrf_token(state: AuthState, token: str) -> str:
    return hmac.new(state.config.secret_key.encode(), b"shion/csrf/v1/" + token.encode(), hashlib.sha256).hexdigest()


def verify_csrf(claims: dict[str, Any], supplied: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{64}", supplied) or not hmac.compare_digest(claims["csrf_token"], supplied):
        raise Forbidden("会话校验已变化，请刷新页面后重试", headers={"X-Shion-Session-Changed": "1"})


async def _login(state: AuthState, username: str, password: str, now: float, previous_session: str, revision: str):
    async with state.database.session() as session:
        user = await session.scalar(select(User).where(func.lower(User.username) == func.lower(username)))
    valid = await asyncio.to_thread(verify_password, password, user.password_hash if user else state.dummy_hash)
    if not valid or user is None or not user.enabled:
        raise Unauthorized("用户名或密码错误，或账号已停用")
    if not (user.login_enabled or "console" in permissions_for(user.role)):
        raise Unauthorized("此账号未开启密码登录，请使用订阅门户链接或联系管理员")
    expires = int(now + state.config.token_ttl.total_seconds())
    session_token = "ss1_" + secrets.token_urlsafe(32)
    async with state.database.session(write=True) as session:
        if (await turnstile.settings_value(session)).revision != revision:
            raise Conflict("登录安全设置已变化，请重新登录")
        current = await session.get(User, user.id)
        if current is None or not current.enabled or current.password_hash != user.password_hash:
            raise Unauthorized("用户名或密码错误，或账号已停用")
        if not (current.login_enabled or "console" in permissions_for(current.role)):
            raise Unauthorized("此账号未开启密码登录，请使用订阅门户链接或联系管理员")
        await session.execute(sql_delete(AuthSession).where(AuthSession.expires_at <= int(now)))
        if previous_session:
            await session.execute(sql_delete(AuthSession).where(AuthSession.token == previous_session))
        login_session = AuthSession(token=session_token, user_id=user.id, expires_at=expires, scope="console")
        session.add(login_session)
        current.last_login_at = utc_now()
        await session.flush()
        await session.refresh(current)
        data = public_user(current).model_dump(mode="json")
    return session_token, {
        "session_id": login_session.id,
        "csrf_token": csrf_token(state, session_token),
        "expires_at": datetime.fromtimestamp(expires, UTC).isoformat(),
        "user": data,
        "permissions": permissions_for(data["role"]),
    }


async def verify(state: AuthState, token: str, scope: str = "console") -> dict[str, Any]:
    """校验 Cookie 中的随机凭据；数据库只存摘要，权限始终读取当前账号。"""
    if not re.fullmatch(r"ss1_[A-Za-z0-9_-]{43}", token):
        if scope == "console" and not await is_initialized(state.database):
            raise Unauthorized("系统尚未初始化", code="setup_required")
        raise Unauthorized("请先登录")
    async with state.database.session() as session:
        row = (
            await session.execute(
                select(AuthSession, User)
                .join(User, AuthSession.user_id == User.id)
                .where(AuthSession.token == token, AuthSession.expires_at > int(time.time()), User.enabled.is_(True))
            )
        ).one_or_none()
        if row is None:
            if scope == "console" and await session.scalar(select(User.id).where(User.builtin.is_(True))) is None:
                raise Unauthorized("系统尚未初始化", code="setup_required")
            raise Unauthorized("请先登录")
        login_session, user = row
        if login_session.scope != scope or (
            scope == "console" and not (user.login_enabled or "console" in permissions_for(user.role))
        ):
            raise Unauthorized("请先登录")
        return {
            "sub": user.id,
            "exp": login_session.expires_at,
            "session_id": login_session.id,
            "csrf_token": csrf_token(state, token),
            "user": public_user(user).model_dump(mode="json"),
            "permissions": permissions_for(user.role) if scope == "console" else ["profile.view"],
        }


def session_payload(claims: dict[str, Any]) -> dict[str, Any]:
    return {
        "session_id": claims["session_id"],
        "csrf_token": claims["csrf_token"],
        "expires_at": datetime.fromtimestamp(claims["exp"], UTC).isoformat(),
        "user": claims["user"],
        "permissions": claims["permissions"],
    }


async def logout(state: AuthState, claims):
    async with state.database.session(write=True) as session:
        await session.execute(
            sql_delete(AuthSession).where(AuthSession.id == claims["session_id"], AuthSession.user_id == claims["sub"])
        )


async def change_password(state: AuthState, user_id: str, current: str, new: str):
    async with state.database.session() as session:
        previous = await session.scalar(select(User.password_hash).where(User.id == user_id))
    if previous is None or not await asyncio.to_thread(verify_password, current, previous):
        raise Forbidden("当前密码错误")
    hashed = await asyncio.to_thread(hash_password, new)
    async with state.database.session(write=True, lock_key=("default", "portal")) as session:
        result = await session.scalar(
            update(User)
            .where(User.id == user_id, User.password_hash == previous)
            .values(password_hash=hashed)
            .returning(User.id)
        )
        if result is None:
            raise Conflict("密码已变化，请重新登录")
        await session.execute(sql_delete(AuthSession).where(AuthSession.user_id == user_id))


def require_permission(claims: dict[str, Any], permission: str, message: str) -> dict[str, Any]:
    if permission not in claims["permissions"]:
        raise Forbidden(message)
    return claims


async def login_options(state: AuthState):
    config, _ = await turnstile.read(state.database)
    return {
        "turnstile_enabled": config.enabled,
        "site_key": config.site_key if config.enabled else "",
        "action": "console_login",
    }
