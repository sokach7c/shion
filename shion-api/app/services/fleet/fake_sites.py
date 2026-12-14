"""Website catalog and explicit, receipt-confirmed Agent deployments."""

import asyncio
import hashlib
import hmac
import time
from functools import partial

import httpx
from loguru import logger
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import AgentResponseError, Conflict, Invalid, NotFound, ServiceError, Unauthorized
from app.core.blocking import run_blocking
from app.core.vault import derive_key
from app.models import (
    CertificateExecution,
    CertificateTarget,
    Client,
    ClientFakeSite,
    Log,
    Task,
    XrayPublication,
    XrayVersion,
)
from app.models.base import new_id, utc_now
from app.services.certificates import websites
from app.services.certificates._execution import skip_unsent
from app.services.fleet import clients as _clients_service
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.fleet.maintenance import client_task, maintenance_busy
from app.services.system.access import public_url
from app.services.system.tasks import TaskFailure
from app.services.xray import service as xray_service

LIVE_CACHE_TTL_SECONDS = 15.0
AUTO_RECONCILE_ERROR_CODES = frozenset(
    {
        "execution_interrupted",
        "fake_site_operation_failed",
        "operation_unconfirmed",
    }
)

ACCESS_FIELDS = (
    "address",
    "port",
    "https",
    "domain",
    "https_address",
    "https_port",
    "certificate_id",
    "auto_update",
    "version_id",
    "fingerprint",
    "certificate_name",
    "expires_at",
    "untrusted",
    "execution_id",
)
REPORT_FIELDS = (
    "status",
    "address",
    "port",
    "enabled",
    "running",
    "digest",
    "error_code",
    "removed",
    "https_running",
    "certificate_status",
    "tls_status",
)


class FakeSiteState:
    def __init__(self, db, clients, tasks, xray, certificates, *, base_path: str = ""):
        self.db, self.clients, self.tasks, self.xray, self.certificates = db, clients, tasks, xray, certificates
        self.base_path = base_path
        self.repo_lock = asyncio.Lock()
        self.live_cache: dict[str, tuple[float, str, dict]] = {}
        self.reconciled_ops: dict[str, str] = {}
        self.reconcile_cursor: str | None = None
        tasks.register(
            "fake_sites.sync",
            partial(repository.run, self),
            label="同步伪装站点仓库",
            timeout=300,
            settle=repository.settle,
        )
        self.secret = derive_key("fake-site-download")
        tasks.register(
            "fake_sites.operation",
            partial(run, self),
            label="网站操作",
            timeout=240,
            **client_task(settle=settle_operation),
        )
        clients.removal_guards.append(protect_client_removal)
        clients.delete_in_session.append(delete_client_records)
        _clients_service.on_disconnect(clients, partial(_clear_client_cache, self))
        _clients_service.on_delete(clients, partial(_clear_client_cache, self))


def _drop_live_cache(state: FakeSiteState, cid: str) -> None:
    cache = getattr(state, "live_cache", None)
    if cache is not None:
        cache.pop(cid, None)


def _mark_reconciled_op(state: FakeSiteState, cid: str, oid: str) -> None:
    ops = getattr(state, "reconciled_ops", None)
    if ops is not None:
        ops[cid] = oid


def _clear_reconciled_op(state: FakeSiteState, cid: str) -> None:
    ops = getattr(state, "reconciled_ops", None)
    if ops is not None:
        ops.pop(cid, None)


async def _clear_client_cache(state: FakeSiteState, cid: str) -> None:
    _drop_live_cache(state, cid)
    _clear_reconciled_op(state, cid)


def active_binding():
    return (
        ClientFakeSite.status.in_(["confirmed", "pending", "running"])
        | ClientFakeSite.site_id.is_not(None)
        | (func.coalesce(ClientFakeSite.result["applied_digest"].as_string(), "") != "")
    )


