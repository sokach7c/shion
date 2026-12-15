"""Persist mutation intent and outcome using a strict audit metadata whitelist."""

import asyncio

from fastapi import Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from app.api.v1.deps import get_database
from app.common.errors import Invalid, ServiceError, TooLarge
from app.schemas.ids import canonical_id
from app.services.identity.audit import ACTIONS, complete, record_intent
from app.services.identity.security import PUBLIC_HEADERS

# Path parameters naming the audited object, most specific owner first
# (e.g. a certificate execution is audited against its certificate).
TARGET_PARAMS = (
    "file_id",
    "cert_id",
    "provider_id",
    "execution_id",
    "site_id",
    "backup_id",
    "plan_id",
    "assignment_id",
    "binding_id",
    "template_id",
    "subscription_id",
    "rule_id",
    "event_id",
    "user_id",
    "client_id",
    "node_id",
    "log_id",
    "task_id",
)
DETAIL_PARAMS = ("action", "kind", "tool_id")


def audit_resource(route: str) -> str:
    if route.startswith("/auth/"):
        return "sessions"
    if route.startswith(("/users", "/profile")):
        return "users"
    return route.strip("/").split("/")[0]


def audit_target(request: Request, route: str, claims: dict | None) -> str | None:
    target = next((request.path_params[name] for name in TARGET_PARAMS if request.path_params.get(name)), None)
    if target is None:
        return claims["sub"] if claims and route.startswith("/profile") else None
    try:
        return canonical_id(target)
    except ValueError:
        raise Invalid("对象 ID 格式无效") from None


async def audit_intent(request: Request):
    """Runs after explicit route authorization dependencies and before the operation."""
    route = request.scope["route"].path.removeprefix("/api/v1")
    action = ACTIONS.get((request.method, route))
    if action is None:
        return
    claims = getattr(request.state, "authenticated_claims", None)
    details = {"route": route} | {
        name: request.path_params[name] for name in DETAIL_PARAMS if name in request.path_params
    }
    request.state.log_id = await record_intent(
        get_database(request),
        actor_id=claims["sub"] if claims else None,
        actor_name=claims["user"]["username"] if claims else "anonymous",
        action=action,
        resource=audit_resource(route),
        target_id=audit_target(request, route, claims),
        source_ip=request.client.host if request.client else None,
        details=details,
    )


def outcome(status_code: int) -> str:
    if status_code == 202:
        return "pending"
    return "succeeded" if status_code < 400 else "failed"


class AuditedRoute(APIRoute):
    def __init__(self, *args, dependencies=None, **kwargs):
        # include_router reconstructs routes: keep a single audit dependency, last
        # after the router/endpoint authorization dependencies, with no RBAC here.
        dependencies = [dep for dep in dependencies or () if dep.dependency is not audit_intent]
        super().__init__(*args, dependencies=[*dependencies, Depends(audit_intent)], **kwargs)

    def get_route_handler(self):
        original = super().get_route_handler()

        async def handle(request: Request):
            try:
                response = await original(request)
            except BaseException as error:
                log_id = getattr(request.state, "log_id", None)
                if log_id is not None:
                    code = 422 if isinstance(error, RequestValidationError) else getattr(error, "status_code", None)
                    await complete(get_database(request), log_id, "failed" if code else "unknown", code)
                raise
            log_id = getattr(request.state, "log_id", None)
            if log_id is not None:
                await complete(
                    get_database(request),
                    log_id,
                    outcome(response.status_code),
                    response.status_code,
                    actor=getattr(request.state, "audit_actor", None),
                )
            return response

        return handle


def bounded_audited_route(
    *, timeout_seconds: float = 170, max_body_bytes: int = 16 * 1024 * 1024, timeout_code: str = "request_timeout"
) -> type[AuditedRoute]:
    """在审计与正文解析之前限制请求体积、时长及嵌套深度。"""

    class BoundedAuditedRoute(AuditedRoute):
        def get_route_handler(self):
            original = super().get_route_handler()

            async def bounded(request: Request):
                try:
                    async with asyncio.timeout(timeout_seconds):
                        # 限制整个请求（含上传）时间，并在审计解析前限制正文大小。
                        if request.method in {"POST", "PUT", "PATCH"}:
                            chunks, size = [], 0
                            async for chunk in request.stream():
                                size += len(chunk)
                                if size > max_body_bytes:
                                    raise TooLarge(f"配置请求不能超过 {max_body_bytes / (1024 * 1024):g} MiB")
                                chunks.append(chunk)
                            request._body = b"".join(chunks)
                        return await original(request)
                except TimeoutError:
                    raise ServiceError(
                        "处理超时，请减少本次导入来源或稍后重试",
                        status_code=504,
                        code=timeout_code,
                        headers=PUBLIC_HEADERS,
                    ) from None
                except RecursionError:
                    raise Invalid("配置嵌套过深") from None

            return bounded

    return BoundedAuditedRoute
