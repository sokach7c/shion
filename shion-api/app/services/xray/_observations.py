"""Validated runtime observations, persistence throttling and state projection."""

from __future__ import annotations

import json
import re
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import select

import app.services.fleet.clients as _clients_service
import app.services.system.geodata as _geodata_service
from app.core.diagnostics import safe_detail
from app.models import Log, XrayPublication, XrayVersion
from app.schemas.ids import canonical_id
from app.schemas.xray_dto import editor_dto
from app.services.fleet.maintenance import blocking_task_info
from app.services.system.tasks import record
from app.services.xray import queries
from app.services.xray.diagnosis import diagnose
from app.services.xray.geodata import needed_kinds, requirements

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


OBSERVATION_TTL = 75

RUNTIME_ERRORS = {
    "port_in_use": "监听端口已被占用",
    "port_permission_denied": "没有监听端口的权限",
    "listen_address_invalid": "监听地址未分配给当前节点",
    "cert_file_missing": "证书文件不存在，请检查证书部署",
    "cert_invalid": "证书或私钥解析失败，或证书与私钥不匹配",
    "snapshot_invalid": "Agent 本地配置快照无效，请核对快照与启动日志",
    "startup_failed": "Xray 启动失败，请查看 Agent 的 xray.startup 日志",
    "snapshot_write_failed": "Agent 配置快照写入失败，请核对磁盘空间与目录权限",
    "application_interrupted": "配置应用被中断，远端结果尚未确认，请人工核对",
    "geoip_missing": "Agent 缺少所需 GeoIP 数据，请查看 GEO 状态",
    "geosite_missing": "Agent 缺少所需 GeoSite 数据，请查看 GEO 状态",
    "geodata_category_missing": "GEO 数据不包含配置引用的分类，请核对来源与规则",
    "geodata_source_missing": "配置需要的 GEO 数据没有可用来源，请配置来源后重新发布",
    "geodata_wait_timeout": "所需 GEO 数据未及时就绪，请核对来源后重新发布",
    "invalid_config": "配置构建失败，请查看 Agent 的 xray.failure 日志核对配置及引用文件",
    "apply_failed": "配置应用失败，已恢复原运行配置，请查看 Agent 的 xray.failure 日志",
    "recovery_failed": "配置应用及回滚失败，请查看 Agent 的 xray.rollback 和 xray.failure 日志",
    "stop_failed": "Xray 停止失败，请查看 Agent 的 xray.failure 日志",
    "authorization_apply_failed": "用户授权应用失败，请核对 Agent 的授权及账本日志",
    "authorization_offline": "授权离线保护已停止内核，等待有效授权确认",
    "certificate_recovery_required": "证书部署恢复未完成，已阻止内核操作，请核对证书恢复日志",
}


PRESERVED_REPORT_KEYS = ("delivery_retired", "runtime")


VOLATILE_REPORT_KEYS = ("authorization_until",)


REPORT_PERSIST_SECONDS = 60


