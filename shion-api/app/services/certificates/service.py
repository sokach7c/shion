"""Certificate lifecycle and immutable deployment snapshots over encrypted Agent RPC."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.fleet.fake_sites import FakeSiteState
    from app.services.xray.service import XrayState

import asyncio
from datetime import UTC, datetime, timedelta
from functools import partial
from weakref import WeakValueDictionary

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, ServiceError
from app.core.listener import ListenerState
from app.models import (
    Certificate,
    CertificateDnsCredential,
    CertificateExecution,
    CertificateTarget,
    CertificateVersion,
)
from app.models.base import utc_now
from app.services.certificates import issuer as certificate_io
from app.services.certificates._execution import apply_result as apply_result
from app.services.certificates._execution import (
    attach_deploy,
    certificate_scope,
    check_certificate_task,
    enqueue_deploy,
    prepare,
    queue,
    run_deploy,
    settle_deploy,
    settle_issue,
)
from app.services.certificates._execution import reconcile as reconcile
from app.services.certificates._execution import recover as recover
from app.services.certificates._execution import retry_command as retry_command
from app.services.certificates._records import acme as acme
from app.services.certificates._records import flags as flags
from app.services.certificates._records import get, idle, manual, version
from app.services.certificates._records import get_targets as get_targets
from app.services.certificates._records import local as local
from app.services.certificates._records import provider as provider
from app.services.certificates._records import remove as remove
from app.services.certificates._records import remove_locked as remove_locked
from app.services.certificates._records import remove_provider as remove_provider
from app.services.certificates._records import unique as unique
from app.services.certificates._views import download as download
from app.services.certificates._views import execution as execution
from app.services.certificates._views import history as history
from app.services.certificates._views import list_items as list_items
from app.services.certificates.websites import renew as renew_websites
from app.services.system import access as _access
from app.services.system.scheduler import ensure_schedule
from app.services.system.tasks import TaskFailure, TaskState, later

ACTIVE = ("pending", "running")


class CertificateState:
    def __init__(self, db, clients: ClientState, tasks: TaskState, xray: XrayState, listener: ListenerState):
        self.db, self.clients, self.tasks, self.xray = db, clients, tasks, xray
        self.locks = WeakValueDictionary()
        self.receipt_cursor = "1"
        self.listener = listener
        self.fake_sites: FakeSiteState | None = None
        clients.removal_guards.append(protect_client_removal)
        tasks.register(
            "certificates.issue",
            partial(run_issue, self),
            label="证书签发",
            timeout=9000,
            scope=certificate_scope,
            check=check_certificate_task,
            settle=settle_issue,
        )
        tasks.register(
            "certificates.deploy",
            partial(run_deploy, self),
            label="证书部署",
            timeout=7500,
            scope=certificate_scope,
            check=check_certificate_task,
            attach=attach_deploy,
            settle=settle_deploy,
        )
        tasks.register(
            "certificates.website_update",
            partial(run_website_updates, self),
            label="网站证书更新",
            timeout=7500,
            scope=certificate_scope,
        )
        tasks.register("certificates.renew_scan", partial(scan, self), label="证书续期检查")


async def enqueue_issue(state: CertificateState, cid, actor=None, log=None):
    async with state.db.session() as session:
        c = await get(session, cid)
        await idle(session, cid, deploying=False)
        if c.source not in ("acme", "self_signed"):
            raise Conflict("仅 ACME 和本地自签名证书支持签发")
    return await queue(state, "certificates.issue", cid, {"certificate_id": cid}, actor, log)


async def run_issue(state: CertificateState, payload):
    cid = payload["certificate_id"]
    async with state.locks.setdefault(cid, asyncio.Lock()):
        async with state.db.session(write=True, lock_key="resources") as session:
            c = await get(session, cid)
            source = c.source
            revision = c.revision
            config = {
                k: getattr(c, k)
                for k in ("domains", "ip_addresses", "validity_days", "email", "staging", "propagation_seconds")
            }
            provider_type = None
            credentials = None
            if source == "acme":
                p = await session.get(CertificateDnsCredential, c.dns_provider_id)
                if p is None:
                    raise TaskFailure("certificate_dns_credential_missing", "DNS 凭据已不存在，请重新选择签发凭据")
                provider_type = p.provider
                credentials = p.secret
            c.next_attempt_at = later(21600)
        logger.debug("证书签发开始：证书={}，来源={}", cid, source)
        try:
            material = (
                await asyncio.to_thread(certificate_io.self_signed, config)
                if source == "self_signed"
                else await certificate_io.issue(
                    state.db.data_dir / "acme",
                    cid,
                    config,
                    provider_type,
                    credentials,
                )
            )
            async with state.db.session(write=True, lock_key="resources") as session:
                c = await get(session, cid)
                if c.revision != revision:
                    raise TaskFailure("certificate_revision_changed", "签发期间证书配置已变化，旧证书已保留")
                v = version(state, c, material)
                session.add(v)
                await session.flush()
                c.current_version_id = v.id
                c.last_error = None
                auto = c.auto_deploy
                version_id = v.id
            logger.debug("证书签发已保存：证书={}，版本={}", cid, version_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if isinstance(exc, TaskFailure):
                # 底层（issuer）已打印诊断摘要；此处只回写 last_error，避免重复 ERROR。
                detail = exc.detail
            else:
                logger.opt(exception=True).error(
                    "证书签发失败：证书={}，来源={}，异常={}", cid, source, type(exc).__name__
                )
                source_name = "自签名证书生成" if source == "self_signed" else "ACME 签发"
                detail = f"{source_name}失败，请检查证书配置和签发环境；旧证书已保留"
            async with state.db.session(write=True, lock_key="resources") as session:
                c = await session.get(Certificate, cid)
                if c:
                    c.last_error = detail
            if isinstance(exc, TaskFailure):
                raise
            raise TaskFailure("certificate_issue_failed", detail) from exc
    local_failed = False

    local = None
    try:
        local = await renew_master_listener(state, cid)
        if local and local["status"] != "applied":
            local_failed = True
    except Exception as exc:
        if isinstance(exc, Conflict) and exc.code == "subscription_certificate_overlap":
            raise TaskFailure(exc.code, exc.detail) from exc
        logger.opt(exception=True).warning("主控证书安装未完成：证书={}，异常={}", cid, type(exc).__name__)
        local_failed = True
    deployment = "not_requested"
    if auto:
        # The issue task still owns the certificate lock; create immutable snapshots directly.
        ids = await prepare(state, cid, None, check_idle=False)
        if ids:
            logger.debug("证书自动部署开始：证书={}，目标数={}", cid, len(ids))
            try:
                await run_deploy(state, {"certificate_id": cid, "execution_ids": ids})
                deployment = "success"
            except Exception as exc:
                logger.opt(exception=True).error("证书自动部署未完成：证书={}，异常={}", cid, type(exc).__name__)
                deployment = "incomplete"
                async with state.db.session(write=True, lock_key="resources") as session:
                    c = await session.get(Certificate, cid)
                    if c:
                        c.last_error = "证书已签发，但自动部署未完成；请查看部署记录或手动部署"
        else:
            deployment = "no_targets"

    try:
        await renew_websites(state, cid)
    except Exception as exc:
        logger.opt(exception=True).warning("网站证书更新未完成：证书={}，异常={}", cid, type(exc).__name__)
        deployment = "incomplete"
    if local_failed or deployment == "incomplete":
        # 新版本已签发并保留；部署未完成以任务失败上报，不重签、不自动重放部署。
        raise TaskFailure(
            "certificate_deploy_incomplete", "证书已签发，但自动部署或主控证书安装未完成；请查看部署记录或手动部署"
        )
    return {"certificate_id": cid, "message": "证书签发完成", "deployment": deployment, "master_installation": local}


async def replace_material(state: CertificateState, cid, data, actor):
    """替换证书材料；开启自动部署时创建部署任务（结果含 task_id，由调用方启动执行）。

    自动部署无法创建时不回滚已替换的材料，结果标记 deployment=not_started 并记录原因，等待人工部署。
    """
    result = await manual(state, data, cid)
    try:
        local = await renew_master_listener(state, cid)
        if local and local["status"] != "applied":
            async with state.db.session(write=True, lock_key="resources") as session:
                cert = await session.get(Certificate, cid)
                if cert:
                    cert.last_error = "证书已替换，但主控证书重载未完成；请检查系统访问设置"
    except Exception as exc:
        if isinstance(exc, Conflict) and exc.code == "subscription_certificate_overlap":
            raise
        logger.opt(exception=True).warning("主控证书安装未完成：证书={}，异常={}", cid, type(exc).__name__)
        async with state.db.session(write=True, lock_key="resources") as session:
            cert = await session.get(Certificate, cid)
            if cert:
                cert.last_error = "证书已替换，但主控证书重载未完成；请检查系统访问设置"
    try:
        website_task = await queue(state, "certificates.website_update", cid, {"certificate_id": cid}, actor)
        state.tasks.launch(website_task)
        result["website_task_id"] = website_task
    except Exception as exc:
        logger.opt(exception=True).warning("网站证书更新任务未创建：证书={}，异常={}", cid, type(exc).__name__)
        result["website_deployment"] = "not_started"
        async with state.db.session(write=True, lock_key="resources") as session:
            cert = await session.get(Certificate, cid)
            if cert:
                cert.last_error = "证书已替换，网站更新未开始；请在网站页面手动应用"
    async with state.db.session() as session:
        cert = await session.get(Certificate, cid)
        auto = cert.auto_deploy
    if auto:
        try:
            result["task_id"] = await enqueue_deploy(state, cid, None, actor)
        except Exception as exc:
            logger.opt(exception=True).warning("证书自动部署任务未创建：证书={}，异常={}", cid, type(exc).__name__)
            result["deployment"] = "not_started"
            async with state.db.session(write=True, lock_key="resources") as session:
                cert = await session.get(Certificate, cid)
                if cert:
                    cert.last_error = "证书已替换，自动部署未开始；请检查目标后手动部署"
    return result


async def initialize(state: CertificateState):
    await ensure_schedule(
        state.db,
        "certificates.renew_scan",
        "检查证书自动续期",
        "certificates.renew_scan",
        3600,
        first_run_seconds=60,
    )


async def scan(state: CertificateState, payload=None):
    async with state.db.session() as session:
        due = []
        for c in await session.scalars(
            select(Certificate).where(Certificate.source.in_(["acme", "self_signed"]), Certificate.auto_renew.is_(True))
        ):
            if c.next_attempt_at and c.next_attempt_at > utc_now():
                continue
            v = await session.get(CertificateVersion, c.current_version_id) if c.current_version_id else None
            if (
                not v
                or v.staging != c.staging
                or datetime.fromisoformat(v.expires_at) <= datetime.now(UTC) + timedelta(days=c.renew_before_days)
            ):
                due.append(c.id)
    for cid in due:
        try:
            state.tasks.launch(await enqueue_issue(state, cid))
        except ServiceError:
            pass
    return {"message": "证书续期检查完成", "due": len(due)}


async def run_website_updates(state: CertificateState, payload):
    await renew_websites(state, payload["certificate_id"])
    return {"message": "网站证书更新已完成"}


async def protect_client_removal(db: AsyncSession, cid):

    if await db.scalar(
        select(CertificateTarget.id).where(
            CertificateTarget.client_id == cid, CertificateTarget.managed_site_id.is_(None)
        )
    ):
        raise Conflict("请先解除客户端证书部署目标")
    if await db.scalar(
        select(CertificateExecution.id).where(
            CertificateExecution.client_id == cid, CertificateExecution.status.in_(["pending", "running", "unknown"])
        )
    ):
        raise Conflict("请先核对客户端证书部署回执")


async def reconcile_pending(state: CertificateState):

    async with state.db.session() as session:
        rows = list(
            (
                await session.execute(
                    select(CertificateExecution.id, CertificateExecution.client_id, CertificateVersion.certificate_id)
                    .join(CertificateVersion, CertificateVersion.id == CertificateExecution.version_id)
                    .where(CertificateExecution.status == "unknown")
                    .order_by(CertificateExecution.id <= state.receipt_cursor, CertificateExecution.id)
                    .limit(4)
                )
            ).all()
        )
    for eid, client_id, cert_id in rows:
        state.receipt_cursor = eid
        if state.clients.operation_locks.get(client_id) and state.clients.operation_locks[client_id].locked():
            continue
        try:
            async with asyncio.timeout(15):
                await reconcile(state, cert_id, eid)
        except Exception:
            logger.debug("证书回执尚未确认：执行={}", eid)


async def renew_master_listener(state: CertificateState, cid):
    """Hot-swap the master HTTPS listener when it serves this certificate."""
    # renew_certificate needs the access view (db, listener, certificates), not the certificate state itself.
    try:
        return await _access.renew_certificate(_access.AccessState(state.db, state.listener, state), cid)
    except Conflict as exc:
        if exc.code == "subscription_certificate_overlap":
            async with state.db.session(write=True, lock_key="resources") as session:
                cert = await session.get(Certificate, cid)
                if cert:
                    cert.last_error = exc.detail
        raise
