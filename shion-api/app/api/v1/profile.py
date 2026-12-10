from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response

import app.services.identity.auth as _auth_service
import app.services.identity.profile as _users_profile
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.session import clear_session_cookie
from app.api.v1.deps import AuthClaimsDep, AuthStateDep, DatabaseDep, require_profile
from app.schemas.profile import ProfileRecord, ProfileUpdate, SecretUpdate
from app.schemas.response import ApiResponse

router = APIRouter(
    route_class=AuditedRoute, prefix="/profile", tags=["profile"], dependencies=[Depends(require_profile)]
)


@router.get("", response_model=ApiResponse[ProfileRecord])
async def get_profile(claims: AuthClaimsDep, database: DatabaseDep):
    return ok(await _users_profile.get(database, claims["sub"]))


@router.patch("", response_model=ApiResponse[ProfileRecord])
async def update_profile(payload: ProfileUpdate, claims: AuthClaimsDep, database: DatabaseDep):
    return ok(await _users_profile.update(database, claims["sub"], payload))


@router.put("/password", response_model=ApiResponse[None])
async def change_password(
    payload: SecretUpdate, request: Request, response: Response, claims: AuthClaimsDep, auth: AuthStateDep
):
    await _auth_service.change_password(auth, claims["sub"], payload.current_password, payload.password)
    clear_session_cookie(request, response)
    return ok(None)