async def get_state(state: XrayState, cid):
    from app.services.xray import service as operations

    client = await _clients_service.get(state.clients, cid)
    async with state.db.session() as session:
        latest = await queries.latest(session, XrayVersion, cid)
        publication = await queries.latest(session, XrayPublication, cid)
        target = await queries.version(session, cid, publication.version) if publication else None
        seen, runtime = state.observed.get(cid, (0, None))
        fresh = bool(
            runtime and time.monotonic() - seen < OBSERVATION_TTL and _clients_service.is_online(state.clients, client)
        )
        runtime = runtime if fresh else None
        revisions = (
            {runtime[key] for key in ("applied_revision", "cached_revision") if runtime.get(key)} if runtime else set()
        )
        versions = (
            {
                p.id: p.version
                for p in await session.scalars(
                    select(XrayPublication).where(XrayPublication.client_id == cid, XrayPublication.id.in_(revisions))
                )
            }
            if revisions
            else {}
        )
        # A durable target is not proof that the Agent is still applying it.
        # Expose uncertainty without rewriting history or replaying controls.
        waiting = publication is not None and publication.status in {"pending", "applying", "unknown"}
        deadline = 330 if runtime and runtime.get("publication_stage") == "waiting_resources" else 90
        overdue = (
            waiting
            and publication is not None
            and (datetime.now(UTC) - datetime.fromisoformat(publication.created_at)).total_seconds() >= deadline
        )
        issue = (
            runtime.get("error", "")
            if runtime
            and (not waiting or (publication is not None and runtime.get("desired_revision") == publication.id))
            else ""
        )
        failures = [
            value
            for (client_id, _), value in state.failures.entries.items()
            if client_id == cid and time.monotonic() - value.get("last_seen", 0) < OBSERVATION_TTL
        ]
        if waiting and publication is not None:
            issue = issue or publication.report.get("error", "")
            if runtime and runtime.get("offline_protection"):
                issue = "授权离线保护中，确认有效授权后才能应用配置"
            if not issue and failures:
                issue = "授权同步未完成，请核对 Agent 连接、授权与账本状态"
            if not issue and not _clients_service.is_online(state.clients, client):
                issue = "Agent 离线，发布尚未确认"
        retryable = bool(
            publication
            and (
                publication.status in {"failed", "recovery_failed", "unknown", "superseded"}
                or runtime
                and runtime.get("desired_revision") == publication.id
                and runtime.get("sync_status") in {"failed", "recovery_failed", "unknown"}
                or publication.report.get("delivery_retired")
                or waiting
                and (issue or overdue)
            )
        )

        required = requirements(target.config, target.editor) if target else {}
        geodata_ready = not required or _geodata_service.agent_ready(
            runtime, await _geodata_service.agent_configuration_in_session(session, cid), required
        )
        maintenance = await blocking_task_info(session, cid)
        online = _clients_service.is_online(state.clients, client)
        diagnosis = diagnose(
            online=online,
            maintenance=maintenance,
            runtime=runtime,
            publication=publication,
            failures=failures,
            required=required,
            geodata_ready=geodata_ready,
            overdue=overdue,
        )
        return {
            "geodata_required": required,
            "publication_stage": runtime.get("publication_stage", "") if runtime else "",
            "geodata_ready": geodata_ready,
            "diagnosis": diagnosis,
            "latest": latest.version if latest else 0,
            "editor": editor_dto(latest.editor) if latest else None,
            "current_config": operations.redact(json.loads(latest.config)) if latest else None,
            "target_config": operations.redact(json.loads(target.config)) if target else None,
            "publication": record(publication) if publication else None,
            "running_version": versions.get(runtime.get("applied_revision"), 0) if runtime else 0,
            "cached_version": versions.get(runtime.get("cached_revision"), 0) if runtime else 0,
            "runtime": runtime,
            "online": online,
            "busy": bool(maintenance),
            "retryable": retryable,
            "publication_issue": issue,
            "confirmation_overdue": overdue,
            "error_code": "publication_unknown"
            if publication and publication.status == "unknown"
            else "publication_unconfirmed"
            if overdue
            else "",
        }


