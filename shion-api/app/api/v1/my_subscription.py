from __future__ import annotations

from fastapi import APIRouter, Depends, Response

import app.services.subscription.personal as _subscription_personal
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import AuthClaimsDep, SubscriptionResourcesDep, authenticate
from app.schemas.response import ApiResponse
from app.schemas.subscription import (
    PersonalSubscriptionExport,
    RenewedLink,
    RotatedLink,
    SubscriptionOverview,
)
from app.services.identity.security import PUBLIC_HEADERS

router = APIRouter(
    prefix="/my/subscription", tags=["my-subscription"], route_class=AuditedRoute, dependencies=[Depends(authenticate)]
)


@router.get("", response_model=ApiResponse[SubscriptionOverview])
async def overview(my_subscription: SubscriptionResourcesDep, response: Response, claims: AuthClaimsDep):
    response.headers.update(PUBLIC_HEADERS)
    return ok(await _subscription_personal.overview(my_subscription, claims["sub"]))


@router.post("/reset-link", response_model=ApiResponse[RotatedLink])
async def reset_link(my_subscription: SubscriptionResourcesDep, response: Response, claims: AuthClaimsDep):
    response.headers.update(PUBLIC_HEADERS)
    await _subscription_personal.ensure_link(my_subscription, claims["sub"], rotate=True)
    return ok({"rotated": True})


@router.post("/renew-link", response_model=ApiResponse[RenewedLink])
async def renew_link(
    my_subscription: SubscriptionResourcesDep, response: Response, claims: AuthClaimsDep
) -> ApiResponse[dict[str, bool]]:
    response.headers.update(PUBLIC_HEADERS)
    await _subscription_personal.renew_link(my_subscription, claims["sub"])
    return ok({"renewed": True})


@router.post("/export", response_model=ApiResponse[PersonalSubscriptionExport])
async def export(my_subscription: SubscriptionResourcesDep, response: Response, claims: AuthClaimsDep):
    response.headers.update(PUBLIC_HEADERS)
    return ok(await _subscription_personal.export(my_subscription, claims["sub"]))
