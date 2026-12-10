"""HTTP dependencies extract identity and runtime resources, never business services."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Annotated, Any

from fastapi import Depends
from starlette.requests import HTTPConnection

from app.api.session import require_same_origin, session_cookie
from app.common.errors import Conflict, Forbidden, Unauthorized
from app.common.permissions import PROFILE_VIEW, SYSTEM_MANAGE, USERS_MANAGE
from app.core.database import Database
from app.core.portal import PORTAL_API
from app.lifecycle import RuntimeState
from app.schemas.config import AppConfig
from app.services.certificates.service import CertificateState
from app.services.clash.service import ClashState
from app.services.fleet.clients import ClientState
from app.services.fleet.fake_sites import FakeSiteState
from app.services.fleet.master_migration import MigrationState
from app.services.fleet.releases import ReleaseState
from app.services.fleet.tools import ToolState
from app.services.fleet.transport import TransportState
from app.services.fleet.upgrades import UpgradeState
from app.services.identity import auth as auth_service
from app.services.identity.auth import AuthState
from app.services.identity.security import SecurityState
from app.services.observability.alerts import AlertState
from app.services.observability.metrics import MetricsState
from app.services.plans.service import PlanResources
from app.services.subscription.personal import SubscriptionResources
from app.services.system.access import AccessState, public_url
from app.services.system.backups import BackupState
from app.services.system.geodata import GeoDataState
from app.services.system.notifications import NotificationState
from app.services.system.storage import StorageState
from app.services.system.tasks import TaskState
from app.services.xray.external_nodes import NodeState
from app.services.xray.service import XrayState
from app.services.xray.warp import WarpState


def resources(connection: HTTPConnection) -> RuntimeState:
    return connection.app.state.resources


def _resource[T](name: str, _: type[T]) -> Callable[[HTTPConnection], T]:
    """Accessor for one RuntimeState attribute; named so tests can override it by identity."""

    def get(connection: HTTPConnection) -> T:
        return getattr(resources(connection), name)

    get.__name__ = get.__qualname__ = f"{name}_state"
    return get


get_database = _resource("database", Database)
get_auth_state = _resource("auth", AuthState)
tasks_state = _resource("tasks", TaskState)
storage_state = _resource("storage", StorageState)
notifications_state = _resource("notifications", NotificationState)
access_state = _resource("access", AccessState)
security_state = _resource("security", SecurityState)
clients_state = _resource("clients", ClientState)
transport_state = _resource("transport", TransportState)
releases_state = _resource("releases", ReleaseState)
upgrades_state = _resource("upgrades", UpgradeState)
migration_state = _resource("migration", MigrationState)
geodata_state = _resource("geodata", GeoDataState)
external_nodes_state = _resource("external_nodes", NodeState)
xray_state = _resource("xray", XrayState)
bootstrap_slots_state = _resource("bootstrap_slots", asyncio.Semaphore)
metrics_state = _resource("metrics", MetricsState)
alerts_state = _resource("alerts", AlertState)
certificates_state = _resource("certificates", CertificateState)
fake_sites_state = _resource("fake_sites", FakeSiteState)
warp_state = _resource("warp", WarpState)
tools_state = _resource("tools", ToolState)
backups_state = _resource("backups", BackupState)
plans_resources = _resource("plans", PlanResources)
subscription_resources = _resource("subscription", SubscriptionResources)
clash_state = _resource("clash", ClashState)

DatabaseDep = Annotated[Database, Depends(get_database)]
AuthStateDep = Annotated[AuthState, Depends(get_auth_state)]
TasksDep = Annotated[TaskState, Depends(tasks_state)]
StorageStateDep = Annotated[StorageState, Depends(storage_state)]
NotifierStateDep = Annotated[NotificationState, Depends(notifications_state)]
AccessStateDep = Annotated[AccessState, Depends(access_state)]
SecurityDep = Annotated[SecurityState, Depends(security_state)]
ClientsStateDep = Annotated[ClientState, Depends(clients_state)]
TransportDep = Annotated[TransportState, Depends(transport_state)]
AgentReleasesStateDep = Annotated[ReleaseState, Depends(releases_state)]
AgentUpgradeStateDep = Annotated[UpgradeState, Depends(upgrades_state)]
MasterMigrationStateDep = Annotated[MigrationState, Depends(migration_state)]
GeodataStateDep = Annotated[GeoDataState, Depends(geodata_state)]
ExternalNodeStateDep = Annotated[NodeState, Depends(external_nodes_state)]
XrayStateDep = Annotated[XrayState, Depends(xray_state)]
BootstrapSlotsDep = Annotated[asyncio.Semaphore, Depends(bootstrap_slots_state)]
MetricsStateDep = Annotated[MetricsState, Depends(metrics_state)]
AlertsStateDep = Annotated[AlertState, Depends(alerts_state)]
CertificatesStateDep = Annotated[CertificateState, Depends(certificates_state)]
FakeSitesStateDep = Annotated[FakeSiteState, Depends(fake_sites_state)]
WarpStateDep = Annotated[WarpState, Depends(warp_state)]
ToolsStateDep = Annotated[ToolState, Depends(tools_state)]
BackupsStateDep = Annotated[BackupState, Depends(backups_state)]
PlansResourcesDep = Annotated[PlanResources, Depends(plans_resources)]
SubscriptionResourcesDep = Annotated[SubscriptionResources, Depends(subscription_resources)]
ClashStateDep = Annotated[ClashState, Depends(clash_state)]


async def authenticate(connection: HTTPConnection) -> dict[str, Any]:
    cached = getattr(connection.state, "authenticated_claims", None)
    if cached is not None:
        return cached
    portal = bool(connection.scope.get("shion.portal")) or connection.headers.get("x-shion-portal") == "1"
    if portal and connection.scope.get("path") not in PORTAL_API:
        raise Forbidden("订阅门户无权访问此接口")
    if portal:
        connection.scope["shion.portal"] = True
    claims = await auth_service.verify(
        get_auth_state(connection),
        connection.cookies.get(session_cookie(connection), ""),
        "portal_link" if portal else "console",
    )
    expected = connection.headers.get("x-shion-session")
    if expected is not None and expected != claims["session_id"]:
        raise Forbidden("登录状态已变化，请刷新页面", headers={"X-Shion-Session-Changed": "1"})
    if connection.scope["type"] == "http" and connection.scope["method"] not in {"GET", "HEAD", "OPTIONS"}:
        require_same_origin(connection)
        # Logout intentionally needs only same-origin verification, including expired sessions.
        if connection.scope["path"] != "/api/v1/auth/logout":
            auth_service.verify_csrf(claims, connection.headers.get("x-csrf-token", ""))
    connection.state.authenticated_claims = claims
    # Lets the camouflage gate tell a real portal session from an anti-probe request.
    connection.scope["shion.authenticated"] = True
    return claims


AuthClaimsDep = Annotated[dict[str, Any], Depends(authenticate)]


async def require_profile(claims: AuthClaimsDep) -> None:
    auth_service.require_permission(claims, PROFILE_VIEW, "没有个人资料访问权限")


async def logout_claims(connection: HTTPConnection) -> dict[str, Any] | None:
    require_same_origin(connection)
    try:
        return await authenticate(connection)
    except Unauthorized:
        return None  # Expired/missing sessions can still clear the browser cookie.


LogoutClaimsDep = Annotated[dict[str, Any] | None, Depends(logout_claims)]


async def require_users_manage(claims: AuthClaimsDep) -> None:
    auth_service.require_permission(claims, USERS_MANAGE, "没有用户管理权限")


async def require_admin(claims: AuthClaimsDep) -> dict[str, Any]:
    return auth_service.require_permission(claims, SYSTEM_MANAGE, "没有系统管理权限")


Admin = Annotated[dict[str, Any], Depends(require_admin)]


def config_state(connection: HTTPConnection) -> AppConfig:
    return connection.app.state.config


ConfigDep = Annotated[AppConfig, Depends(config_state)]


async def origin(connection: HTTPConnection) -> str:
    configured = await public_url(get_database(connection))
    if not configured:
        raise Conflict("请先在系统设置中配置公共访问地址", code="public_url_required")
    app = connection.scope.get("app")
    base_path = app.state.config.server.base_path if app is not None and hasattr(app.state, "config") else ""
    return configured.rstrip("/") + base_path


OriginDep = Annotated[str, Depends(origin)]
