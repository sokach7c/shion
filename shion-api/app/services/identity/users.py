from __future__ import annotations

import asyncio

from sqlalchemy import delete as sql_delete
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Forbidden, Invalid, NotFound
from app.core.database import Database
from app.core.passwords import hash_password
from app.models import AuthSession, Task, User
from app.models.base import utc_now
from app.models.enums import UserRole
from app.schemas.users import UserCreate, UserRecord, UserUpdate
from app.services.identity.profile import profile_values
from app.services.plans.access import remove_user_grants, validate_capacity


def public_user(user: User) -> UserRecord:
    return UserRecord.model_validate(user, from_attributes=True)


async def list_users(db: Database) -> list[UserRecord]:
    async with db.session() as session:
        return [public_user(user) for user in await session.scalars(select(User).order_by(User.created_at, User.id))]


async def create_user(db: Database, data: UserCreate) -> UserRecord:
    profile = await profile_values(data)
    if data.role == UserRole.ADMIN and data.login_enabled is False:
        raise Invalid("管理员账号必须允许密码登录")
    hashed = await asyncio.to_thread(hash_password, data.password)
    try:
        async with db.session(write=True) as session:
            user = User(
                username=data.username,
                password_hash=hashed,
                role=data.role,
                enabled=data.enabled,
                login_enabled=data.role == UserRole.ADMIN or data.login_enabled is True,
                **profile,
            )
            session.add(user)
            await session.flush()
            await session.refresh(user)
            return public_user(user)
    except IntegrityError:
        raise Conflict("用户名已存在") from None


async def _editable(session: AsyncSession, user_id: str) -> User:
    user = await session.get(User, user_id)
    if user is None:
        raise NotFound("用户不存在")
    return user


async def update_user(db: Database, user_id: str, data: UserUpdate) -> UserRecord:
    profile = await profile_values(data)
    async with db.session(write=True, lock_key=("default", "plans", "portal")) as session:
        user = await _editable(session, user_id)
        # PATCH: an omitted or null role/enabled keeps the stored value.
        changes = {key: value for key in ("role", "enabled") if (value := getattr(data, key)) is not None}
        role, enabled = changes.get("role", user.role), bool(changes.get("enabled", user.enabled))
        if user.builtin and (role != "admin" or not enabled or data.login_enabled is False):
            raise Forbidden("不能删除、停用或降级内置管理员")
        if role == "admin" and data.login_enabled is False:
            raise Invalid("管理员账号不可关闭密码登录")
        login_enabled = data.login_enabled
        if role == "admin":
            login_enabled = True
        elif login_enabled is None:
            login_enabled = False if user.role == "admin" else user.login_enabled
        revoke_password = user.login_enabled and not login_enabled
        user.login_enabled = login_enabled
        revoke = role != user.role or enabled != bool(user.enabled)
        enabling = enabled and not user.enabled
        for key, value in {**profile, **changes}.items():
            setattr(user, key, value)
        if revoke:
            await session.execute(sql_delete(AuthSession).where(AuthSession.user_id == user_id))
        elif revoke_password:
            await session.execute(
                sql_delete(AuthSession).where(AuthSession.user_id == user_id, AuthSession.scope != "portal_link")
            )
        await session.flush()
        if enabling:
            await validate_capacity(session)
        await session.refresh(user)
        return public_user(user)


async def reset_password(db: Database, user_id: str, password: str) -> None:
    hashed = await asyncio.to_thread(hash_password, password)
    async with db.session(write=True, lock_key=("default", "portal")) as session:
        user = await _editable(session, user_id)
        user.password_hash = hashed
        await session.execute(sql_delete(AuthSession).where(AuthSession.user_id == user_id))


async def delete_user(db: Database, user_id: str) -> None:
    async with db.session(write=True, lock_key=("default", "plans", "portal", f"user:{user_id}")) as session:
        user = await _editable(session, user_id)
        if user.builtin:
            raise Forbidden("不能删除、停用或降级内置管理员")
        # 与套餐、门户及会话写入共享锁，保留审计快照与任务历史。
        await remove_user_grants(session, user_id)
        await session.execute(sql_delete(AuthSession).where(AuthSession.user_id == user_id))
        await session.execute(update(Task).where(Task.actor_id == user_id).values(actor_id=None, updated_at=utc_now()))
        await session.delete(user)
