"""WARP accounts live on Agents. Master stores encrypted immutable WG profiles."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.xray.service import XrayState

import asyncio
import base64
import copy
import hashlib
import ipaddress
import json
from functools import partial
from urllib.parse import urlsplit

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.fleet.clients as _clients_service
import app.services.xray.service as _xray_service
from app.common.errors import Conflict, Invalid, NotFound
from app.common.urls import valid_host
from app.models import Client, WarpAccount, WarpOperation, WarpProfile, XrayVersion
from app.models.base import new_id, utc_now
from app.schemas.xray_dto import editor_dto
from app.schemas.xray_editor import Editor
from app.services.fleet.maintenance import client_task
from app.services.system.tasks import TaskFailure, TaskState
from app.services.xray import queries as xray_queries


class WarpState:
    def __init__(self, db, clients: ClientState, tasks: TaskState, xray: XrayState):
        self.db, self.clients, self.tasks, self.xray = db, clients, tasks, xray
        clients.removal_guards.append(protect_client_removal)
        clients.delete_in_session.append(delete_client)
        tasks.register(
            "warp.operation",
            partial(run, self),
            label="WARP 操作",
            timeout=180,
            **client_task(attach=attach_operation, settle=settle_operation),
        )


async def attach_operation(session: AsyncSession, row):
    operation = await session.get(WarpOperation, row.payload.get("operation_id"))
    if (
        not operation
        or operation.client_id != row.payload.get("client_id")
        or operation.status != "pending"
        or operation.task_id is not None
    ):
        raise Conflict("WARP 操作关联无效")
    operation.task_id = row.id


async def settle_operation(session: AsyncSession, row, status, explicit):
    if status == "succeeded":
        return False
    if not explicit:
        row.error_message = "操作已中断，可刷新状态或重新操作"
    operation = await session.get(WarpOperation, row.payload.get("operation_id"))
    if operation and operation.status in {"pending", "running"}:
        operation.status = "failed"
        operation.result = {"error": "操作已中断，可刷新状态或重新操作"}
    return False


async def get_state(state: WarpState, cid):
    await _clients_service.get(state.clients, cid)
    async with state.db.session() as session:
        a = await session.scalar(select(WarpAccount).where(WarpAccount.client_id == cid))
        ops = list(
            await session.scalars(
                select(WarpOperation).where(WarpOperation.client_id == cid).order_by(WarpOperation.id.desc()).limit(20)
            )
        )
        return {
            **(
                {
                    k: getattr(a, k)
                    for k in ("status", "device_id", "addr_v4", "addr_v6", "license_active", "revision", "reported_at")
                }
                if a
                else {"status": "unregistered", "revision": "0"}
            ),
            "operations": [{k: getattr(o, k) for k in ("id", "action", "status", "result", "updated_at")} for o in ops],
        }


async def referenced(state: WarpState, session, cid):
    from app.services.xray.references import published_versions

    latest = await xray_queries.latest(session, XrayVersion, cid)
    published, _ = await published_versions(session)
    return any(
        v and any(o.get("warp") for o in v.editor.get("outbounds", [])) for v in (latest, *published.get(cid, []))
    )


async def enqueue(state: WarpState, cid, data, actor, log):
    async with _xray_service.lock(state.xray, cid):
        async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
            client = await session.get(Client, cid)
            if not client or not client.enabled:
                raise Conflict("客户端不存在或已停用")
            if data.action == "unregister" and await referenced(state, session, cid):
                raise Conflict("请先从草稿移除 WARP 出站并发布，再注销账户")
            if await session.scalar(
                select(WarpOperation.id).where(
                    WarpOperation.client_id == cid, WarpOperation.status.in_(["pending", "running"])
                )
            ):
                raise Conflict("已有操作未完成，请先核对结果")
            op = WarpOperation(
                client_id=cid,
                action=data.action,
                payload=data.model_dump(),
                result={},
            )
            session.add(op)
            await session.flush()
            oid = op.id
        try:
            return await state.tasks.enqueue(
                "warp.operation", "request", actor=actor, log=log, payload={"client_id": cid, "operation_id": oid}
            )
        except BaseException:
            async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
                op = await session.get(WarpOperation, oid)
                if op and op.task_id is None:
                    await session.delete(op)
            raise


STRATEGIES = {"warp-v4": "ForceIPv4v6", "warp-v6": "ForceIPv6v4"}


def validated_profiles(data):
    status = data.get("status")
    out = data.get("outbounds", [])
    if status == "unregistered" and not out:
        return []
    if (
        status != "registered"
        or not isinstance(data.get("device_id"), str)
        or not 0 < len(data["device_id"].strip()) <= 256
    ):
        raise ValueError()
    if not isinstance(out, list) or len(out) != 2 or {item["tag"] for item in out} != STRATEGIES.keys():
        raise ValueError()
    profiles = []
    for item in out:
        settings = item["settings"]
        if item["protocol"] != "wireguard" or not isinstance(settings, dict):
            raise ValueError()
        if (
            not isinstance(settings["reserved"], list)
            or len(settings["reserved"]) != 3
            or any(type(value) is not int or not 0 <= value <= 255 for value in settings["reserved"])
        ):
            raise ValueError()
        if not isinstance(settings["address"], list) or not settings["address"]:
            raise ValueError()
        for address in settings["address"]:
            if not isinstance(address, str):
                raise ValueError()
            ipaddress.ip_interface(address)
        if not isinstance(settings["peers"], list) or len(settings["peers"]) != 1:
            raise ValueError()
        peer = settings["peers"][0]
        for key in (settings["secretKey"], peer["publicKey"]):
            if not isinstance(key, str) or len(base64.b64decode(key, validate=True)) != 32:
                raise ValueError()
        if not isinstance(peer["endpoint"], str) or any(char.isspace() for char in peer["endpoint"]):
            raise ValueError()
        endpoint = urlsplit("//" + peer["endpoint"])
        if (
            not endpoint.port
            or not valid_host(endpoint.hostname or "")
            or endpoint.username is not None
            or endpoint.path
            or endpoint.query
            or endpoint.fragment
        ):
            raise ValueError()
        if (
            type(settings.get("mtu", 1420)) is not int
            or not 1 <= settings.get("mtu", 1420) <= 65535
            or not isinstance(settings.get("noKernelTun", True), bool)
        ):
            raise ValueError()
        profiles.append(
            {
                "protocol": "wireguard",
                "tag": item["tag"],
                "targetStrategy": STRATEGIES[item["tag"]],
                "settings": {
                    **{
                        key: settings[key]
                        for key in ("secretKey", "address", "reserved", "mtu", "noKernelTun")
                        if key in settings
                    },
                    "peers": [{"publicKey": peer["publicKey"], "endpoint": peer["endpoint"]}],
                },
            }
        )
    return profiles


async def accept(state: WarpState, cid, data):
    try:
        out = validated_profiles(data)
    except (ValueError, TypeError, KeyError, AttributeError):
        raise Conflict("Agent 返回的账户资料无效，请刷新状态") from None
    status = data["status"]
    async with state.db.session(write=True, lock_key=("resources", f"client:{cid}")) as session:
        a = await session.scalar(select(WarpAccount).where(WarpAccount.client_id == cid))
        if not a:
            a = WarpAccount(client_id=cid)
            session.add(a)
        a.status = status
        a.reported_at = utc_now()
        a.revision = new_id()
        for k in ("device_id", "addr_v4", "addr_v6"):
            value = data.get(k)
            setattr(a, k, str(value)[:256] if value else None)
        a.license_active = data.get("license_active") is True
        if out:
            digest = hashlib.sha256(
                json.dumps(out, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
            ).hexdigest()
            p = await session.get(WarpProfile, a.current_profile_id) if a.current_profile_id else None
            if not p or p.device_id != a.device_id or p.digest != digest:
                p = WarpProfile(
                    client_id=cid,
                    device_id=a.device_id,
                    material=out,
                    digest=digest,
                )
                session.add(p)
                await session.flush()
            a.current_profile_id = p.id
        else:
            a.current_profile_id = None


async def run(state: WarpState, payload):
    cid, oid = payload["client_id"], payload["operation_id"]
    async with _xray_service.lock(state.xray, cid):
        rejected = False
        async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
            op = await session.get(WarpOperation, oid)
            if not op:
                raise TaskFailure("warp_operation_missing", "WARP 操作记录已不存在，未向 Agent 发送请求")
            if op.status != "pending":
                raise Conflict("WARP 操作已发送，请核对回执，不会重放")
            data = op.payload
            op.status = "running"
            if op.action == "unregister" and await referenced(state, session, cid):
                op.status = "failed"
                op.result = {"error": "请先移除并发布 WARP 出站"}
                rejected = True
        if rejected:
            logger.warning("WARP 操作因资源引用被拒绝：操作={}，客户端={}", oid, cid)
            raise TaskFailure("warp_outbound_referenced", "WARP 出站仍被配置引用，请先移除并发布配置")
        confirmed_failed = False
        logger.debug("WARP 操作开始：操作={}，客户端={}，动作={}", oid, cid, data["action"])
        try:
            result = await _xray_service.send_managed(
                state.xray,
                cid,
                {"kind": "warp", "payload": {"id": oid, "action": data["action"], "license": data.get("license", "")}},
                timeout=120,
            )
            if result.get("status") == "failed":
                confirmed_failed = True
                logger.warning("WARP 操作收到失败回执：操作={}，客户端={}", oid, cid)
                raise ValueError("WARP request rejected")
            await accept(state, cid, result)
            expected = "unregistered" if data["action"] == "unregister" else "registered"
            if result.get("status") != expected or (
                data["action"] == "license" and result.get("license_active") is not True
            ):
                confirmed_failed = True
                logger.warning(
                    "WARP 操作状态未确认：操作={}，客户端={}，动作={}，状态={}",
                    oid,
                    cid,
                    data["action"],
                    result.get("status"),
                )
                raise ValueError("WARP state unconfirmed")
            logger.debug("WARP 账户状态已保存：操作={}，客户端={}", oid, cid)
            summary = {"account_status": result["status"], "draft": "not_requested"}
            async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
                op = await session.get(WarpOperation, oid)
                op.status = "success"
                op.result = summary
                op.payload = {}
            logger.debug("WARP 操作完成：操作={}，客户端={}，草稿={}", oid, cid, summary["draft"])
            return summary
        except (Exception, asyncio.CancelledError) as exc:
            logger.opt(exception=True).error(
                "WARP 操作未完成：操作={}，客户端={}，异常={}", oid, cid, type(exc).__name__
            )
            async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
                op = await session.get(WarpOperation, oid)
                if op:
                    op.status = "failed"
                    op.result = {
                        "error": "请求失败，请检查 Cloudflare 服务和 Agent 网络"
                        if confirmed_failed
                        else "未确认远端结果，可刷新状态或重新操作"
                    }
                    op.payload = {}
            if isinstance(exc, asyncio.CancelledError):
                raise
            if confirmed_failed:
                raise TaskFailure(
                    "warp_agent_rejected", "Agent 明确返回 WARP 操作失败，请检查 Cloudflare 服务和 Agent 网络"
                ) from exc
            raise TaskFailure(
                "warp_result_unconfirmed", "WARP 操作未收到可验证回执；请核对 Agent 状态，操作不会自动重发"
            ) from exc


async def reconcile(state: WarpState, cid, oid=None):
    async with _xray_service.lock(state.xray, cid):
        if oid:
            async with state.db.session() as session:
                op = await session.get(WarpOperation, oid)
                if not op or op.client_id != cid:
                    raise NotFound("WARP 操作不存在")
        # Agent receipts return current account state, not a historical snapshot.
        result = await _xray_service.send_managed(
            state.xray,
            cid,
            {"kind": "warp", "payload": {"id": oid or new_id(), "action": "receipt" if oid else "status"}},
            timeout=30,
        )
        account_status = result.get("status") if isinstance(result, dict) else None
        if account_status in ("registered", "unregistered"):
            await accept(state, cid, result)
        elif account_status not in ("failed", "unknown"):
            raise Conflict("Agent 未返回有效账户状态，请稍后刷新")
        async with state.db.session(write=True, lock_key=f"client:{cid}") as session:
            for op in await session.scalars(
                select(WarpOperation).where(
                    WarpOperation.client_id == cid,
                    WarpOperation.id == oid,
                    WarpOperation.status.in_(("failed", "unknown")),
                )
            ):
                expected = "unregistered" if op.action == "unregister" else "registered"
                matched = account_status == expected and (
                    op.action != "license" or result.get("license_active") is True
                )
                op.status = "success" if matched else "failed"
                op.result = (
                    {"account_status": account_status, "draft": "not_requested"}
                    if matched
                    else {"error": "当前账户状态未确认该操作，可重新操作"}
                )
                op.payload = {}
    return await get_state(state, cid)


async def build_draft(state: WarpState, cid, base, editor, template):
    async with state.db.session() as session:
        if await session.scalar(
            select(WarpOperation.id).where(
                WarpOperation.client_id == cid, WarpOperation.status.in_(["pending", "running"])
            )
        ):
            raise Conflict("请先核对 WARP 操作结果")
        a = await session.scalar(select(WarpAccount).where(WarpAccount.client_id == cid))
        if not a or a.status != "registered" or not a.current_profile_id:
            raise Conflict("请先注册或刷新 WARP 账户")
        profile = a.current_profile_id
        current = await xray_queries.latest(session, XrayVersion, cid)
        if base != (current.version if current else 0):
            raise Conflict("配置草稿已变化，请刷新后重试")

        value = editor_dto(editor.model_dump(by_alias=True))
    for tag in ("warp-v4", "warp-v6"):
        old = next((o for o in value["outbounds"] if o["tag"] == tag), None)
        if old and not old.get("warp"):
            raise Conflict(f"{tag} 已被手工出站占用")
        item = copy.deepcopy(old) if old else editor_dto(template.model_dump(by_alias=True))
        item.update(
            id=old["id"] if old else new_id(),
            tag=tag,
            protocol="wireguard",
            warp=profile,
            enabled=True,
            remark="Cloudflare WARP",
        )
        if old:
            value["outbounds"][value["outbounds"].index(old)] = item
        else:
            value["outbounds"].append(item)

    return {"base": base, "editor": editor_dto(Editor.model_validate(value).model_dump(by_alias=True))}


async def recover(state: WarpState):
    async with state.db.session(write=True, lock_key="resources") as session:
        for op in await session.scalars(select(WarpOperation).where(WarpOperation.status.in_(["pending", "running"]))):
            op.status = "failed"
            op.result = {"error": "进程中断，可刷新状态或重新操作"}


async def protect_client_removal(db: AsyncSession, cid):
    account = await db.scalar(select(WarpAccount).where(WarpAccount.client_id == cid))
    if account and account.status == "registered":
        raise Conflict("请先注销客户端 WARP 账户")
    if await db.scalar(
        select(WarpOperation.id).where(WarpOperation.client_id == cid, WarpOperation.status.in_(["pending", "running"]))
    ):
        raise Conflict("请先核对 WARP 操作")


async def delete_client(db: AsyncSession, cid):
    from sqlalchemy import delete

    for model in (WarpOperation, WarpProfile, WarpAccount):
        await db.execute(delete(model).where(model.client_id == cid))


async def resolve_profiles(db: AsyncSession, cid, config, editor):
    profiles = {item["tag"]: item["warp"] for item in editor.get("outbounds", []) if item.get("warp")}
    account = None
    if profiles:
        account = await db.scalar(select(WarpAccount).where(WarpAccount.client_id == cid))
        if not account or account.status != "registered" or set(profiles.values()) != {account.current_profile_id}:
            raise Invalid("WARP 配置快照不可用，请刷新账户并重新生成草稿", code="warp_profile_unavailable")
        if await db.scalar(
            select(WarpOperation.id).where(
                WarpOperation.client_id == cid,
                WarpOperation.action == "unregister",
                WarpOperation.status.in_(["pending", "running"]),
            )
        ):
            raise Conflict("WARP 账户正在注销")
    for outbound in config.get("outbounds", []):
        if outbound.get("protocol") != "wireguard":
            continue
        profile_id = profiles.get(outbound["tag"])
        compiling = "_warp_profile" in outbound
        outbound.pop("_warp_profile", None)
        profile = await db.get(WarpProfile, profile_id) if profile_id else None
        if (
            not profile
            or profile.client_id != cid
            or not account
            or account.status != "registered"
            or profile.device_id != account.device_id
        ):
            raise Invalid("WARP 配置快照不可用，请刷新账户并重新生成草稿", code="warp_profile_unavailable")
        source = next((entry for entry in profile.material if entry["tag"] == outbound["tag"]), None)
        if not source:
            raise Invalid("WARP 出站标识不匹配", code="warp_profile_unavailable")
        settings = copy.deepcopy(source["settings"])
        settings.pop("domainStrategy", None)
        strategy = STRATEGIES[outbound["tag"]]
        if not compiling and (outbound["settings"] != settings or outbound.get("targetStrategy") != strategy):
            raise Conflict("WARP 快照已失效，请重新保存配置")
        outbound.update(settings=settings, targetStrategy=strategy)
