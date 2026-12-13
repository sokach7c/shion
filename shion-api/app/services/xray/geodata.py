"""Independent Agent GEO immediate updates, confirmed through authenticated status."""

from __future__ import annotations

import asyncio
import json
import time
from functools import partial
from typing import TYPE_CHECKING

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid
from app.models import Client, Task
from app.services.fleet import clients as clients_service
from app.services.fleet.maintenance import client_scope, maintenance_busy
from app.services.system import geodata as geodata_service
from app.services.system.tasks import TaskFailure

if TYPE_CHECKING:
    from app.services.xray.service import XrayState

KIND = "geodata.agent-sync"


def needed_kinds(value, *, nonempty=False):
    if (
        not isinstance(value, list)
        or len(value) > 2
        or any(not isinstance(kind, str) or kind not in {"geoip", "geosite"} for kind in value)
        or len(set(value)) != len(value)
        or nonempty
        and not value
    ):
        raise Invalid("GEO 数据类型无效", code="invalid_geodata_kinds")
    return sorted(value)


async def manual_download_pending(session: AsyncSession, cid):
    return bool(
        await session.scalar(
            select(Task.id)
            .where(Task.lock_key == f"{KIND}:{cid}", Task.kind == KIND, Task.status == "running")
            .limit(1)
        )
    )


def requirements(config, editor=None):
    """Collect DAT categories used by routing, DNS and inbound admission."""
    document = json.loads(config) if isinstance(config, str) else config
    needed = {}

    def visit(value):
        if isinstance(value, str):
            value = value.split(",")
        if not isinstance(value, list):
            return
        for item in value:
            if not isinstance(item, str):
                continue
            token = item.lstrip("!")
            for kind in ("geoip", "geosite"):
                prefixes = (
                    f"{kind}:",
                    f"ext:{kind}.dat:",
                    f"ext-ip:{kind}.dat:",
                    f"ext-domain:{kind}.dat:",
                    f"ext-site:{kind}.dat:",
                )
                for prefix in prefixes:
                    if token.startswith(prefix):
                        category = token[len(prefix) :].lstrip("!").split("@", 1)[0].upper()
                        if category:
                            needed.setdefault(kind, set()).add(category)
                        break

    for inbound in (editor or {}).get("inbounds", []):
        ip_filter = inbound.get("ipFilter") or inbound.get("ip_filter") or {}
        if inbound.get("enable") and ip_filter.get("mode") in {"allow", "deny"}:
            visit(ip_filter.get("entries"))
    for rule in document.get("routing", {}).get("rules", []):
        for key in ("domain", "domains", "ip", "source", "sourceIP", "localIP"):
            visit(rule.get(key))
    dns = document.get("dns", {})
    for host in dns.get("hosts", {}):
        visit([host])
    for server in dns.get("servers", []):
        if isinstance(server, dict):
            for key in ("domains", "expectedIPs", "expectIPs", "unexpectedIPs"):
                visit(server.get(key))
    return {kind: sorted(categories) for kind, categories in sorted(needed.items())}


async def check(db: AsyncSession, payload):
    client = await db.get(Client, payload["client_id"])
    if not client or not client.enabled:
        raise Conflict("客户端不存在或已停用")
    if await maintenance_busy(db, client.id):
        raise Conflict("客户端正在维护，请稍后更新 GEO 数据")
    config = await geodata_service.agent_configuration_in_session(db, client.id)
    if not config["geoip_url"] and not config["geosite_url"]:
        raise Conflict("请先在系统 GEO 设置中配置下载地址")


async def attach(db, row):
    row.payload = {**row.payload, "refresh_id": row.id}


def register(state: XrayState):
    state.tasks.register(
        KIND,
        partial(download, state),
        label="Agent GEO 数据更新",
        scope=client_scope,
        check=check,
        attach=attach,
        started=geodata_service.publish_refresh,
        timeout=310,
        retryable=False,
        timeout_result={"message": "GEO 更新尚未确认，请查看客户端 Agent 日志排查原因"},
    )


async def request(state: XrayState, cid, actor, log):
    client = await clients_service.get(state.clients, cid)
    if not clients_service.is_online(state.clients, client):
        raise Conflict("客户端不在线，无法立即更新 GEO 数据")
    return await state.tasks.enqueue(KIND, "request", actor=actor, log=log, payload={"client_id": cid})


async def download(state: XrayState, payload):
    from app.services.xray.service import lock, observe

    cid = payload["client_id"]
    required = int(payload["refresh_id"])
    deadline = time.monotonic() + 285
    while time.monotonic() < deadline:
        client = await clients_service.get(state.clients, cid)
        if not client.enabled:
            raise TaskFailure("client_disabled", "客户端已停用，GEO 更新未确认")
        config = await geodata_service.agent_configuration(state.db, cid)
        # A refresh ID is idempotent and independent of configuration execution.
        if client.agent_address or cid in state.transport.peers:
            try:
                async with lock(state, cid):
                    await state.transport.call(
                        cid,
                        "POST",
                        "/api/v1/operations/geodata",
                        {"action": "configure", "config": config, "force": True},
                        timeout=10,
                    )
                async with lock(state, cid):
                    observed_state = await state.transport.call(cid, "GET", "/api/v1/xray", timeout=10)
                    await observe(state, cid, observed_state)
            except Exception as exc:
                # A disconnected RPC is not a download failure or success.
                # The regular authenticated exchange can still provide proof.
                logger.debug("GEO 更新指令未确认，等待常规回执：客户端={}，异常={}", cid, type(exc).__name__)
        seen, observed_state = state.observed.get(cid, (0, None))
        kinds = [kind for kind in ("geoip", "geosite") if config[kind + "_url"]]
        if not kinds:
            raise TaskFailure("geodata_source_missing", "GEO 下载地址已移除，更新未确认")
        if time.monotonic() - seen < 35 and geodata_service.agent_ready(observed_state, config, kinds):
            files = observed_state["geodata"]["files"]
            if all(
                int(files[kind].get("refresh_id") or "0") >= required and files[kind].get("state") == "ready"
                for kind in kinds
            ):
                return {"message": "已配置的 GEO 数据已更新并确认", "confirmed": True}
        await asyncio.sleep(2)
    raise TaskFailure("agent_geodata_unconfirmed", "GEO 更新未在 5 分钟内确认，请查看客户端 Agent 日志排查原因")
