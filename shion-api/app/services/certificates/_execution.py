"""Certificate lifecycle and immutable deployment snapshots over encrypted Agent RPC."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from loguru import logger
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.xray.service as _xray_service
from app.common.errors import Conflict, Invalid, NotFound, Unauthorized
from app.models import (
    Certificate,
    CertificateExecution,
    CertificateTarget,
    CertificateVersion,
    Client,
    User,
)
from app.services.certificates._records import get, idle
from app.services.certificates.issuer import parse_material
from app.services.identity.audit import add_log
from app.services.system.tasks import TaskFailure

if TYPE_CHECKING:
    from app.services.certificates.service import CertificateState

ACTIVE = ("pending", "running")


def certificate_scope(payload):
    return payload.get("certificate_id", "")


async def check_certificate_task(session: AsyncSession, payload):
    cid = payload.get("certificate_id")
    if await session.get(Certificate, cid) is None:
        raise Conflict("证书不存在")
    await idle(session, cid)


async def attach_deploy(session: AsyncSession, row):
    execution_ids = row.payload.get("execution_ids", [])
    executions = list(
        await session.scalars(select(CertificateExecution).where(CertificateExecution.id.in_(execution_ids)))
    )
    if not executions or len(executions) != len(execution_ids):
        raise Conflict("部署执行关联无效")
    versions = {
        v.id: v.certificate_id
        for v in await session.scalars(
            select(CertificateVersion).where(CertificateVersion.id.in_([e.version_id for e in executions]))
        )
    }
    certificate = await session.get(Certificate, row.payload.get("certificate_id"))
    for execution in executions:
        target = await session.get(CertificateTarget, execution.target_id)
        if (
            not certificate
            or certificate.current_version_id != execution.version_id
            or not target
            or target.revision != execution.target_revision
            or target.client_id != execution.client_id
            or execution.status != "pending"
            or execution.task_id is not None
            or versions.get(execution.version_id) != row.payload.get("certificate_id")
        ):
            raise Conflict("部署执行状态已变化")
        execution.task_id = row.id


async def settle_issue(session, row, status, explicit):
    if status != "succeeded" and not explicit:
        row.error_message = "证书签发未完成；请按任务 ID 查看日志中的错误码与异常说明，旧证书已保留"
    return False


async def skip_unsent(session: AsyncSession, task_id: str):
    for execution in await session.scalars(
        select(CertificateExecution).where(
            CertificateExecution.task_id == task_id, CertificateExecution.status == "pending"
        )
    ):
        execution.status = "failed"
        execution.error_code = "deployment_not_started"
        execution.file_status = execution.reload_status = execution.command_status = "skipped"


async def settle_deploy(session: AsyncSession, row, status, explicit):
    if status == "succeeded":
        return False
    await skip_unsent(session, row.id)
    if not explicit:
        row.error_message = "操作未完整完成，请查看分阶段记录；未知结果请核对回执，不会自动重放"
    return False


async def queue(state: CertificateState, kind, cid, payload, actor=None, log=None):

    async with state.db.session(write=True, lock_key=("resources", "default")) as session:
        if log is None:
            user = await session.get(User, actor) if actor else None
            if actor and (not user or not user.enabled):
                raise Unauthorized("操作账号不可用")
            log = add_log(
                session,
                actor_id=actor,
                actor_name=user.username if user else "system",
                action=kind,
                resource="certificates",
                target_id=cid,
            ).id
            await session.flush()
        return await state.tasks.enqueue_in_session(
            session, kind, "request" if actor else "system", actor=actor, log=log, payload=payload
        )


async def prepare(state: CertificateState, cid, target_ids, retry=None, check_idle=True):
    async with state.db.session(write=True, lock_key="resources") as session:
        c = await get(session, cid)
        if check_idle:
            await idle(session, cid)
        v = await session.get(CertificateVersion, c.current_version_id) if c.current_version_id else None
        if v is None or datetime.fromisoformat(v.expires_at) <= datetime.now(UTC):
            raise Conflict("没有可部署的有效证书")
        targets = list(
            await session.scalars(
                select(CertificateTarget).where(
                    CertificateTarget.certificate_id == cid, CertificateTarget.managed_site_id.is_(None)
                )
            )
        )
        if target_ids is not None:
            if set(target_ids) - {t.id for t in targets}:
                raise Invalid("部署目标不属于该证书")
            targets = [t for t in targets if t.id in target_ids]
        ids = []
        material = parse_material(v.material["fullchain"], v.material["private_key"])
        for t in targets:
            client = await session.get(Client, t.client_id)
            if not client or not client.enabled:
                raise Conflict("部署客户端不存在或已停用")
            snapshot = {
                "fullchain": material["fullchain"],
                "private_key": material["private_key"],
                "cert_path": t.cert_path,
                "private_key_path": t.private_key_path,
                "reload": t.reload == "xray",
                "command": t.command if t.command else "",
                "command_timeout": t.command_timeout,
            }
            if retry:
                previous = await session.get(CertificateExecution, retry)
                latest = await session.scalar(
                    select(CertificateExecution)
                    .where(CertificateExecution.target_id == t.id)
                    .order_by(CertificateExecution.id.desc())
                    .limit(1)
                )
                if not latest or latest.id != retry:
                    raise Conflict("只能重试该目标最新一次失败命令")
                if (
                    not previous
                    or previous.error_code == "receipt_expired"
                    or previous.version_id != v.id
                    or previous.target_revision != t.revision
                    or previous.file_status != "success"
                    or previous.command_status not in ("failed", "timeout")
                    or not snapshot["command"]
                ):
                    raise Conflict("只允许重试当前版本、当前目标下明确失败的命令")
                snapshot["retry_of"] = previous.id
            e = CertificateExecution(
                target_id=t.id,
                client_id=t.client_id,
                version_id=v.id,
                target_revision=t.revision,
                snapshot=snapshot,
            )
            session.add(e)
            await session.flush()
            ids.append(e.id)
        return ids


async def retry_command(state: CertificateState, cid, execution_id, actor, log=None):
    """重试某次部署记录对应目标的 Shell 命令，返回新任务 ID（由调用方启动执行）。"""
    async with state.db.session() as session:
        previous = await session.get(CertificateExecution, execution_id)
        target = await session.get(CertificateTarget, previous.target_id) if previous else None
        if not target or target.certificate_id != cid:
            raise NotFound("部署记录不存在")
        target_id = target.id
    return await enqueue_deploy(state, cid, [target_id], actor, log, retry=execution_id)


async def enqueue_deploy(state: CertificateState, cid, target_ids, actor=None, log=None, retry=None):
    async with state.locks.setdefault(cid, asyncio.Lock()):
        ids = await prepare(state, cid, target_ids, retry)
        if not ids:
            raise Conflict("请先配置部署目标")
        try:
            task = await queue(
                state, "certificates.deploy", cid, {"certificate_id": cid, "execution_ids": ids}, actor, log
            )
        except BaseException:
            async with state.db.session(write=True, lock_key="resources") as session:
                await session.execute(
                    delete(CertificateExecution).where(
                        CertificateExecution.id.in_(ids), CertificateExecution.task_id.is_(None)
                    )
                )
            raise
        return task


async def run_deploy(state: CertificateState, payload):
    failures = []
    for eid in payload["execution_ids"]:
        async with state.db.session(write=True, lock_key="resources") as session:
            e = await session.get(CertificateExecution, eid)
            if e is None:
                raise TaskFailure(
                    "certificate_execution_missing", f"证书部署执行记录 {eid} 已不存在，未向 Agent 发送请求"
                )
            if e.status != "pending":
                raise Conflict("部署已发送或已确认，请核对回执，不会重放")
            e.status = "running"
            cid = e.client_id
            try:
                snapshot = e.snapshot
            except Exception as exc:
                raise TaskFailure("certificate_snapshot_invalid", f"证书部署执行记录 {eid} 的加密快照无法读取") from exc
        logger.debug("证书部署开始：证书={}，执行={}，客户端={}", payload["certificate_id"], eid, cid)
        try:
            async with _xray_service.lock(state.xray, cid):
                result = await _xray_service.send_managed(
                    state.xray, cid, {"kind": "certificate", "payload": {"id": eid, **snapshot}}
                )
            await apply_result(state, eid, result)
            status = result.get("status")
            safe_status = (
                status
                if isinstance(status, str) and status in {"success", "failed", "partial", "unknown", "timeout"}
                else "invalid"
            )
            if safe_status != "success":
                failures.append(f"{eid}={safe_status}")
            logger.debug(
                "证书部署回执：执行={}，状态={}",
                eid,
                safe_status,
            )
        except (Exception, asyncio.CancelledError) as exc:
            await apply_result(state, eid, {"status": "failed", "error_code": "deployment_unconfirmed"})
            if isinstance(exc, asyncio.CancelledError):
                raise
            logger.opt(exception=True).warning("证书部署回执未确认：执行={}，异常={}", eid, type(exc).__name__)
            failures.append(f"{eid}=deployment_unconfirmed")
    if failures:
        preview = "，".join(failures[:5])
        if len(failures) > 5:
            preview += f"，另有 {len(failures) - 5} 条"
        raise TaskFailure(
            "certificate_deployment_incomplete", f"证书部署未完成，执行记录：{preview}；未知结果请核对 Agent 回执"
        )
    return {"message": "所有证书部署完成"}


async def apply_result(state: CertificateState, eid, result):
    allowed = {"pending", "running", "success", "failed", "partial", "unknown", "skipped", "rolled_back", "timeout"}
    async with state.db.session(write=True, lock_key="resources") as session:
        e = await session.get(CertificateExecution, eid)
        if (
            e is None
            or e.error_code == "receipt_expired"
            or (e.status == "success" and result.get("status") != "success")
        ):
            return
        status = result.get("status")
        confirmed = status in ("success", "failed", "partial", "timeout")
        e.status = status if confirmed else "failed"
        for key in ("file_status", "reload_status", "command_status"):
            if result.get(key) in allowed:
                setattr(e, key, result[key])
        e.error_code = (
            result.get("error_code")
            if result.get("error_code")
            in {
                "operation_unconfirmed",
                "receipt_expired",
                "deployment_not_started",
                "deployment_rejected",
                "deployment_failed",
                "recovery_failed",
                "command_failed",
                "command_timeout",
                "execution_interrupted",
                "deployment_unconfirmed",
                # Agent 侧拒绝：目标路径不在 certificate_paths 内，或 tools_enabled=false 时携带部署后命令。
                "path_not_allowed",
                "command_disabled",
            }
            else None
        )

        if not confirmed and not e.error_code:
            e.error_code = "deployment_unconfirmed"
        if e.error_code == "receipt_expired":
            e.status = "failed"
            e.command_status = "unknown"
        for key in ("exit_code", "duration_ms"):
            value = result.get(key)
            bounds = (-1, 255) if key == "exit_code" else (0, 3600000)
            if type(value) is int and bounds[0] <= value <= bounds[1]:
                setattr(e, key, value)


async def reconcile(state: CertificateState, cid, eid):
    async with state.db.session() as session:
        await get(session, cid)
        e = await session.get(CertificateExecution, eid)
        v = await session.get(CertificateVersion, e.version_id) if e else None
        if not v or v.certificate_id != cid:
            raise NotFound("部署记录不存在")
        if e.status in ACTIVE:
            raise Conflict("部署正在执行，请稍后核对")
        if e.error_code == "receipt_expired":
            raise Conflict("回执已淘汰，不能再次核对或重放命令", code="receipt_expired")
        client_id = e.client_id
    async with _xray_service.lock(state.xray, client_id):
        result = await _xray_service.send_managed(
            state.xray, client_id, {"kind": "certificate_receipt", "payload": {"id": eid}}, timeout=30
        )
    await apply_result(state, eid, result)
    return {"id": eid}


async def recover(state: CertificateState):
    async with state.db.session(write=True, lock_key="resources") as session:
        for e in await session.scalars(select(CertificateExecution).where(CertificateExecution.status.in_(ACTIVE))):
            e.status = "failed"
            e.error_code = "execution_interrupted"
