"""Agent exchanges, authorization grants and idempotent publication delivery."""

from __future__ import annotations

import asyncio
import base64
import gzip
import time
from typing import TYPE_CHECKING

from loguru import logger

import app.services.fleet.clients as _clients_service
import app.services.system.geodata as _geodata_service
import app.services.xray.policies as authorization_service
from app.common.errors import Conflict, Invalid, NotFound, ServiceError
from app.models import XrayPublication
from app.schemas.ids import canonical_id
from app.services.fleet.transport import LIMIT, pack
from app.services.xray import queries
from app.services.xray.geodata import manual_download_pending, needed_kinds

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


async def current_authorization(state: XrayState, cid):
    return await authorization_service.authorization(state.authorization, cid)


async def notification_in_session(db, cid, snapshot):
    from app.services.xray import service as operations

    publication = await queries.latest(db, XrayPublication, cid)
    if (
        not operations.resumable_publication(publication)
        or snapshot
        and publication.status != "unknown"
        and snapshot.get("desired_revision") == publication.id
    ):
        return None
    version = await queries.version(db, cid, publication.version)
    return {"revision": publication.id, "config_hash": version.digest}


async def notify_publication(state: XrayState, cid):
    """Repeat notifications safely; only the Agent can confirm receipt/execution."""
    from app.services.xray import service as operations

    if operations.lock(state, cid).locked():
        return
    try:
        client = await _clients_service.get(state.clients, cid)
        if cid not in state.transport.peers or not _clients_service.is_online(state.clients, client):
            return
        seen, snapshot = state.observed.get(cid, (0, None))
        if time.monotonic() - seen > 35:
            snapshot = None
        async with state.db.session() as session:
            if await operations.busy(session, cid):
                return
            if not await operations.notification_in_session(session, cid, snapshot):
                return
        await state.transport.xray_wake(cid)
    except Exception as exc:
        # A lost notice has no execution semantics and must not mark a publication failed/unknown.
        logger.debug("发布通知等待重试 client_id={} error_type={}", cid, type(exc).__name__)


async def sync_route_targets(state: XrayState, cid):
    """Best-effort sync of updated route_client grants to referenced relay targets.

    Protected publications include both the newly published pending version and the
    currently applied version, so newly added relay targets receive route_client
    immediately while removed targets keep their existing grant until the caller
    applies and their next periodic sync revokes it.
    """
    from app.services.xray.resources import requested

    if state.tasks.closing:
        return
    try:
        async with state.db.session() as session:
            publications = [row for row in await queries.protected_publications(session) if row.client_id == cid]
            pairs = {(row.client_id, row.version) for row in publications}
            versions = await queries.versions_by_pair(session, pairs)
            target_ids = sorted(
                {
                    ref["clientId"]
                    for version in versions.values()
                    for mode, ref in requested(version.editor)
                    if mode == "proxy" and ref.get("clientId") and ref["clientId"] != cid
                }
            )
        if not target_ids:
            return
        reachable = []
        for target_id in target_ids:
            try:
                target = await _clients_service.get(state.clients, target_id)
            except NotFound:
                continue
            if target_id in state.transport.peers and _clients_service.is_online(state.clients, target):
                reachable.append(target_id)

        async def sync_target(target_id):
            if await state.transport.xray_wake(target_id):
                # Let the relay fetch its credentials before the caller pulls.
                await asyncio.sleep(0.25)

        for index in range(0, len(reachable), 4):
            batch = reachable[index : index + 4]
            try:
                async with asyncio.timeout(10):
                    await asyncio.gather(
                        *(sync_target(target_id) for target_id in batch),
                        return_exceptions=True,
                    )
            except TimeoutError:
                logger.debug("中继目标授权同步超时 caller_id={} targets={}", cid, batch)
    except Exception as exc:
        logger.debug("中继目标授权同步跳过 caller_id={} error_type={}", cid, type(exc).__name__)


async def notify_published(state: XrayState, cid):
    """Sync relay targets' route credentials first, then notify the publishing client."""
    from app.services.xray import service as operations

    await sync_route_targets(state, cid)
    await operations.notify_publication(state, cid)


async def notify_pending(state: XrayState):
    if state.scan_lock.locked():
        return
    async with state.scan_lock:
        rows = await _clients_service.list_items(state.clients)
        ids = [r["id"] for r in rows if r["online"] and r["id"] in state.transport.peers]
        for index in range(0, len(ids), 4):
            await asyncio.gather(*(notify_publication(state, cid) for cid in ids[index : index + 4]))