async def observe(state: XrayState, cid, data):
    # Only controlled status fields; never persist arbitrary remote text or credentials.
    from app.services.xray import service as operations

    if not isinstance(data, dict) or type(data.get("running")) is not bool or type(data.get("stopped")) is not bool:
        raise ValueError("Invalid Xray status")
    for key in ("cached_revision", "applied_revision", "desired_revision", "retired_revision"):
        value = data.get(key, "")
        if not isinstance(value, str) or value and canonical_id(value) != value:
            raise ValueError("Invalid revision")
    clean = {
        key: data.get(key)
        for key in ("running", "stopped", "cached_revision", "applied_revision", "desired_revision", "retired_revision")
    }
    clean["geodata_needed"] = needed_kinds(data.get("geodata_needed", []))
    clean["geodata"] = _geodata_service.agent_status(data.get("geodata"))
    version = data.get("core_version", "")
    if (
        not isinstance(version, str)
        or len(version) > 64
        or version
        and not re.fullmatch(r"v?[0-9]+(?:\.[0-9]+){1,3}(?:[-+][A-Za-z0-9._-]+)?", version)
    ):
        raise ValueError("Invalid core version")
    clean["core_version"] = version
    status = data.get("sync_status", "unknown")
    stage = data.get("publication_stage", "")
    stages = {
        "unconfigured": {"", "retired"},
        "applying": {"", "received", "waiting_resources", "applying"},
        "applied": {"", "applied", "cached", "retired"},
        "cached": {"", "applied", "cached", "retired"},
        "failed": {"", "failed", "applied", "cached", "retired"},
        "recovery_failed": {"", "failed", "applied", "cached", "retired"},
        "unknown": {"", "unknown"},
    }
    if not isinstance(status, str) or not isinstance(stage, str) or stage not in stages.get(status, set()):
        raise ValueError("Invalid publication stage")
    clean["sync_status"], clean["publication_stage"] = status, stage
    received_hash = data.get("received_hash", "")
    clean["received_hash"] = (
        received_hash
        if isinstance(received_hash, str)
        and len(received_hash) == 64
        and all(c in "0123456789abcdef" for c in received_hash)
        else ""
    )
    digests = data.get("applied_geodata", {})
    clean["applied_geodata"] = (
        {
            kind: digest
            for kind, digest in digests.items()
            if kind in {"geoip", "geosite"}
            and isinstance(digest, str)
            and len(digest) == 64
            and all(c in "0123456789abcdef" for c in digest)
        }
        if isinstance(digests, dict)
        else {}
    )
    clean["offline_protection"] = data.get("offline_protection") is True
    until = data.get("authorization_until")
    if until is not None:
        if not isinstance(until, str) or not re.fullmatch(
            r"[0-9]{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", until
        ):
            raise ValueError("Invalid authorization timestamp")
        try:
            until = (
                datetime.fromisoformat(until).astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            )
        except OverflowError:
            raise ValueError("Invalid authorization timestamp") from None
    clean["authorization_until"] = until
    raw_error = data.get("last_error")
    error_code = (
        raw_error
        if isinstance(raw_error, str) and raw_error in RUNTIME_ERRORS
        else "unclassified_runtime_error"
        if raw_error
        else ""
    )
    clean["error_code"] = error_code
    error_stage = data.get("last_error_stage", "")
    clean["error_stage"] = (
        error_stage
        if isinstance(error_stage, str)
        and error_stage in {"geodata", "build", "apply", "rollback", "start", "authorization"}
        else ""
    )
    error_detail = data.get("last_error_detail", "")
    clean["error_detail"] = safe_detail(error_detail) if isinstance(error_detail, str) and error_code else ""
    clean["error"] = (
        "授权离线保护已停止内核，等待有效授权确认"
        if clean["offline_protection"]
        else f"{RUNTIME_ERRORS.get(error_code, 'Agent 运行异常，请核对远端日志')} [{error_code}]"
        if error_code
        else ""
    )
    if clean["error_detail"]:
        clean["error"] += "：" + clean["error_detail"]
    async with state.db.session() as session:
        target = await operations._observed_publication(session, cid, clean, data)
        due = target is not None and _persist_due(state, cid, *target)
    persisted_id = None
    if due:
        async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
            target = await operations._observed_publication(session, cid, clean, data)
            if target is not None and _persist_due(state, cid, *target):
                p, snapshot, report = target
                changed = p.status != snapshot
                p.status, p.report = snapshot, report
                if (
                    clean["sync_status"] in {"applied", "cached"}
                    and clean["cached_revision"] == p.id
                    and clean["desired_revision"] == p.id
                ):
                    # 已验证的新缓存及单调目标水位证明旧投递不再执行；不伪造旧执行成功。
                    for old in await session.scalars(
                        select(XrayPublication).where(
                            XrayPublication.client_id == cid,
                            XrayPublication.id < p.id,
                            XrayPublication.status.in_(["superseded", "unknown"]),
                        )
                    ):
                        if not old.report.get("delivery_retired"):
                            old.report = {**old.report, "delivery_retired": True}
                if p.log_id and changed:
                    log = await session.get(Log, p.log_id)
                    if log:
                        log.status = (
                            "succeeded"
                            if snapshot in {"applied", "cached"}
                            else "failed"
                            if snapshot in {"failed", "recovery_failed"}
                            else "pending"
                            if snapshot == "applying"
                            else "unknown"
                        )
                        log.details = {"version": p.version, "result": snapshot}
                persisted_id = p.id
        if persisted_id is not None:
            state.persisted_reports[cid] = (persisted_id, time.monotonic())
    state.observed[cid] = (time.monotonic(), clean)
    return clean


