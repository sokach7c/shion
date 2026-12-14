"""Agent exchanges, authorization grants and idempotent publication delivery."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from typing import TYPE_CHECKING

from loguru import logger
from sqlalchemy import select

import app.services.fleet.clients as _clients_service
import app.services.system.geodata as _geodata_service
import app.services.xray.policies as authorization_service
from app.common.errors import Conflict, Invalid, NotFound, ServiceError
from app.models import XrayPublication
from app.schemas.ids import canonical_id
from app.services.fleet.transport import LIMIT, pack
from app.services.xray import queries
from app.services.xray.geodata import manual_download_pending, needed_kinds, requirements

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


GEODATA_RESEND_SECONDS = 300


FALLBACK_SYNC_SECONDS = 60


def _geodata_due(state: XrayState, cid, geo_config, kinds=("geoip", "geosite")):
    """需要下发 GEO 配置时返回下发记录，否则返回 None。

    配置变化、WS 连接更换、最近观测未就绪或距上次下发超过间隔时重新下发；下发幂等。
    """
    digest = hashlib.sha256(json.dumps(geo_config, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    peer = state.transport.peers.get(cid)
    connection = id(peer) if peer else None
    record = (digest, time.monotonic(), connection)
    previous = state.geodata_sent.get(cid)
    _, snapshot = state.observed.get(cid, (0, None))
    if (
        previous is None
        or previous[0] != digest
        or previous[2] != connection
        or time.monotonic() - previous[1] >= GEODATA_RESEND_SECONDS
        or snapshot is None
        or not _geodata_service.agent_ready(snapshot, geo_config, kinds)
    ):
        return record
    return None


async def current_authorization(state: XrayState, cid):
    _, snapshot = state.observed.get(cid, (0, {}))
    revisions = {snapshot[key] for key in ("cached_revision", "applied_revision") if snapshot.get(key)}
    return await authorization_service.authorization(state.authorization, cid, revisions=revisions)


def fallback_due(state: XrayState, cid):
    observed_at = state.observed.get(cid, (float("-inf"), None))[0]
    attempted_at = state.fallback_sync_at.get(cid, float("-inf"))
    return time.monotonic() - max(observed_at, attempted_at) >= FALLBACK_SYNC_SECONDS


async def sync(state: XrayState, cid, *, manual=False, fallback=False):
    from app.services.xray import service as operations

    operation = operations.lock(state, cid)
    if fallback and (operation.locked() or not fallback_due(state, cid)):
        return
    async with operation:
        try:
            client = await _clients_service.get(state.clients, cid)
        except NotFound:
            return
        if not client.enabled:
            return
        if fallback:
            if not fallback_due(state, cid):
                return
            state.fallback_sync_at[cid] = time.monotonic()
        async with state.db.session() as session:
            if await operations.busy(session, cid, allow_sync_task=manual):
                return
            p = await queries.latest(session, XrayPublication, cid)
            force = await manual_download_pending(session, cid)
            _, snapshot = state.observed.get(cid, (0, {}))
            kinds = set(snapshot.get("geodata_needed", []))
            revisions = {snapshot[key] for key in ("cached_revision", "applied_revision") if snapshot.get(key)}
            publications = (
                list(
                    await session.scalars(
                        select(XrayPublication).where(
                            XrayPublication.client_id == cid, XrayPublication.id.in_(revisions)
                        )
                    )
                )
                if revisions
                else []
            )
            if p:
                publications.append(p)
            for publication in publications:
                version = await queries.version(session, cid, publication.version)
                kinds.update(requirements(version.config, version.editor))
        try:
            grant = None
            stage = "configure_geodata"
            if kinds or force:
                geo_config = await _geodata_service.agent_configuration(state.db, cid)
                checked_kinds = [kind for kind in ("geoip", "geosite") if geo_config[kind + "_url"]] if force else kinds
                geo_sent = _geodata_due(state, cid, geo_config, checked_kinds)
                if geo_sent is not None:
                    await state.transport.call(
                        cid,
                        "POST",
                        "/api/v1/operations/geodata",
                        {"action": "configure", "config": geo_config, **({"force": True} if force else {})},
                        timeout=15,
                    )
                    state.geodata_sent[cid] = geo_sent
            stage = "read_state"
            status = await state.transport.call(cid, "GET", "/api/v1/xray", timeout=15)
            await operations.observe(state, cid, status)
            stage = "read_usage"
            try:
                usage = await state.transport.call(cid, "GET", "/api/v1/xray/authorization", timeout=15)
                stage = "ingest_usage"
                recovery = await authorization_service.ingest(state.authorization, cid, usage)
                if recovery is not None:
                    stage = "restore_ledger"
                    await state.transport.call(cid, "POST", "/api/v1/xray/ledger-recovery", recovery, timeout=30)
                    # Only the next durable usage report confirms recovery.
                    return
                stage = "compile_authorization"
                grant = await operations.current_authorization(state, cid)
                if usage.get("ledger_ack_supported") is True:
                    grant = {**grant, "ledger_ack": usage["sequence"]}
                stage = "apply_authorization"
                await state.transport.call(cid, "POST", "/api/v1/xray/authorization", grant, timeout=30)
            except ServiceError as exc:
                operations.authorization_failed(state, cid, "rpc", stage, exc)
                grant = None
            except (ValueError, TypeError, KeyError) as exc:
                operations.authorization_failed(state, cid, "rpc", stage, exc)
                raise
            else:
                operations.authorization_recovered(state, cid, "rpc")
            stage = "read_state"
            status = await state.transport.call(cid, "GET", "/api/v1/xray", timeout=15)
            stage = "observe_state"
            await operations.observe(state, cid, status)

            if grant:
                # Re-read after observation so notifications reflect the current publication.
                async with state.db.session() as session:
                    notification = await operations.notification_in_session(session, cid, status)
                if notification:
                    stage = "notify_publication"
                    await state.transport.call(cid, "POST", "/api/v1/xray/notify", notification, timeout=15)
        except Exception as exc:
            operations.sync_failed(state, cid, p.id if p else "", stage, exc)
            # Mutation may have committed before a disconnect. Reconcile by reading first next time.
            state.observed.pop(cid, None)
            state.geodata_sent.pop(cid, None)
        else:
            state.failures.recovered((cid, "sync"))
            if grant is not None:
                state.sync_success[cid] = time.monotonic()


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
        if not client.enabled or not (client.agent_address or cid in state.transport.peers):
            return  # Outbound-only Agents receive notifications in their accounting response.
        seen, snapshot = state.observed.get(cid, (0, None))
        if time.monotonic() - seen > 35:
            snapshot = None
        async with state.db.session() as session:
            if await operations.busy(session, cid):
                return
            notification = await operations.notification_in_session(session, cid, snapshot)
        if notification:
            await state.transport.call(cid, "POST", "/api/v1/xray/notify", notification, timeout=10)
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
    from app.services.xray import service as operations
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
            if (
                target.enabled
                and _clients_service.is_online(state.clients, target)
                and (
                    target_id in state.transport.peers
                    or (target.agent_address and target.connection_mode != "websocket")
                )
            ):
                reachable.append(target_id)
        for index in range(0, len(reachable), 4):
            batch = reachable[index : index + 4]
            try:
                async with asyncio.timeout(10):
                    await asyncio.gather(
                        *(operations.sync(state, target_id) for target_id in batch),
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
        ids = [r["id"] for r in rows if r["online"] and (r["agent_address"] or r["id"] in state.transport.peers)]
        for index in range(0, len(ids), 4):
            await asyncio.gather(*(notify_publication(state, cid) for cid in ids[index : index + 4]))


async def pull_publication(state: XrayState, cid, payload):
    from app.services.xray import service as operations

    requested = payload.get("revision")
    if set(payload) != {"revision"} or not isinstance(requested, str) or canonical_id(requested) != requested:
        raise Invalid("发布编号无效")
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
        body = {
            "revision": publication.id,
            "config_hash": version.digest,
            "config": operations.wire_config(version.config),
        }
        # securechan-v1 adds a version byte, sequence and GCM tag (25 bytes).
        if len(pack({"publication": body})) + 25 > LIMIT:
            raise Invalid("发布载荷超过加密通道限制，请精简配置或授权")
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
        # _await_command waits WITH this lock held. Deliver/acknowledge its command
        # without acquiring it, but never write the ledger or issue a competing grant.
        return operations.command_response(
            state.commands.get(cid), payload.get("receipt"), {"geodata": geo_config}, runtime
        )
    async with operation:
        # A request authenticated before deletion must not recreate its authorization row.
        client = await _clients_service.get(state.clients, cid)
        if not client.enabled:
            raise Conflict("客户端已停用", code="client_disabled")
        await operations.observe(state, cid, runtime)
        grant = None
        recovery = None
        authorization_error = ""
        authorization_code = ""
        stage = "ingest_usage"
        try:
            recovery = await authorization_service.ingest(state.authorization, cid, payload.get("usage"))
            stage = "compile_authorization"
            if recovery is None:
                grant = await operations.current_authorization(state, cid)
                if payload.get("usage", {}).get("ledger_ack_supported") is True:
                    grant = {**grant, "ledger_ack": payload["usage"]["sequence"]}
        except (ServiceError, ValueError, TypeError, KeyError) as exc:
            operations.authorization_failed(state, cid, "agent_sync", stage, exc)
            authorization_error = "授权或账本需要核对，管理通道仍可用"
            authorization_code = exc.code if isinstance(exc, ServiceError) else "invalid_authorization_report"
        else:
            if recovery is None:
                operations.authorization_recovered(state, cid, "agent_sync")
        result = {
            "authorization": grant,
            "authorization_error": authorization_error,
            "authorization_error_code": authorization_code,
            "geodata": geo_config,
        }
        if recovery is not None:
            result["ledger_recovery"] = recovery
        command = state.commands.get(cid)
        operations.command_response(command, payload.get("receipt"), result, runtime)
        if grant and not command:
            async with state.db.session() as session:
                if not await operations.busy(session, cid, allow_sync_task=cid in state.manual_syncs):
                    notification = await operations.notification_in_session(session, cid, payload["state"])
                    if notification:
                        result["notification"] = notification
        # Nothing that can await/fail or discard the grant follows this point.
        if grant is not None and recovery is None:
            state.sync_success[cid] = time.monotonic()
        return result