async def delete_client_records(db: AsyncSession, cid):
    await db.execute(
        sql_delete(CertificateTarget).where(
            CertificateTarget.client_id == cid, CertificateTarget.managed_site_id.is_not(None)
        )
    )
    await db.execute(sql_delete(ClientFakeSite).where(ClientFakeSite.client_id == cid, ~active_binding()))


async def protect_client_removal(db: AsyncSession, cid):
    if await db.scalar(select(ClientFakeSite.id).where(ClientFakeSite.client_id == cid, active_binding())):
        raise Conflict("请先移除客户端伪装站并确认结果")


def public_report(result):
    report = {key: result[key] for key in REPORT_FIELDS if key in result}
    report["access"] = {key: result.get("access", {})[key] for key in ACCESS_FIELDS if key in result.get("access", {})}
    return report


async def binding(db: AsyncSession, cid):
    return await db.scalar(select(ClientFakeSite).where(ClientFakeSite.client_id == cid))


async def _build_client_site_item(session: AsyncSession, cid: str, row: ClientFakeSite) -> dict:
    item = {
        key: getattr(row, key)
        for key in (
            "id",
            "site_id",
            "pending_site_id",
            "address",
            "port",
            "operation_id",
            "status",
            "result",
            "updated_at",
            "desired_access",
            "applied_access",
        )
    }
    eid = row.desired_access.get("execution_id")
    execution = await session.get(CertificateExecution, eid) if eid else None
    item["certificate_installation"] = (
        {key: getattr(execution, key) for key in ("status", "file_status", "error_code")} if execution else None
    )
    item["syncing"] = await maintenance_busy(session, cid)
    return item


async def _fetch_live_status(state: FakeSiteState, cid: str, instance_id: str) -> tuple[dict | None, dict]:
    try:
        client = await _clients_service.get(state.clients, cid)
    except NotFound:
        _drop_live_cache(state, cid)
        return None, {"status": "unknown"}
    if not client.enabled:
        _drop_live_cache(state, cid)
        return None, {"status": "unknown"}
    payload = {"action": "status", "instance_id": instance_id}
    direct = bool(cid in state.xray.transport.peers or (client.agent_address and client.connection_mode != "websocket"))
    raw = None
    if direct:
        try:
            raw = await state.xray.transport.call(cid, "POST", "/api/v1/operations/fake_site", payload, timeout=10)
        except (ConnectionError, TimeoutError, ServiceError, httpx.HTTPError):
            _drop_live_cache(state, cid)
            return None, {"status": "unknown"}
    else:
        if not _clients_service.is_online(state.clients, client):
            _drop_live_cache(state, cid)
            return None, {"status": "unknown"}
        guard = xray_service.lock(state.xray, cid)
        if guard.locked():
            cached = getattr(state, "live_cache", {}).get(cid)
            if cached and cached[1] == instance_id and time.monotonic() - cached[0] <= LIVE_CACHE_TTL_SECONDS:
                return None, dict(cached[2])
            return None, {"status": "unknown"}
        try:
            async with guard:
                raw = await rpc(state, cid, payload, 15)
        except (ConnectionError, TimeoutError, ServiceError, httpx.HTTPError):
            _drop_live_cache(state, cid)
            return None, {"status": "unknown"}
    if not isinstance(raw, dict):
        _drop_live_cache(state, cid)
        return None, {"status": "unknown"}
    live = public_report(raw)
    cache = getattr(state, "live_cache", None)
    if cache is not None:
        cache[cid] = (time.monotonic(), instance_id, live)
    return raw, live


