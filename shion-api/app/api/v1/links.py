"""Unified public short-link delivery (/s/{token})."""

from fastapi import APIRouter, Request, Response

from app.api.v1.deps import ClashStateDep, DatabaseDep, SecurityDep, SubscriptionResourcesDep
from app.common.errors import NotFound, ServiceError
from app.schemas.links import PublicTargetParam
from app.services.clash import subscriptions
from app.services.identity.security import PUBLIC_HEADERS
from app.services.subscription import personal, short_links
from app.services.subscription.short_links import detect_target_from_user_agent

router = APIRouter(tags=["links"])


@router.api_route("/s/{token}", methods=["GET", "HEAD"], include_in_schema=False)
async def read_link(
    request: Request,
    token: str,
    database: DatabaseDep,
    security: SecurityDep,
    subscription: SubscriptionResourcesDep,
    clash: ClashStateDep,
    target: PublicTargetParam | None = None,
    attachment: bool = False,
) -> Response:
    security.external(request.client.host if request.client else "unknown", "short", token)
    try:
        async with database.session() as session:
            link = await short_links.resolve(session, token)
        if link is None:
            raise NotFound("订阅地址无效或已过期")
        head = request.method == "HEAD"
        user_agent = request.headers.get("user-agent", "")
        if link["kind"] == "personal":
            uid = link["target_id"]
            selected = (
                detect_target_from_user_agent(user_agent, default="base64") if target in (None, "auto") else target
            )
            content, media, headers = await personal.download_by_user(
                subscription,
                uid,
                selected,
                head=head,
                attachment=attachment,
            )
            async with database.session(write=True) as session:
                if not await short_links.touch(session, token):
                    raise NotFound("订阅地址无效或已过期")
        else:
            delivered = await subscriptions.generate_public_delivery(
                clash,
                link["target_id"],
                token,
                target=target,
                head=head,
                attachment=attachment,
            )
            if delivered is None:
                raise NotFound("订阅不存在或没有可用节点")
            content, media, headers = delivered
        return Response(
            content,
            media_type=media,
            headers={**headers, **{key.lower(): value for key, value in PUBLIC_HEADERS.items()}},
        )
    except ServiceError as error:
        error.headers = {**(error.headers or {}), **PUBLIC_HEADERS}
        raise
