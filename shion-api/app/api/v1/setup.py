"""First-boot setup and online backup restore endpoints."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.session import clear_session_cookie, require_same_origin, set_session_cookie
from app.api.v1.deps import resources
from app.common.errors import Conflict, Invalid, TooLarge
from app.schemas.auth import SessionRecord
from app.schemas.backups import validate_passphrase
from app.schemas.response import ApiResponse
from app.schemas.setup import RestoreResult, SetupInitializeRequest, SetupStatus, normalize_public_origin
from app.services.identity import auth as auth_service
from app.services.system import backups
from app.services.system import setup as setup_service

router = APIRouter(prefix="/setup", tags=["setup"], route_class=AuditedRoute)


@router.get("/status", response_model=ApiResponse[SetupStatus])
async def setup_status(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return ok(await setup_service.status(resources(request)))


@router.post("/initialize", dependencies=[Depends(require_same_origin)], response_model=ApiResponse[SessionRecord])
async def setup_initialize(payload: SetupInitializeRequest, request: Request, response: Response):
    token, data = await setup_service.initialize_system(resources(request), payload)
    request.state.audit_actor = data["user"]
    set_session_cookie(request, response, token, data["expires_at"])
    return ok(data)


@router.post("/restore", dependencies=[Depends(require_same_origin)], response_model=ApiResponse[RestoreResult])
async def setup_restore(
    request: Request,
    response: Response,
    setup_token: str = Header(alias="X-Shion-Setup-Token", max_length=128),
    backup_password: str = Header(alias="X-Shion-Backup-Passphrase", max_length=3072),
    public_url: str = Query(default="", max_length=2048),
):
    state = resources(request)
    if await auth_service.is_initialized(state.database):
        raise Conflict("系统已完成初始化，无法在线恢复备份", code="already_initialized")
    setup_service.verify_token(state.database.data_dir, setup_token)
    if state.database.config.type == "postgresql":
        raise Conflict(setup_service.OFFLINE_RESTORE, code="offline_restore_required")
    try:
        passphrase = validate_passphrase(unquote(backup_password, errors="strict"))
        normalized_url = normalize_public_origin(public_url, allow_empty=True)
    except ValueError as error:
        raise Invalid(str(error)) from None

    state.database.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, raw_path = tempfile.mkstemp(
        dir=state.database.data_dir, prefix=".setup-upload-", suffix=backups.BACKUP_SUFFIX
    )
    upload_path = Path(raw_path)
    total = 0
    try:
        with os.fdopen(descriptor, "wb") as handle:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > backups.LIMIT:
                    raise TooLarge(f"备份文件不能超过 {backups.LIMIT // (1024 * 1024)} MiB")
                handle.write(chunk)
        if total == 0:
            raise Invalid("请上传有效的 .shionbak 备份文件")
        result = await setup_service.restore_from_backup(
            state,
            upload_path,
            setup_token=setup_token,
            passphrase=passphrase,
            public_url_override=normalized_url,
            source_ip=request.client.host if request.client else None,
        )
    finally:
        if upload_path.exists():
            upload_path.unlink(missing_ok=True)
    clear_session_cookie(request, response)
    return ok(result)