async def client_state(state: FakeSiteState, cid):
    async with state.db.session() as session:
        if not await session.get(Client, cid):
            raise NotFound("客户端不存在")
        row = await binding(session, cid)
        if not row:
            _drop_live_cache(state, cid)
            return {"site": None}
        item = await _build_client_site_item(session, cid, row)
        row_id, row_oid, row_status = row.id, row.operation_id, row.status
        requested_action = (row.result or {}).get("requested_action")
    raw, live = await _fetch_live_status(state, cid, row_id)
    if (
        raw is not None
        and not item["syncing"]
        and row_oid
        and row_status in {"pending", "running", "unknown", "failed"}
        and raw.get("status") == "confirmed"
        and raw.get("instance_id") == row_id
    ):
        guard = xray_service.lock(state.xray, cid)
        if not guard.locked():
            synced = False
            try:
                async with guard:
                    if raw.get("operation_id") == row_oid:
                        await accept(state, cid, row_oid, raw)
                        synced = True
                    elif requested_action == "remove" and raw.get("removed") is True:
                        await _confirm_missing_removal(state, cid, row_id, row_oid, raw)
                        synced = True
            except Conflict:
                logger.debug("伪装网站实时状态自动对齐跳过 client_id={} operation_id={}", cid, row_oid)
            if synced:
                async with state.db.session() as session:
                    refreshed = await binding(session, cid)
                    if not refreshed:
                        _drop_live_cache(state, cid)
                        return {"site": None}
                    item = await _build_client_site_item(session, cid, refreshed)
    item["live"] = live
    return {"site": item}


def sign(secret, value):
    return hmac.new(secret, ("shion/fake-site/v1/" + value).encode(), hashlib.sha256).hexdigest()


async def enqueue(state: FakeSiteState, cid, data, actor=None, log=None):

    configured = await public_url(state.db)
    origin = configured.rstrip("/") + getattr(state, "base_path", "") if configured else ""
    async with xray_service.lock(state.xray, cid), state.repo_lock:
        # Resolve immutable archive inputs under the repo lock, without holding a writer.
        async with state.db.session() as session:
            client = await session.get(Client, cid)
            if not client or not client.enabled:
                raise Conflict("客户端不存在或已停用")
            current = await binding(session, cid)
            if current and (current.status in {"pending", "running"} or current.updated_at != data.expected_updated_at):
                raise Conflict("网站配置已变化或已有操作未完成，请刷新后重试")
            if current is None and data.action != "deploy":
                raise Invalid("请先部署网站")
            site_id = data.site_id or (current.site_id if current else None)
            deploying = data.action == "deploy" or (
                data.action == "configure" and current is not None and site_id != current.site_id
            )
            site, revision = await repository.get(state, session, site_id) if deploying else (None, "")
            previous_updated_at = current.updated_at if current else None
        archive = {}
        if site is not None:
            archive = await run_blocking(storage.build, state.db, site, revision)
        async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
            client = await session.get(Client, cid)
            if not client or not client.enabled:
                raise Conflict("客户端不存在或已停用")
            row = await binding(session, cid)
            if (row.updated_at if row else None) != previous_updated_at:
                raise Conflict("网站配置已变化，请刷新后重试")
            if row:
                if row.status in {"pending", "running"}:
                    raise Conflict("已有网站操作未完成，请先核对结果")
                if row.updated_at != data.expected_updated_at:
                    raise Conflict("网站配置已变化，请刷新后重试")
            else:
                if data.action != "deploy":
                    raise Invalid("请先部署网站")
                row = ClientFakeSite(client_id=cid, result={})
                session.add(row)
                await session.flush()
            row.pending_site_id = None
            action, access = data.action, {}
            if action in {"deploy", "configure"}:
                site_id = data.site_id or row.site_id
                if action == "configure" and site_id != row.site_id:
                    action = "deploy"
                if action == "deploy":
                    assert site is not None
                    row.pending_site_id = site.id
                access = data.model_dump(include=set(ACCESS_FIELDS))
                if not data.https:
                    access.update(domain="", certificate_id=None, auto_update=False)
                address, port = (data.https_address, data.https_port) if data.https else (data.address, data.port)
                access.update(address=address, port=port)
                publication = await session.scalar(
                    select(XrayPublication)
                    .where(XrayPublication.client_id == cid)
                    .order_by(XrayPublication.id.desc())
                    .limit(1)
                )
                version = (
                    await session.scalar(
                        select(XrayVersion).where(
                            XrayVersion.client_id == cid, XrayVersion.version == publication.version
                        )
                    )
                    if publication
                    else None
                )
                if version:
                    for inbound in version.editor.get("inbounds", []):
                        listen = inbound.get("listen") or "0.0.0.0"
                        if (
                            inbound.get("enable")
                            and inbound["port"] == port
                            and (listen == address or listen in {"0.0.0.0", "::"} or address in {"0.0.0.0", "::"})
                        ):
                            raise Conflict("网站监听端口与入站冲突")
                if data.https:
                    access = await websites.prepare(session, state.certificates, row, access)
                row.desired_access = access
            if action == "deploy" and not origin:
                raise Conflict("请先在系统设置中配置公共访问地址", code="public_url_required")
            oid = new_id()
            operation = {
                "id": oid,
                "instance_id": row.id,
                "action": action,
                "address": access.get("address", row.address),
                "port": access.get("port", row.port),
                "access": access,
            }
            if action == "deploy":
                operation.update(archive)
            row.operation_id, row.status = oid, "pending"
            row.result = {
                "requested_action": action,
                "applied_digest": row.result.get("applied_digest", ""),
                "site_name": row.result.get("site_name"),
            }
            task_id = await state.tasks.enqueue_in_session(
                session,
                "fake_sites.operation",
                "request" if actor else "system",
                actor=actor,
                log=log,
                payload={
                    "client_id": cid,
                    "operation": operation,
                    "origin": origin,
                    "site_name": site.name if site else row.result.get("site_name"),
                    "site_id": row.pending_site_id,
                },
            )
            if eid := access.get("execution_id"):
                execution = await session.get(CertificateExecution, eid)
                assert execution is not None
                execution.task_id = task_id
            _drop_live_cache(state, cid)
            _clear_reconciled_op(state, cid)
            return task_id


