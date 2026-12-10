from __future__ import annotations

from fastapi import APIRouter, Depends

import app.services.identity.users as _users_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import DatabaseDep, require_users_manage
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.schemas.users import PasswordUpdate, PortalLinkRecord, UserCreate, UserRecord, UserUpdate
from app.services.subscription import portal as portal_links

router = APIRouter(
    route_class=AuditedRoute,
    prefix="/users",
    tags=["users"],
    dependencies=[Depends(require_users_manage)],
)


@router.get("", response_model=ApiResponse[list[UserRecord]])
async def list_users(database: DatabaseDep):
    return ok(await _users_service.list_users(database))


@router.post("", status_code=201, response_model=ApiResponse[UserRecord])
async def create_user(payload: UserCreate, database: DatabaseDep):
    return ok(await _users_service.create_user(database, payload))


@router.patch("/{user_id}", response_model=ApiResponse[UserRecord])
async def update_user(user_id: ID, payload: UserUpdate, database: DatabaseDep):
    return ok(await _users_service.update_user(database, user_id, payload))


@router.put("/{user_id}/password", response_model=ApiResponse[None])
async def reset_password(user_id: ID, payload: PasswordUpdate, database: DatabaseDep):
    await _users_service.reset_password(database, user_id, payload.password)
    return ok(None)


@router.delete("/{user_id}", response_model=ApiResponse[None])
async def delete_user(user_id: ID, database: DatabaseDep):
    await _users_service.delete_user(database, user_id)
    return ok(None)


@router.post("/{user_id}/portal-link", response_model=ApiResponse[PortalLinkRecord])
async def portal_link(user_id: ID, database: DatabaseDep):
    return ok({"url": await portal_links.user_link(database, user_id, rotate=False)})


@router.post("/{user_id}/portal-link/rotate", response_model=ApiResponse[PortalLinkRecord])
async def rotate_portal_link(user_id: ID, database: DatabaseDep):
    return ok({"url": await portal_links.user_link(database, user_id, rotate=True)})
