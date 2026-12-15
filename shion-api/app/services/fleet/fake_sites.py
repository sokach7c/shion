"""Website catalog and explicit, receipt-confirmed Agent deployments."""

import asyncio
import hashlib
import hmac
import ipaddress
import re
import time
from functools import partial

from sqlalchemy import delete as sql_delete
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound, ServiceError, Unauthorized
from app.core.blocking import run_blocking
from app.core.vault import derive_key
from app.models import (
    CertificateExecution,
    CertificateTarget,
    Client,
    ClientFakeSite,
    Task,
    XrayPublication,
    XrayVersion,
)
from app.models.base import new_id
from app.schemas.fake_sites import SiteReport
from app.services.certificates import websites
from app.services.certificates._execution import skip_unsent
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.fleet.maintenance import client_task, maintenance_busy
from app.services.system.access import public_url
from app.services.system.tasks import TaskFailure
from app.services.xray import service as xray_service
from app.services.xray.config import check_site_forwards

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


class FakeSiteState:
    def __init__(self, db, clients, tasks, xray, certificates, *, base_path: str = ""):
        self.db, self.clients, self.tasks, self.xray, self.certificates = db, clients, tasks, xray, certificates
        self.base_path = base_path
        self.repo_lock = asyncio.Lock()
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


async def delete_client_records(db: AsyncSession, cid):
    await db.execute(
        sql_delete(CertificateTarget).where(
            CertificateTarget.client_id == cid, CertificateTarget.managed_site_id.is_not(None)
        )
    )
    await db.execute(sql_delete(ClientFakeSite).where(ClientFakeSite.client_id == cid))


async def protect_client_removal(db: AsyncSession, cid):
    if await db.scalar(
        select(ClientFakeSite.id).where(
            ClientFakeSite.client_id == cid, ClientFakeSite.status.in_(["pending", "running"])
        )
    ):
        raise Conflict("客户端伪装站操作尚未完成")


def public_report(result):
    report = SiteReport.model_validate(result, strict=True).model_dump(exclude_unset=True)
    for key in ("site_name", "applied_digest", "requested_action"):
        report.pop(key, None)
    report.setdefault("access", {})
    return report


async def binding(db: AsyncSession, cid):
    return await db.scalar(select(ClientFakeSite).where(ClientFakeSite.client_id == cid))


async def site_busy(session: AsyncSession, cid: str) -> bool:
    return (
        await session.scalar(
            select(Task.id)
            .where(Task.lock_key == f"fake_sites.operation:{cid}", Task.status.in_(["pending", "running"]))
            .limit(1)
        )
        is not None
    )


def matches_binding(item, live):
    digest = item["result"].get("applied_digest")
    action = item["result"].get("requested_action")
    if action == "deploy" and (
        live.get("digest") != item["result"].get("requested_digest")
        or item["site_id"] != item["result"].get("requested_site_id")
    ):
        return False
    if action == "remove" or item["pending_site_id"] or not digest or live.get("removed"):
        return False
    if action in {"deploy", "configure"}:
        desired = item["desired_access"]
        if (desired.get("address"), desired.get("port")) != (item["address"], item["port"]):
            return False
        if bool(desired.get("https")) != bool(item["applied_access"].get("https")):
            return False
        if desired.get("https") and any(
            desired.get(key) != item["applied_access"].get(key)
            for key in ("domain", "certificate_id", "version_id", "fingerprint", "execution_id")
        ):
            return False
    if action in {"start", "stop"} and live.get("running") is not (action == "start"):
        return False
    return (
        live.get("status") == "confirmed"
        and live.get("digest") == digest
        and live.get("address") == item["address"]
        and live.get("port") == item["port"]
        and live["access"] == item["applied_access"]
        and live.get("enabled") is not None
        and live.get("enabled") == live.get("running")
    )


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
    item["syncing"] = row.status in {"pending", "running"} or await site_busy(session, cid)
    return item


async def _fetch_live_status(state: FakeSiteState, cid: str, instance_id: str) -> dict:
    try:
        raw = await rpc(state, cid, {"action": "status", "instance_id": instance_id}, 10)
        if isinstance(raw, dict) and raw.get("instance_id") == instance_id:
            return public_report(raw)
    except (ConnectionError, TimeoutError, ServiceError, ValueError):
        pass
    return {"status": "unknown"}