async def rpc(state: FakeSiteState, cid, payload, timeout=180):
    return await xray_service.send_managed(state.xray, cid, {"kind": "fake_site", "payload": payload}, timeout=timeout)


async def accept(state: FakeSiteState, cid, oid, result):
    status = result.get("status") if result.get("status") in {"confirmed", "failed"} else "unknown"
    safe = public_report(result)
    async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
        row = await binding(session, cid)
        if not row or row.operation_id != oid:
            raise Conflict("网站操作身份已变化")
        task = await session.scalar(
            select(Task).where(Task.lock_key == f"fake_sites.operation:{cid}").order_by(Task.id.desc()).limit(1)
        )
        operation = task.payload["operation"] if task else {}
        if operation.get("id") != oid:
            raise Conflict("网站任务身份与回执不匹配")
        action = operation["action"]
        if status in {"confirmed", "failed"} and result.get("instance_id") != row.id:
            raise Conflict("Agent 未确认对应网站实例")
        if status == "confirmed":
            if result.get("operation_id") != oid:
                raise Conflict("Agent 未确认对应网站操作")
            if action in {"start", "stop"}:
                enabled = action == "start"
                if result.get("enabled") is not enabled or result.get("running") is not enabled:
                    raise Conflict("网站运行状态与目标不匹配")
            expected = row.desired_access if action in {"deploy", "configure"} else row.applied_access
            if action == "deploy" and result.get("digest") != operation.get("digest"):
                raise Conflict("网站内容回执与发布目标不匹配")
            if action in {"deploy", "configure"} and (result.get("address"), result.get("port")) != (
                expected.get("address"),
                expected.get("port"),
            ):
                raise Conflict("网站监听回执与配置不匹配")
            confirmed = safe["access"]
            if action != "remove" and bool(confirmed.get("https")) != bool(expected.get("https")):
                raise Conflict("网站 HTTPS 状态与配置不匹配")
            if (
                expected.get("https")
                and action != "remove"
                and any(
                    confirmed.get(k) != expected.get(k)
                    for k in (
                        "domain",
                        "https_address",
                        "https_port",
                        "certificate_id",
                        "version_id",
                        "fingerprint",
                        "execution_id",
                    )
                )
            ):
                raise Conflict("网站 HTTPS 回执与配置不匹配")
            if action == "remove" and result.get("removed") is not True:
                raise Conflict("Agent 尚未确认网站移除")
            deleted = False
            if result.get("removed"):
                if action != "remove":
                    raise Conflict("网站移除回执与操作不匹配")
                await session.execute(sql_delete(CertificateTarget).where(CertificateTarget.managed_site_id == row.id))
                await session.delete(row)
                deleted = True
            else:
                row.applied_access = confirmed
                row.address, row.port = result["address"], result["port"]
                if action == "deploy":
                    row.site_id = task.payload["site_id"]
        else:
            deleted = False
        safe.update(
            site_name=task.payload.get("site_name")
            if status == "confirmed" and action == "deploy"
            else row.result.get("site_name"),
            requested_action=action,
            applied_digest=result.get("digest", "")
            if status == "confirmed" and action == "deploy"
            else row.result.get("applied_digest", ""),
        )
        if not deleted:
            row.status, row.result = status, safe
            if status in {"confirmed", "failed"}:
                row.pending_site_id = None
        if status in {"confirmed", "failed"} and task and task.status not in {"pending", "running"}:
            task.status = "succeeded" if status == "confirmed" else "failed"
            task.result, task.finished_at = safe, utc_now()
            task.error_code = None if status == "confirmed" else safe.get("error_code") or "fake_site_operation_failed"
            task.error_message = None if status == "confirmed" else "网站操作失败，请修正配置后重新应用"
            audit = await session.get(Log, task.log_id) if task.log_id else None
            if audit:
                audit.status = task.status
    _drop_live_cache(state, cid)
    if status == "confirmed":
        _clear_reconciled_op(state, cid)
    return safe


