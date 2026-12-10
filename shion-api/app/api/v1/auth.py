from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response

import app.services.identity.auth as _auth_service
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.session import clear_session_cookie, require_same_origin, session_cookie, set_session_cookie
from app.api.v1.deps import AuthClaimsDep, AuthStateDep, LogoutClaimsDep, logout_claims
from app.schemas.auth import LoginOptions, LoginRequest, SessionRecord
from app.schemas.response import ApiResponse

router = APIRouter(prefix="/auth", tags=["auth"], route_class=AuditedRoute)


@router.post("/login", dependencies=[Depends(require_same_origin)], response_model=ApiResponse[SessionRecord])
async def login(payload: LoginRequest, request: Request, response: Response, auth: AuthStateDep):
    token, data = await _auth_service.login(
        auth,
        payload.username.strip(),
        payload.password,
        request.client.host if request.client else "unknown",
        request.cookies.get(session_cookie(request), ""),
        turnstile_token=payload.turnstile_token,
        hostname=request.url.hostname or "",
    )
    request.state.audit_actor = data["user"]
    set_session_cookie(request, response, token, data["expires_at"])
    return ok(data)


@router.post("/logout", dependencies=[Depends(logout_claims)], response_model=ApiResponse[None])
async def logout(request: Request, response: Response, auth: AuthStateDep, claims: LogoutClaimsDep):
    if claims is not None:
        await _auth_service.logout(auth, claims)
    clear_session_cookie(request, response)
    return ok(None)


@router.get("/session", response_model=ApiResponse[SessionRecord])
async def session(claims: AuthClaimsDep, auth: AuthStateDep):
    return ok(_auth_service.session_payload(claims))


@router.get("/login-options", response_model=ApiResponse[LoginOptions])
async def login_options(response: Response, auth: AuthStateDep):
    response.headers["Cache-Control"] = "no-store"
    return ok(await _auth_service.login_options(auth))
