"""系统设置专用接口。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, JSONResponse, Response

import app.services.fleet.releases as _agent_releases
import app.services.system.cdn as _cdn_service
import app.services.system.geodata as _geodata_service
import app.services.system.notifications as _system_notifications
import app.services.system.storage as _system_storage
from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.session import clear_session_cookie, secure_transport
from app.api.v1.deps import (
    AccessStateDep,
    Admin,
    AgentReleasesStateDep,
    BackupsStateDep,
    ConfigDep,
    DatabaseDep,
    GeodataStateDep,
    NotifierStateDep,
    SecurityDep,
    StorageStateDep,
    TasksDep,
    require_admin,
)
from app.schemas import system_settings as dto
from app.schemas.authorization import LeaseSettings
from app.schemas.backups import BackupPassword, BackupView
from app.schemas.clash import SourceSecuritySettings
from app.schemas.history import HistorySettings
from app.schemas.ids import ID
from app.schemas.records import NotificationSettings, NotificationSettingsUpdate, NotificationTestResult
from app.schemas.response import ApiResponse
from app.schemas.storage import StoragePublic, StorageUpdate
from app.schemas.subscription import (
    NodeNamePreview,
    NodeNamePreviewResult,
    SubscriptionSettingsView,
    SubscriptionTemplateSettings,
)
from app.schemas.system_settings import (
    AccessSettings,
    AgentUpdateSettings,
    GeoSettings,
    SecuritySettings,
    TurnstileUpdate,
)
from app.services.clash import settings as clash_settings
from app.services.fleet.releases import scan
from app.services.identity import turnstile
from app.services.subscription import settings as subscription_settings
from app.services.system import access, history
from app.services.system import backups as backup_service
from app.services.system.settings import read_setting, write_setting


class AccessResponse(JSONResponse):
    """Release the pending switch even if ASGI send fails or the caller disconnects."""

    def __init__(self, content, state, intent, tls):
        super().__init__(content, status_code=202)
        self.access_state, self.intent, self.tls = state, intent, tls

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            await access.launch(self.access_state, self.intent, self.tls)


router = APIRouter(tags=["system-settings"], route_class=AuditedRoute, dependencies=[Depends(require_admin)])


@router.get("/settings/cdn", response_model=ApiResponse[dto.CdnSettingsView])
async def cdn_settings(database: DatabaseDep):
    return ok(await _cdn_service.get(database))


@router.put("/settings/cdn", response_model=ApiResponse[dto.CdnSettingsView])
async def save_cdn_settings(database: DatabaseDep, payload: dto.CdnSettings):
    return ok(await _cdn_service.update(database, payload))


@router.get("/settings/geodata", response_model=ApiResponse[GeoSettings])
async def geo_settings(geodata: GeodataStateDep):
    return ok((await _geodata_service.settings(geodata)).model_dump())


@router.put("/settings/geodata", response_model=ApiResponse[GeoSettings])
async def save_geo_settings(geodata: GeodataStateDep, payload: GeoSettings):
    return ok(await _geodata_service.update(geodata, payload))


@router.get("/geodata/files", response_model=ApiResponse[dto.GeoCatalogue])
async def geodata(geodata: GeodataStateDep):
    return ok(await _geodata_service.catalogue(geodata))


@router.post("/geodata/sync", status_code=202, response_model=ApiResponse[dto.GeoSyncCreated])
async def sync_geodata(geodata: GeodataStateDep, tasks: TasksDep, request: Request, claims: Admin):
    task_id = await _geodata_service.enqueue(geodata, claims["sub"], request.state.log_id)
    tasks.launch(task_id)
    return ok({"syncing": True, "task_id": task_id})


@router.get("/geodata/location", response_model=ApiResponse[dto.GeoLocation])
async def location(geodata: GeodataStateDep):
    return ok(await _geodata_service.locate(geodata))


@router.get("/settings/turnstile", response_model=ApiResponse[dto.TurnstileSettings])
async def turnstile_settings(database: DatabaseDep):
    return ok(turnstile.public_settings(*await turnstile.read(database)))


@router.put("/settings/turnstile", response_model=ApiResponse[dto.TurnstileSaved])
async def save_turnstile_settings(
    database: DatabaseDep, payload: TurnstileUpdate, request: Request, response: Response
):
    result = await turnstile.update(database, payload)
    if result["sessions_revoked"]:
        clear_session_cookie(request, response)
    return ok(result)


@router.get("/settings/security", response_model=ApiResponse[SecuritySettings])
async def security_settings(security: SecurityDep):
    return ok(security.config.model_dump())


@router.put("/settings/security", response_model=ApiResponse[SecuritySettings])
async def save_security_settings(security: SecurityDep, payload: SecuritySettings):
    return ok(await security.update(payload))


@router.put("/settings/agent-releases", response_model=ApiResponse[AgentUpdateSettings])
async def save_update_settings(agent_releases: AgentReleasesStateDep, payload: AgentUpdateSettings):
    return ok(await _agent_releases.update(agent_releases, payload))


@router.get("/agent-releases", response_model=ApiResponse[dto.AgentReleaseStatus])
async def releases(agent_releases: AgentReleasesStateDep):
    return ok(await _agent_releases.status(agent_releases))


@router.post("/agent-releases/check", response_model=ApiResponse[dto.AgentReleaseStatus])
async def check_release(agent_releases: AgentReleasesStateDep):
    return ok(await _agent_releases.check(agent_releases))


@router.get("/settings/access", response_model=ApiResponse[dto.AccessState])
async def access_settings(access_state: AccessStateDep, config: ConfigDep):
    return ok(await access.get_state(access_state.db, config.server, access_state.listener.tls_map))


@router.put("/settings/access", status_code=202, response_model=ApiResponse[dto.AccessState])
async def save_access(
    access_state: AccessStateDep,
    payload: AccessSettings,
    request: Request,
):
    value, intent, tls = await access.prepare(access_state, payload, request.state.log_id)
    response = AccessResponse(
        ok(dto.AccessState.model_validate(value)).model_dump(mode="json"), access_state, intent, tls
    )
    if payload.https_enabled != secure_transport(request):
        clear_session_cookie(request, response)
    return response


@router.get("/settings/history", response_model=ApiResponse[HistorySettings])
async def history_settings(db: DatabaseDep):
    return ok((await history.settings(db)).model_dump())


@router.put("/settings/history", response_model=ApiResponse[HistorySettings])
async def update_history_settings(db: DatabaseDep, payload: HistorySettings):
    return ok(await history.update(db, payload))


@router.get("/settings/xray-lease", response_model=ApiResponse[LeaseSettings])
async def lease_settings(db: DatabaseDep):
    return ok((await read_setting(db, "xray.lease", LeaseSettings)).model_dump())


@router.put("/settings/xray-lease", response_model=ApiResponse[LeaseSettings])
async def save_lease_settings(db: DatabaseDep, payload: LeaseSettings):
    current = await read_setting(db, "xray.lease", LeaseSettings)
    merged = current.model_copy(update=payload.model_dump(exclude_unset=True))
    return ok((await write_setting(db, "xray.lease", merged)).model_dump())


@router.get("/settings/storage", response_model=ApiResponse[StoragePublic])
async def get_storage(storage: StorageStateDep):
    return ok(await _system_storage.public(storage))


@router.put("/settings/storage", response_model=ApiResponse[StoragePublic])
async def update_storage(storage: StorageStateDep, releases: AgentReleasesStateDep, payload: StorageUpdate):
    saved = await _system_storage.update(storage, payload)
    await scan(releases)
    return ok(saved)


@router.get("/settings/notifications", response_model=ApiResponse[NotificationSettings])
async def settings(
    notifier: NotifierStateDep,
):
    return ok(await _system_notifications.settings(notifier))


@router.put("/settings/notifications", response_model=ApiResponse[NotificationSettings])
async def settings_update(
    payload: NotificationSettingsUpdate,
    notifier: NotifierStateDep,
):
    return ok(await _system_notifications.save_settings(notifier, payload.model_dump(exclude_unset=True)))


@router.post("/settings/notifications/test", response_model=ApiResponse[NotificationTestResult])
async def test_notification(notifier: NotifierStateDep):
    return ok(await _system_notifications.send_test(notifier))


@router.get("/backups", response_model=ApiResponse[list[BackupView]])
async def list_backups(backups: BackupsStateDep):
    return ok(await backup_service.list_items(backups))


@router.post("/backups", response_model=ApiResponse[BackupView])
async def create_backup(payload: BackupPassword, backups: BackupsStateDep, actor: Admin, request: Request):
    return ok(await backup_service.create(backups, actor["sub"], request.state.log_id, payload.passphrase))


@router.get("/backups/{backup_id}/download")
async def download_backup(backups: BackupsStateDep, backup_id: ID):
    return FileResponse(
        backup_service.get_path(backups, backup_id),
        filename=f"{backup_id}{backup_service.BACKUP_SUFFIX}",
        media_type="application/octet-stream",
    )


@router.delete("/backups/{backup_id}", response_model=ApiResponse[None])
async def delete_backup(backups: BackupsStateDep, backup_id: ID):
    backup_service.delete(backups, backup_id)
    return ok(None)


@router.get("/settings/clash", response_model=ApiResponse[SourceSecuritySettings])
async def get_clash_settings(database: DatabaseDep):
    return ok((await clash_settings.source_settings(database)).model_dump())


@router.put("/settings/clash", response_model=ApiResponse[SourceSecuritySettings])
async def save_clash_settings(database: DatabaseDep, payload: SourceSecuritySettings):
    return ok((await clash_settings.update_source_settings(database, payload)).model_dump())


@router.get("/settings/user-subscription", response_model=ApiResponse[SubscriptionSettingsView])
async def get_user_subscription_settings(database: DatabaseDep):
    return ok(await subscription_settings.get(database))


@router.put("/settings/user-subscription", response_model=ApiResponse[SubscriptionSettingsView])
async def save_user_subscription_settings(database: DatabaseDep, payload: SubscriptionTemplateSettings):
    return ok(await subscription_settings.update(database, payload))


@router.post("/settings/user-subscription/node-name-preview", response_model=ApiResponse[NodeNamePreviewResult])
async def preview_subscription_node_names(database: DatabaseDep, payload: NodeNamePreview):
    return ok(
        await subscription_settings.preview_names(
            database, payload.node_name_template, prefix=payload.node_name_prefix, suffix=payload.node_name_suffix
        )
    )