async def _confirm_missing_removal(state: FakeSiteState, cid: str, instance_id: str, oid: str, result: dict) -> dict:
    """Confirm a pending/failed remove when Agent reports the instance is already absent."""
    safe = public_report(result)
    async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
        row = await binding(session, cid)
        if not row or row.id != instance_id or row.operation_id != oid:
            raise Conflict("网站操作身份已变化")
        task = await session.scalar(
            select(Task).where(Task.lock_key == f"fake_sites.operation:{cid}").order_by(Task.id.desc()).limit(1)
        )
        operation = task.payload["operation"] if task and isinstance(task.payload, dict) else {}
        action = operation.get("action") if operation.get("id") == oid else (row.result or {}).get("requested_action")
        if action != "remove":
            raise Conflict("网站移除回执与操作不匹配")
        await session.execute(sql_delete(CertificateTarget).where(CertificateTarget.managed_site_id == row.id))
        await session.delete(row)
        safe.update(
            status="confirmed",
            removed=True,
            requested_action="remove",
            site_name=(row.result or {}).get("site_name"),
            applied_digest=(row.result or {}).get("applied_digest", ""),
        )
        if task and operation.get("id") == oid and task.status not in {"pending", "running"}:
            task.status = "succeeded"
            task.result, task.finished_at = safe, utc_now()
            task.error_code = None
            task.error_message = None
            audit = await session.get(Log, task.log_id) if task.log_id else None
            if audit:
                audit.status = "succeeded"
    _drop_live_cache(state, cid)
    _clear_reconciled_op(state, cid)
    return safe