async def client_state(state: FakeSiteState, cid):
    async with state.db.session() as session:
        client = await session.get(Client, cid)
        if not client:
            raise NotFound("客户端不存在")
        row = await binding(session, cid)
        if not row:
            return {"site": None}
        item = await _build_client_site_item(session, cid, row)
        enabled = client.enabled
    live = await _fetch_live_status(state, cid, item["id"]) if enabled else {"status": "unknown"}
    if item["status"] in {"failed", "unknown"} and not item["syncing"] and matches_binding(item, live):
        async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
            client = await session.get(Client, cid)
            row = await binding(session, cid)
            if not row:
                return {"site": None}
            current = await _build_client_site_item(session, cid, row)
            if current != item or not client or not client.enabled or await maintenance_busy(session, cid):
                return {"site": {**current, "live": {"status": "unknown"}}}
            row.status = "confirmed"
            row.result = {**row.result, **live, "error_code": None}
            await session.flush()
            item.update(status=row.status, result=row.result, updated_at=row.updated_at)
    return {"site": {**item, "live": live}}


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
                    check_site_forwards(version.editor, address, port)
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
            if action == "deploy":
                row.result.update(requested_digest=operation["digest"], requested_site_id=row.pending_site_id)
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
            return task_id


async def rpc(state: FakeSiteState, cid, payload, timeout=180):
    return await xray_service.send_managed(state.xray, cid, {"kind": "fake_site", "payload": payload}, timeout=timeout)


async def remove_binding(session: AsyncSession, row: ClientFakeSite):
    await session.execute(sql_delete(CertificateTarget).where(CertificateTarget.managed_site_id == row.id))
    await session.delete(row)


async def accept(state: FakeSiteState, payload, result):
    cid, operation = payload["client_id"], payload["operation"]
    oid = operation["id"]
    safe = public_report(result)
    status = "confirmed" if safe.get("status") == "confirmed" else "failed"
    async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
        row = await binding(session, cid)
        if not row or row.operation_id != oid:
            raise Conflict("网站操作身份已变化")
        action = operation["action"]
        if result.get("instance_id") != row.id:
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
            if action == "remove":
                await remove_binding(session, row)
                return safe
            if result.get("removed"):
                raise Conflict("网站移除回执与操作不匹配")
            row.applied_access = confirmed
            row.address, row.port = result["address"], result["port"]
            if action == "deploy":
                row.site_id = payload["site_id"]
                safe.update(site_name=payload["site_name"], applied_digest=result["digest"])
        safe.update(status=status, requested_action=action)
        row.status, row.result = status, {**row.result, **safe}
        row.pending_site_id = None
    return safe


async def mark_failed(state: FakeSiteState, cid, oid, code):
    async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
        row = await binding(session, cid)
        if row and row.operation_id == oid:
            row.status = "failed"
            row.pending_site_id = None
            row.result = {**row.result, "status": "failed", "error_code": code}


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
            safe = await accept(state, payload, result)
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
    async with xray_service.lock(state.xray, cid):
        async with state.db.session() as session:
            if await maintenance_busy(session, cid):
                raise Conflict("网站任务正在执行")
            row = await binding(session, cid)
            if not row:
                raise NotFound("网站实例不存在")
            oid, instance_id = row.operation_id, row.id
        try:
            result = await rpc(state, cid, {"action": "status", "instance_id": instance_id}, 30)
        except (ConnectionError, TimeoutError, ServiceError):
            await mark_failed(state, cid, oid, "fake_site_unconfirmed")
            raise
        try:
            safe = public_report(result)
            if safe.get("status") != "confirmed" or result.get("instance_id") != instance_id:
                raise ValueError
            if safe.get("removed") is not True:
                ipaddress.ip_address(safe.get("address") or "")
                if not 1 <= (safe.get("port") or 0) <= 65535 or not re.fullmatch(
                    r"[0-9a-f]{64}", safe.get("digest") or ""
                ):
                    raise ValueError
        except ValueError:
            await mark_failed(state, cid, oid, "fake_site_unconfirmed")
            return {"status": "failed", "error_code": "fake_site_unconfirmed"}
        async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
            row = await binding(session, cid)
            if not row or row.id != instance_id or row.operation_id != oid:
                raise Conflict("网站操作身份已变化")
            if safe.get("removed") is True:
                await remove_binding(session, row)
                return safe
            # Match content, not the last action: a lost reply may have left the previous site running.
            site_name = row.result.get("site_name")
            if safe["digest"] != row.result.get("applied_digest"):
                task = await session.scalar(
                    select(Task).where(Task.lock_key == f"fake_sites.operation:{cid}").order_by(Task.id.desc()).limit(1)
                )
                operation = task.payload.get("operation", {}) if task else {}
                if task and operation.get("instance_id") == instance_id and operation.get("digest") == safe["digest"]:
                    row.site_id, site_name = task.payload.get("site_id"), task.payload.get("site_name")
                else:
                    row.site_id, site_name = None, None
            row.pending_site_id = None
            row.address, row.port = safe["address"], safe["port"]
            row.applied_access = safe["access"]
            row.status = "confirmed"
            safe.update(site_name=site_name, applied_digest=safe["digest"])
            row.result = safe
            return safe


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
