"""Immutable editor versions, publication transactions and snapshot redaction."""

from __future__ import annotations

import copy
import hashlib
import json
from typing import TYPE_CHECKING

from loguru import logger
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.fleet.clients as _clients_service
from app.common.errors import Conflict, Invalid, NotFound
from app.models import Client, ClientFakeSite, InboundIdentity, Log, XrayPublication, XrayVersion
from app.schemas.xray_dto import editor_dto
from app.schemas.xray_editor import Editor
from app.services.fleet.transport import LIMIT, pack
from app.services.system.tasks import record
from app.services.xray import queries
from app.services.xray.config import (
    CONFIG_LIMIT,
    RESERVED_PREFIXES,
    check_site_forwards,
    generate,
    validate_user_inbound,
)
from app.services.xray.references import protect_publications, validate_drafts
from app.services.xray.resources import requested, resolve, target_key

if TYPE_CHECKING:
    from app.services.xray.service import XrayState


async def save(
    state: XrayState,
    cid,
    base,
    editor,
    description,
    actor,
):
    async with (
        _clients_service.operation_lock(state.clients, cid),
        state.db.session(write=True, lock_key=("resources", "plans", f"client:{cid}")) as session,
    ):
        return await save_in_session(
            state,
            session,
            cid,
            base,
            editor,
            description,
            actor,
        )


async def save_in_session(
    state: XrayState,
    session: AsyncSession,
    cid,
    base,
    editor,
    description,
    actor,
):
    """Save one validated configuration inside the caller's write transaction."""
    if await session.get(Client, cid) is None:
        raise NotFound("客户端不存在")
    current = await queries.latest(session, XrayVersion, cid)
    if base != (current.version if current else 0):
        raise Conflict("配置已变化，请保留输入并刷新后重试")

    try:
        if not isinstance(editor, Editor):
            editor = Editor.model_validate(editor_dto(editor))
        editor = editor.model_dump(by_alias=True)
    except ValidationError as exc:
        for error in exc.errors(include_input=False):
            if "ip_filter" in error["loc"]:
                message = error["msg"].removeprefix("Value error, ")
                if error["type"] == "too_long":
                    message = "来源名单最多 256 条"
                raise Invalid(f"入站来源 IP 名单：{message}") from None
            if "forwards" in error["loc"]:
                message = error["msg"].removeprefix("Value error, ")
                raise Invalid(f"端口转发：{message}") from None
        raise Invalid("配置字段无效，请检查路由及资源选择") from None
    await validate_drafts(session, {cid: editor})
    candidate = await compile_candidate(state, session, cid, current, editor)
    row = persist_candidate(session, cid, current, candidate, description, actor)
    return {
        "version": row.version,
        "editor": editor_dto(editor),
        "config": redact(candidate["config"]),
    }


def check_payload(text, digest):
    if len(text.encode()) > CONFIG_LIMIT:
        raise Invalid("配置超过 2 MiB")
    body = {"revision": "9" * 19, "config_hash": digest, "config": text}
    reply = {"request_id": "9" * 128, "status": 200, "data": {"publication": body}}
    if len(pack({"type": "xray_sync_reply", "payload": reply})) > LIMIT:
        raise Invalid("发布载荷超过 WebSocket 帧限制，请精简配置")


async def check_site_listeners(session, cid, editor):
    if not any(f.get("enable") for f in editor.get("forwards", [])):
        return
    site = await session.scalar(select(ClientFakeSite).where(ClientFakeSite.client_id == cid))
    if site and site.site_id:
        check_site_forwards(editor, site.address, site.port)
    if site and site.status in {"pending", "running"} and site.desired_access.get("port"):
        check_site_forwards(editor, site.desired_access["address"], site.desired_access["port"])