async def mark_failed(
    state: FakeSiteState,
    cid,
    oid,
    code,
    *,
    force_code: bool = False,
    settle_task: bool = False,
):
    _drop_live_cache(state, cid)
    async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
        row = await binding(session, cid)
        if row and row.operation_id == oid:
            existing_code = (row.result or {}).get("error_code")
            should_update = row.status != "failed" or (
                force_code and (not existing_code or existing_code in AUTO_RECONCILE_ERROR_CODES)
            )
            if should_update:
                row.status = "failed"
                row.pending_site_id = None
                row.result = {**row.result, "status": "failed", "error_code": code}
            if settle_task:
                task = await session.scalar(
                    select(Task).where(Task.lock_key == f"fake_sites.operation:{cid}").order_by(Task.id.desc()).limit(1)
                )
                operation = task.payload["operation"] if task and isinstance(task.payload, dict) else {}
                if (
                    task
                    and operation.get("id") == oid
                    and task.status not in {"pending", "running", "succeeded", "failed"}
                ):
                    task.status = "failed"
                    task.finished_at = utc_now()
                    task.error_code = existing_code if not should_update and existing_code else code
                    task.error_message = "网站操作未在客户端生效，请核对后重新应用"
                    audit = await session.get(Log, task.log_id) if task.log_id else None
                    if audit:
                        audit.status = "failed"


async def run(state: FakeSiteState, payload):
    cid, operation = payload["client_id"], dict(payload["operation"])
    async with xray_service.lock(state.xray, cid):
        async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
            row = await binding(session, cid)
            if not row or row.operation_id != operation["id"] or row.status != "pending":
                raise Conflict("网站操作已发送或状态变化；请核对回执")
            row.status = "running"
        try:
            access = operation.get("access", {})
            if access.get("https"):
                installed = await websites.installation(state.certificates, access)
                if installed.get("status") != "success":
                    raise TaskFailure("certificate_install_unconfirmed", "证书安装未成功，请核对回执")
            if operation["action"] == "deploy":
                token = f"{cid}.{operation['id']}.{operation['digest']}.{int(time.time()) + 300}"
                operation["url"] = f"{payload['origin']}/api/v1/fake-site-download/{token}.{sign(state.secret, token)}"
            result = await rpc(state, cid, operation)
            safe = await accept(state, cid, operation["id"], result)
            if safe["status"] != "confirmed":
                raise TaskFailure(
                    safe.get("error_code") or "fake_site_unconfirmed", "网站操作失败或未确认，可刷新状态或重新部署"
                )
            return safe
        except (Exception, asyncio.CancelledError) as exc:
            code = (exc.code if isinstance(exc, TaskFailure) else "") or "fake_site_operation_failed"
            await mark_failed(state, cid, operation["id"], code)
            raise


async def reconcile(state: FakeSiteState, cid):
    _drop_live_cache(state, cid)
    async with xray_service.lock(state.xray, cid):
        async with state.db.session() as session:
            if await maintenance_busy(session, cid):
                raise Conflict("网站任务正在执行")
            row = await binding(session, cid)
            if not row or not row.operation_id:
                raise NotFound("没有待核对操作")
            oid, instance_id = row.operation_id, row.id
            task = await session.scalar(
                select(Task).where(Task.lock_key == f"fake_sites.operation:{cid}").order_by(Task.id.desc()).limit(1)
            )
            operation = task.payload["operation"] if task and isinstance(task.payload, dict) else {}
            action = (
                operation.get("action") if operation.get("id") == oid else (row.result or {}).get("requested_action")
            )
        request = {"id": oid, "instance_id": instance_id, "action": "receipt"}
        try:
            result = await rpc(state, cid, request, 30)
        except AgentResponseError as exc:
            if exc.status not in {400, 404, 405, 422, 501}:
                raise
            result = {"status": "unknown"}
        if result.get("status") == "running":
            return {**public_report(result), "status": "running"}
        fell_back_to_status = False
        if result.get("status") == "unknown":
            fell_back_to_status = True
            result = await rpc(state, cid, {**request, "action": "status"}, 30)
        if result.get("status") == "confirmed":
            if (
                action == "remove"
                and result.get("removed") is True
                and result.get("instance_id") == instance_id
                and result.get("operation_id") != oid
            ):
                return await _confirm_missing_removal(state, cid, instance_id, oid, result)
            if fell_back_to_status and result.get("operation_id") != oid:
                _mark_reconciled_op(state, cid, oid)
                await mark_failed(state, cid, oid, "fake_site_unconfirmed", force_code=True, settle_task=True)
                return {**public_report(result), "status": "failed", "error_code": "fake_site_unconfirmed"}
            return await accept(state, cid, oid, result)
        if result.get("status") == "failed":
            _mark_reconciled_op(state, cid, oid)
            return await accept(state, cid, oid, result)
        _mark_reconciled_op(state, cid, oid)
        await mark_failed(state, cid, oid, "fake_site_unconfirmed", force_code=True, settle_task=True)
        return {**public_report(result), "status": "failed", "error_code": "fake_site_unconfirmed"}