def preserved_report(previous, report):
    return {**report, **{key: previous[key] for key in PRESERVED_REPORT_KEYS if key in previous}}


def _stable_report(report):
    return {
        key: _stable_report(value) if key == "runtime" and isinstance(value, dict) else value
        for key, value in report.items()
        if key not in VOLATILE_REPORT_KEYS
    }


async def _observed_publication(db, cid, clean, data):
    """校验发布回执；即使仍运行旧版本，也持久化运行指针供引用保护使用。"""
    p = await queries.latest(db, XrayPublication, cid)
    if not p:
        return None
    if clean["desired_revision"] != p.id or p.status == "superseded":
        return p, p.status, {**p.report, "runtime": clean}
    if clean["publication_stage"] == "retired":
        if int(clean["retired_revision"] or "0") < int(p.id):
            raise ValueError("Invalid retirement watermark")
        status = "superseded" if p.status in {"pending", "applying", "unknown"} else p.status
        return p, status, {**p.report, "runtime": clean, "delivery_retired": True}
    v = await queries.version(db, cid, p.version)
    snapshot = clean["sync_status"]
    if snapshot == "unconfigured" or (
        (snapshot in {"applying", "failed", "recovery_failed", "unknown"} or data.get("received_hash"))
        and clean["received_hash"] != v.digest
    ):
        raise ValueError("Invalid publication receipt")
    if snapshot in {"applied", "cached"} and (clean["cached_revision"] != p.id or data.get("config_hash") != v.digest):
        raise ValueError("Invalid confirmation")
    if snapshot == "applied" and (clean["applied_revision"] != p.id or not clean["running"]):
        raise ValueError("Invalid runtime confirmation")
    # 执行结果与后续运行健康分离；停核、断网不把成功发布改成失败。
    terminal = (
        (p.status == "unknown" and snapshot not in {"applying", "applied", "cached", "failed", "recovery_failed"})
        or p.status in {"applied", "cached"}
        or (p.status in {"failed", "recovery_failed"} and p.report.get("publication_stage") == "failed")
    )
    if p.status in {"cached", "failed", "recovery_failed"} and snapshot == "applied":
        terminal = False
    report = p.report if terminal else preserved_report(p.report, clean)
    return p, p.status if terminal else snapshot, {**report, "runtime": clean}


def _persist_due(state: XrayState, cid, p, snapshot, report):
    """状态或稳定报告字段变化时立即落库；仅易变字段变化时按间隔落库，避免每次同步都占用写事务。"""
    if p.status != snapshot or _stable_report(p.report) != _stable_report(report):
        return True
    if p.report == report:
        return False
    pid, at = state.persisted_reports.get(cid, ("", -REPORT_PERSIST_SECONDS))
    return pid != p.id or time.monotonic() - at >= REPORT_PERSIST_SECONDS