async def pull_publication(state: XrayState, cid, payload):
    from app.services.xray import service as operations

    requested = payload.get("revision")
    if (
        set(payload) - {"revision", "encoding"}
        or not isinstance(requested, str)
        or canonical_id(requested) != requested
    ):
        raise Invalid("发布编号无效")
    if "encoding" in payload and payload["encoding"] != "gzip":
        raise Invalid("发布编码无效")
    result: dict[str, object] = {"publication": None}
    if operations.lock(state, cid).locked():
        return result
    async with operations.lock(state, cid):
        async with state.db.session() as session:
            if await operations.busy(session, cid, allow_sync_task=cid in state.manual_syncs):
                return result
            publication = await queries.latest(session, XrayPublication, cid)
            if not operations.resumable_publication(publication) or publication.id != requested:
                return result
            version = await queries.version(session, cid, publication.version)
        # Fetches are read-only/retryable. Authorization travels independently.
        body = {"revision": publication.id, "config_hash": version.digest}
        config = operations.wire_config(version.config)
        if payload.get("encoding") == "gzip" and len(raw := config.encode()) > 4096:
            body["config_gzip"] = base64.b64encode(gzip.compress(raw, compresslevel=1)).decode("ascii")
        else:
            body["config"] = config
        if len(pack({"publication": body})) > LIMIT:
            raise Invalid("发布载荷超过 WebSocket 帧限制，请精简配置或授权")
        result["publication"] = body
    return result


async def exchange(state: XrayState, cid, payload):
    from app.services.xray import service as operations

    if not isinstance(payload, dict):
        raise Invalid("Xray 同步消息无效")
    if "geodata_request" in payload:
        request = payload["geodata_request"]
        if not isinstance(request, dict) or set(request) != {"kinds"}:
            raise Invalid("GEO 配置请求无效", code="invalid_geodata_request")
        needed_kinds(request["kinds"], nonempty=True)
        return {"geodata": await _geodata_service.agent_configuration(state.db, cid)}
    if "revision" in payload:
        return await pull_publication(state, cid, payload)
    if not isinstance(payload.get("state"), dict):
        raise Invalid("Xray 同步消息无效")
    kinds = needed_kinds(payload.get("geodata_needed", []))
    async with state.db.session() as session:
        force = await manual_download_pending(session, cid)
    geo_config = await _geodata_service.agent_configuration(state.db, cid) if kinds or force else None
    if force and geo_config is not None:
        geo_config = {**geo_config, "force": True}
    runtime = {**payload["state"], "geodata_needed": kinds}
    operation = operations.lock(state, cid)
    if operation.locked():
        return {"geodata": geo_config}
    async with operation:
        # A request authenticated before deletion must not recreate its authorization row.
        client = await _clients_service.get(state.clients, cid)
        if not client.enabled:
            raise Conflict("客户端已停用", code="client_disabled")
        await operations.observe(state, cid, runtime)
        grant = None
        authorization_code = ""
        stage = "ingest_usage"
        try:
            if "usage" in payload:
                try:
                    await authorization_service.ingest(state.authorization, cid, payload["usage"])
                except Conflict as exc:
                    # Return a full grant so the Agent can realign with committed usage.
                    operations.authorization_failed(state, cid, "agent_sync", stage, exc)
                    authorization_code = exc.code
            stage = "compile_authorization"
            compiled = await operations.current_authorization(state, cid)
            grant = compiled if authorization_code else authorization_service.negotiated_grant(compiled, payload)
        except (ServiceError, ValueError, TypeError, KeyError) as exc:
            operations.authorization_failed(state, cid, "agent_sync", stage, exc)
            authorization_code = exc.code if isinstance(exc, ServiceError) else "invalid_authorization_report"
        if not authorization_code:
            operations.authorization_recovered(state, cid, "agent_sync")
        result = {
            "authorization": grant,
            "authorization_error": "授权或账本需要核对，管理通道仍可用" if authorization_code else "",
            "authorization_error_code": authorization_code,
            "geodata": geo_config,
        }
        if grant:
            async with state.db.session() as session:
                if not await operations.busy(session, cid, allow_sync_task=cid in state.manual_syncs):
                    notification = await operations.notification_in_session(session, cid, payload["state"])
                    if notification:
                        result["notification"] = notification
        # Nothing that can await/fail or discard the grant follows this point.
        if grant is not None and not authorization_code:
            state.sync_success[cid] = time.monotonic()
        return result