async def reconcile_pending(state: FakeSiteState):
    """Periodically reconcile interrupted or unconfirmed fake-site operations."""
    order = (
        (ClientFakeSite.id <= state.reconcile_cursor, ClientFakeSite.id)
        if state.reconcile_cursor is not None
        else (ClientFakeSite.id,)
    )
    async with state.db.session() as session:
        rows = list(
            await session.scalars(
                select(ClientFakeSite)
                .where(
                    ClientFakeSite.operation_id.is_not(None),
                    ClientFakeSite.status.in_(["unknown", "pending", "running"])
                    | (
                        (ClientFakeSite.status == "failed")
                        & func.coalesce(ClientFakeSite.result["error_code"].as_string(), "").in_(
                            AUTO_RECONCILE_ERROR_CODES
                        )
                    ),
                )
                .order_by(*order)
                .limit(16)
            )
        )
    attempted = 0
    for row in rows:
        if attempted >= 4:
            break
        state.reconcile_cursor = row.id
        oid = row.operation_id
        if not oid:
            continue
        if state.reconciled_ops.get(row.client_id) == oid:
            continue
        if xray_service.lock(state.xray, row.client_id).locked():
            continue
        try:
            client = await _clients_service.get(state.clients, row.client_id)
        except NotFound:
            continue
        if not client.enabled or not (
            row.client_id in state.xray.transport.peers or _clients_service.is_online(state.clients, client)
        ):
            continue
        attempted += 1
        try:
            async with asyncio.timeout(15):
                await reconcile(state, row.client_id)
        except Exception:
            logger.debug("伪装网站回执尚未确认：客户端={}，操作={}", row.client_id, oid)


async def download(state: FakeSiteState, token):
    parts = token.split(".")
    if len(token) > 256 or len(parts) != 5:
        raise Unauthorized("下载凭据无效")
    cid, oid, digest, expiry, signature = parts
    if (
        not expiry.isdecimal()
        or int(expiry) < time.time()
        or not hmac.compare_digest(sign(state.secret, ".".join(parts[:4])), signature)
    ):
        raise Unauthorized("下载凭据无效或已过期")
    async with state.db.session() as session:
        client = await session.get(Client, cid)
        row = await binding(session, cid)
        if (
            not client
            or not client.enabled
            or not row
            or row.operation_id != oid
            or row.status not in {"pending", "running"}
        ):
            raise Unauthorized("下载凭据已失效")
    path = storage.build_path(state.db, digest)
    if not path.is_file() or path.is_symlink():
        raise NotFound("网站文件不存在")
    return path


async def settle_operation(db, task, status, explicit):
    if status != "succeeded":
        await skip_unsent(db, task.id)
    row = await binding(db, task.payload["client_id"])
    if (
        row
        and row.operation_id == task.payload["operation"]["id"]
        and row.status in {"pending", "running"}
        and status != "succeeded"
    ):
        row.status = "failed"
        row.pending_site_id = None
        row.result = {**row.result, "status": "failed", "error_code": "execution_interrupted"}
    return False


async def recover(state: FakeSiteState):
    await repository.recover(state)
    async with state.db.session(write=True, lock_key="resources") as session:
        for row in await session.scalars(
            select(ClientFakeSite).where(ClientFakeSite.status.in_(["pending", "running"]))
        ):
            row.status = "failed"
            row.pending_site_id = None
            row.result = {**row.result, "status": "failed", "error_code": "execution_interrupted"}