async def compile_candidate(state, session, cid, current, editor, sources=None):
    await check_site_listeners(session, cid, editor)
    if any(i["tag"].startswith(RESERVED_PREFIXES) for scope in ("inbounds", "outbounds") for i in editor[scope]):
        raise Invalid("自动生成配置前缀不可用于手工入站或出站")
    if any(r["name"].startswith(RESERVED_PREFIXES) for r in editor["rules"]):
        raise Invalid("自动生成规则前缀不可用于手工规则")
    active_keys = {mode + ":" + target_key(ref) for mode, ref in requested(editor)}
    if current:
        managed_outbounds = json.loads(current.config).get("_shion", {}).get("managed_outbounds", [])
        for m in managed_outbounds:
            if m.get("reused") and active_keys.intersection(m.get("resourceKeys", [])):
                before = next((i for i in current.editor["outbounds"] if i["tag"] == m["tag"]), None)
                after = next((i for i in editor["outbounds"] if i["tag"] == m["tag"]), None)
                if before != after:
                    raise Conflict("此出站由路由引用控制，请先解除资源引用")

    resolved = await resolve(state.resources, session, cid, editor, sources=sources)
    editor, config = generate(editor, resolved)
    from app.services.xray.warp import resolve_profiles

    await resolve_profiles(session, cid, config, editor)

    identities = {
        row.editor_id: row
        for row in await session.scalars(select(InboundIdentity).where(InboundIdentity.client_id == cid))
    }
    mapping = {"inbound": {}}
    for item in editor["inbounds"]:
        identity = identities.get(item["id"])
        if identity is None:
            if sources is not None:
                raise Conflict("入站身份缺失，请先重新保存并发布客户端配置")
            identity = InboundIdentity(client_id=cid, editor_id=item["id"])
            session.add(identity)
            await session.flush()
        if item.get("enable"):
            mapping["inbound"][item["tag"]] = identity.id
    config.setdefault("_shion", {})["metrics"] = mapping
    text = json.dumps(config, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    digest = hashlib.sha256(text.encode()).hexdigest()
    check_payload(text, digest)
    return {"editor": editor, "config": config, "text": text, "digest": digest}


def persist_candidate(session, cid, current, candidate, description, actor):
    editor, digest = candidate["editor"], candidate["digest"]
    if current and current.editor == editor and current.digest == digest:
        return current
    row = XrayVersion(
        client_id=cid,
        version=current.version + 1 if current else 1,
        editor=editor,
        config=candidate["text"],
        digest=digest,
        actor=actor,
        description=description,
    )
    session.add(row)
    return row


async def validate_snapshot(state, session, cid, target):
    from app.services.xray.warp import resolve_profiles

    check_payload(target.config, target.digest)
    await check_site_listeners(session, cid, target.editor)
    config = json.loads(target.config)
    await resolve_profiles(session, cid, config, target.editor)
    for item in target.editor["inbounds"]:
        validate_user_inbound(item)
    resolved = await resolve(state.resources, session, cid, target.editor)
    if resolved["hashes"] != config.get("_shion", {}).get("resource_hashes", {}):
        raise Conflict("引用的入站、外部节点或用户已变化，请重新保存配置后发布")


async def publish(state: XrayState, cid, number, expected, retry, log_id):
    from app.services.xray import service as operations

    async with (
        operations.lock(state, cid),
        state.db.session(write=True, lock_key=("resources", "plans", f"client:{cid}")) as session,
    ):
        return await publish_in_session(state, session, cid, number, expected, retry, log_id)


async def publish_in_session(state, session, cid, number, expected, retry, log_id):
    """Caller holds the client operation lock and resource/client write locks."""
    from app.services.xray import service as operations

    client = await session.get(Client, cid)
    if client is None:
        raise NotFound("客户端不存在")
    if not client.enabled:
        raise Conflict("客户端已停用，无法发布配置")
    if await operations.busy(session, cid):
        raise Conflict("请等待 Agent 更新或 Xray 操作结束")

    target = await queries.version(session, cid, number)
    await protect_publications(session, state.resources, cid, target.editor)
    await validate_snapshot(state, session, cid, target)
    previous = await queries.latest(session, XrayPublication, cid)
    if expected != (previous.id if previous else "0"):
        raise Conflict("发布目标已变化，请刷新后重试")
    if previous and previous.version == number and not retry:
        raise Conflict("该版本已发布；失败后请重试发布")
    from app.services.plans.authorization import check_payloads

    await check_payloads(session, [cid], target=target)
    if previous and previous.status in {"pending", "applying", "unknown"}:
        previous.status = "superseded"
        old_log = await session.get(Log, previous.log_id) if previous.log_id else None
        if old_log:
            old_log.status = "unknown"
    row = XrayPublication(
        client_id=cid,
        version=number,
        status="pending",
        log_id=log_id,
        report={"runtime": previous.report.get("runtime", previous.report)} if previous else {},
    )
    session.add(row)
    await session.flush()
    return record(row)


async def history(state: XrayState, cid, offset):
    await _clients_service.get(state.clients, cid)
    async with state.db.session() as session:
        rows = await session.scalars(
            select(XrayVersion)
            .where(XrayVersion.client_id == cid)
            .order_by(XrayVersion.version.desc())
            .offset(offset)
            .limit(30)
        )
        return [
            {key: getattr(v, key) for key in ("version", "actor", "description", "restored_from", "created_at")}
            for v in rows
        ]


async def get_detail(state: XrayState, cid, number):
    await _clients_service.get(state.clients, cid)
    async with state.db.session() as session:
        v = await queries.version(session, cid, number)
        return {
            "version": v.version,
            "editor": editor_dto(v.editor),
            "config": redact(json.loads(v.config)),
        }


async def validate(state: XrayState, cid, number):
    from app.services.xray import service as operations

    async with state.db.session() as session:
        v = await queries.version(session, cid, number)
        body = {"revision": v.id, "config_hash": v.digest, "config": wire_config(v.config)}
    try:
        async with operations.lock(state, cid):
            detail = ""
            result = await state.transport.call(cid, "POST", "/api/v1/xray/validate", body, timeout=30)
            valid = result.get("valid") is True
            if not valid:
                from app.core.diagnostics import safe_detail
                from app.services.xray._observations import RUNTIME_ERRORS

                code = result.get("error_code", "")
                raw_detail = result.get("detail", "")
                safe = safe_detail(raw_detail) if isinstance(raw_detail, str) else ""
                if isinstance(code, str) and code in RUNTIME_ERRORS:
                    detail = f"{RUNTIME_ERRORS[code]} [{code}]" + (f"：{safe}" if safe else "")
                elif safe:
                    detail = f"Agent 配置校验失败：{safe}"
            return {"ok": valid, "error": "" if valid else detail or "Agent 配置校验失败"}
    except Conflict:
        raise
    except Exception as exc:
        logger.opt(exception=True).warning(
            "Xray 配置校验失败：客户端={}，版本={}，异常={}", cid, number, type(exc).__name__
        )
        raise Conflict(
            "Agent 无法完成校验，请检查连接、配置及证书文件",
            code="xray_validate_failed",
        ) from None


def redact(config):

    result = copy.deepcopy(config)
    route_tags = set(result.get("_shion", {}).pop("route_outbounds", []))

    def hide_credentials(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key in {"id", "user", "email", "password", "pass", "auth"}:
                    value[key] = "[内部凭据已隐藏]"
                else:
                    hide_credentials(child)
        elif isinstance(value, list):
            for child in value:
                hide_credentials(child)

    for item in result.get("outbounds", []):
        if item.get("tag") in route_tags:
            hide_credentials(item.get("settings", {}))
            hide_credentials(item.get("streamSettings", {}))
        if item.get("protocol") == "wireguard":
            item.setdefault("settings", {})["secretKey"] = "[WARP 私钥已隐藏]"
    return result


def wire_config(text: str) -> str:
    """ORM storage encryption is transparent; send the exact immutable snapshot."""
    return text
