"""客户端资产和认证；实时连接状态不进入资产列。"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import secrets
import time
from collections.abc import Awaitable, Callable
from datetime import date
from decimal import Decimal
from typing import Any
from weakref import WeakValueDictionary

from loguru import logger
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

import app.services.system.geodata as _geodata_service
from app.common.errors import Conflict, Forbidden, NotFound, Unauthorized
from app.models import InboundIdentity, XrayPublication, XrayVersion
from app.models.base import utc_now
from app.models.clients import Client, ClientRuntime
from app.models.storage_types import utc_timestamp
from app.schemas.clients import ClientCreate, ClientFlags, MachineInfo
from app.services.fleet.maintenance import maintenance_busy
from app.services.system.geodata import GeoDataState

# Agent 上报字段存于 client_runtime；对外仍与客户端字段合并为同一对象。
RUNTIME_FIELDS = (
    "hostname",
    "os_name",
    "kernel_version",
    "arch",
    "cpu_model",
    "cpu_cores",
    "memory_total_bytes",
    "disk_total_bytes",
    "ipv4",
    "ipv6",
    "country",
    "city",
    "latitude",
    "longitude",
    "agent_version",
    "bound_machine_id",
    "first_seen_at",
    "last_seen_at",
    "info_updated_at",
)
PUBLIC_FIELDS = (
    "id",
    "name",
    "domain",
    "is_favorite",
    "color",
    "group_name",
    "notes",
    "tags",
    "provider",
    "route_info",
    "bandwidth_mbps",
    "sort_order",
    "price_amount",
    "price_currency",
    "billing_cycle",
    "purchased_on",
    "expires_at",
    "auto_renew",
    "traffic_limit_bytes",
    "traffic_block_percent",
    "traffic_reset_day",
    "traffic_count_mode",
    "enabled",
    "maintenance",
    "connection_mode",
    "agent_address",
    "show_ipv6",
    *RUNTIME_FIELDS,
    "created_at",
    "updated_at",
)


class ClientState:
    def __init__(self, database, geodata: GeoDataState):
        self.database = database
        self.geodata = geodata
        self.seen: dict[str, float] = {}
        self.persisted: dict[str, float] = {}
        self.token_conflicts: dict[str, dict[str, Any]] = {}
        # Active holders/waiters retain the same lock; idle/deleted IDs retain no lock.
        self.operation_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        # 停用 / 删除后断开 Agent 连接（ClientTransport 订阅）；心跳中的主控迁移回报（MasterMigration 订阅）。
        self.disconnect_listeners: list[Callable[[str], Awaitable[None]]] = []
        self.removal_guards: list[Callable] = []
        self.delete_in_session: list[Callable] = []
        self.delete_listeners: list[Callable[[str], Awaitable[None]]] = []
        self.heartbeat_listeners: list[Callable[[str, object], None]] = []
        # Run with the machine-info write transaction; failures roll back the report.
        self.version_listeners: list[Callable[[Any, str, str | None, str], Awaitable[None]]] = []


def on_disconnect(state: ClientState, listener: Callable[[str], Awaitable[None]]):
    state.disconnect_listeners.append(listener)


def on_delete(state: ClientState, listener: Callable[[str], Awaitable[None]]):
    state.delete_listeners.append(listener)


def on_heartbeat(state: ClientState, listener: Callable[[str, object], None]):
    state.heartbeat_listeners.append(listener)


def on_version_report(state: ClientState, listener: Callable[[Any, str, str | None, str], Awaitable[None]]):
    state.version_listeners.append(listener)


async def disconnected(state: ClientState, client_id):
    for listener in state.disconnect_listeners:
        await listener(client_id)


def operation_lock(state: ClientState, client_id) -> asyncio.Lock:
    """同一客户端的远端维护操作（Agent 升级、Xray 启停 / 同步）互斥。"""
    return state.operation_locks.setdefault(client_id, asyncio.Lock())


def mark_offline(state: ClientState, client_id):
    state.seen.pop(client_id, None)


def agent_token(state: ClientState, row) -> str:
    return row.token_ciphertext


def is_online(state: ClientState, row) -> bool:
    return row.enabled and time.monotonic() - state.seen.get(row.id, -1000) < 90


CONFLICT_PUBLIC_FIELDS = (
    "reason",
    "detected_at",
    "incoming_ip",
    "existing_ip",
    "incoming_machine_id",
    "incoming_hostname",
    "incoming_os",
    "count",
)


def record_token_conflict(
    state: ClientState,
    client_id: str,
    *,
    reason: str = "live_session",
    existing_ip: str,
    incoming_ip: str,
    existing_id: str = "",
    incoming_id: str = "",
    incoming_machine_id: str = "",
    incoming_hostname: str = "",
    incoming_os: str = "",
):
    now = time.monotonic()
    previous = state.token_conflicts.get(client_id)
    count = previous["count"] + 1 if previous and now - previous["recorded_monotonic"] < 3600 else 1
    state.token_conflicts[client_id] = {
        "reason": reason,
        "detected_at": utc_now(),
        "recorded_monotonic": now,
        "incoming_ip": incoming_ip,
        "existing_ip": existing_ip,
        "existing_id": existing_id,
        "incoming_id": incoming_id,
        "incoming_machine_id": incoming_machine_id,
        "incoming_hostname": incoming_hostname,
        "incoming_os": incoming_os,
        "count": count,
    }


def resolve_token_conflict_on_takeover(state: ClientState, client_id: str, *, incoming_id: str, previous_id: str):
    """Clear a transitional live-session conflict once the previously blocked instance cleanly takes over."""
    conflict = state.token_conflicts.get(client_id)
    if not conflict or not incoming_id or conflict.get("reason") != "live_session":
        return
    if conflict.get("incoming_id") == incoming_id and (not previous_id or previous_id == conflict.get("existing_id")):
        state.token_conflicts.pop(client_id, None)


def clear_token_conflict(state: ClientState, client_id: str):
    state.token_conflicts.pop(client_id, None)


def public(state: ClientState, row):
    result = {}
    for name in PUBLIC_FIELDS:
        value = getattr(row.runtime if name in RUNTIME_FIELDS else row, name)
        if isinstance(value, Decimal):
            value = format(value, ".2f" if name == "price_amount" else "f")
        if (
            name in {"bandwidth_mbps", "traffic_limit_bytes", "memory_total_bytes", "disk_total_bytes"}
            and value is not None
        ):
            value = str(value)
        if isinstance(value, date):
            value = value.isoformat()
        result[name] = value
    online = is_online(state, row)
    conflict = state.token_conflicts.get(row.id)
    result["token_conflict"] = (
        {key: conflict[key] for key in CONFLICT_PUBLIC_FIELDS}
        if conflict and time.monotonic() - conflict["recorded_monotonic"] < 3600
        else None
    )
    result["online"] = online
    result["status"] = (
        "disabled"
        if not row.enabled
        else "maintenance"
        if row.maintenance
        else "online"
        if online
        else "offline"
        if row.runtime.first_seen_at
        else "pending"
    )
    return result


async def get(state: ClientState, client_id):
    async with state.database.session() as session:
        row = await session.get(Client, client_id)
        if row is None:
            raise NotFound("客户端不存在")
        return row


async def list_items(state: ClientState):
    async with state.database.session() as session:
        return [
            public(state, row)
            for row in await session.scalars(select(Client).order_by(Client.sort_order, Client.created_at, Client.id))
        ]


async def save(state: ClientState, payload: ClientCreate, client_id=None):
    values = payload.model_dump()
    if client_id and "domain" not in payload.model_fields_set:
        values.pop("domain", None)
    if payload.expires_at:
        values["expires_at"] = utc_timestamp(payload.expires_at)
    try:
        async with state.database.session(
            write=True,
            lock_key=("resources", "plans", f"client:{client_id}") if client_id else ("resources", "default"),
        ) as session:
            if client_id:
                row = await session.get(Client, client_id)
                if row is None:
                    raise NotFound("客户端不存在")
            else:
                token = secrets.token_urlsafe(32)
                row = Client(
                    token_hash=hashlib.sha256(token.encode()).hexdigest(),
                    token_ciphertext=token,
                    runtime=ClientRuntime(),
                )
                session.add(row)
            enabling = client_id and not row.enabled and values.get("enabled")
            for key, value in values.items():
                setattr(row, key, value)
            await session.flush()
            if enabling:
                from app.services.plans.authorization import check_payloads

                await check_payloads(session, [client_id])
            result = public(state, row)
    except IntegrityError:
        raise Conflict("客户端名称已存在或字段约束冲突") from None
    if not result["enabled"]:
        state.seen.pop(result["id"], None)
        await disconnected(state, result["id"])
    return result


async def flags(state: ClientState, client_id, payload: ClientFlags):
    async with state.database.session(
        write=True,
        lock_key=("resources", "plans", f"client:{client_id}"),
    ) as session:
        row = await session.get(Client, client_id)
        if row is None:
            raise NotFound("客户端不存在")
        old_enabled = row.enabled
        for key, value in payload.model_dump(exclude_none=True).items():
            setattr(row, key, value)
        await session.flush()
        if row.enabled and not old_enabled:
            from app.services.plans.authorization import check_payloads

            await check_payloads(session, [client_id])
        result = public(state, row)
    if old_enabled and not row.enabled:
        state.seen.pop(client_id, None)
        await disconnected(state, client_id)
    return result


async def remove(state: ClientState, client_id):
    operation = operation_lock(state, client_id)
    async with operation:
        async with state.database.session(
            write=True, lock_key=("resources", "plans", "monitoring", "alerts", f"client:{client_id}")
        ) as session:
            row = await session.get(Client, client_id)
            if row is None:
                raise NotFound("客户端不存在")
            for guard in state.removal_guards:
                await guard(session, client_id)
            if await maintenance_busy(session, client_id):
                raise Conflict("客户端维护操作尚未结束", code="maintenance_busy")
            for handler in state.delete_in_session:
                await handler(session, client_id)
            for model in (XrayPublication, XrayVersion, InboundIdentity):
                await session.execute(delete(model).where(model.client_id == client_id))
            await session.delete(row)  # ClientRuntime is owned by the ORM delete-orphan relationship.
        # Only reclaim live state after the entire deletion transaction commits.
        try:
            await disconnected(state, client_id)
        finally:
            results = await asyncio.gather(
                *(listener(client_id) for listener in state.delete_listeners), return_exceptions=True
            )
            for result in results:
                if isinstance(result, BaseException):
                    logger.error("客户端删除回收失败 client_id={} error_type={}", client_id, type(result).__name__)
            state.seen.pop(client_id, None)
            state.persisted.pop(client_id, None)
            clear_token_conflict(state, client_id)


async def rotate_token(state: ClientState, client_id: str) -> dict:
    async with operation_lock(state, client_id):
        async with state.database.session(write=True, lock_key=f"client:{client_id}") as session:
            row = await session.get(Client, client_id)
            if row is None:
                raise NotFound("客户端不存在")
            if await maintenance_busy(session, client_id):
                raise Conflict("客户端维护操作尚未结束，无法轮转凭据", code="maintenance_busy")
            token = secrets.token_urlsafe(32)
            row.token_hash = hashlib.sha256(token.encode()).hexdigest()
            row.token_ciphertext = token
            row.runtime.bound_machine_id = None
        state.seen.pop(client_id, None)
        clear_token_conflict(state, client_id)
        await disconnected(state, client_id)
        return public(state, row)


async def bind_machine(state: ClientState, client_id: str, machine_id: str) -> None:
    async with state.database.session(write=True, lock_key=f"client:{client_id}") as session:
        row = await session.get(Client, client_id)
        if row is None or not row.enabled:
            raise Forbidden("客户端已删除或停用")
        if row.runtime.bound_machine_id is None:
            row.runtime.bound_machine_id = machine_id


async def unbind_machine(state: ClientState, client_id: str, *, machine_id: str | None = None) -> dict:
    async with operation_lock(state, client_id):
        async with state.database.session(write=True, lock_key=f"client:{client_id}") as session:
            row = await session.get(Client, client_id)
            if row is None:
                raise NotFound("客户端不存在")
            if await maintenance_busy(session, client_id):
                raise Conflict("客户端维护操作尚未结束，无法变更机器绑定", code="maintenance_busy")
            row.runtime.bound_machine_id = machine_id
        state.seen.pop(client_id, None)
        clear_token_conflict(state, client_id)
        await disconnected(state, client_id)
        return public(state, row)


async def dismiss_token_conflict(state: ClientState, client_id: str) -> dict:
    row = await get(state, client_id)
    clear_token_conflict(state, client_id)
    return public(state, row)


async def authenticate(state: ClientState, token, *, proof_label: bytes | None = None, proof_binding: bytes = b""):
    if not isinstance(token, str) or not token or len(token) > 256:
        raise Unauthorized("接入凭据无效")
    proof = b""
    if proof_label is not None:
        prefix, _, value = token.partition(" ")
        digest, _, encoded_proof = value.partition(":")
        try:
            proof = base64.b64decode(encoded_proof, validate=True)
        except ValueError as exc:
            raise Unauthorized("接入证明无效") from exc
        if prefix != "Shion-Proof" or len(digest) != 64 or len(proof) != 32:
            raise Unauthorized("接入证明无效")
    else:
        digest = hashlib.sha256(token.encode()).hexdigest()
    async with state.database.session() as session:
        row = await session.scalar(select(Client).where(Client.token_hash == digest, Client.enabled.is_(True)))
        if row is None:
            raise Unauthorized("接入凭据无效或已停用")
        if proof_label is not None and not hmac.compare_digest(
            proof, hmac.digest(agent_token(state, row).encode(), proof_label + proof_binding, "sha256")
        ):
            raise Unauthorized("接入证明无效")
        return row


GEO_FIELDS = ("country", "city", "latitude", "longitude")
# 最近在线时间的落库间隔；内存在线状态每次上报都会刷新。
LAST_SEEN_PERSIST_SECONDS = 60


async def ingest(state: ClientState, client_id, kind, payload):
    if not isinstance(payload, dict):
        raise ValueError("上报内容必须为对象")  # noqa: TRY004 - 协议错误统一处理
    # 仅映射 Agent 上报的机器信息；指标消息不持久化，也不创建采集配置。
    source = payload.get("system", payload) if kind == "system" else payload
    if not isinstance(source, dict):
        raise ValueError("机器信息必须为对象")  # noqa: TRY004 - 协议错误统一处理
    mapping = {"public_ipv4": "ipv4", "public_ipv6": "ipv6", "os": "os_name", "cpu_cores": "cpu_cores"}
    info = {}
    if kind in {"system", "heartbeat"}:
        for key, value in source.items():
            field = mapping.get(key, key)
            if field in MachineInfo.model_fields and value is not None:
                if value == "" or field == "cpu_cores" and value == 0:
                    continue
                info[field] = value
        info = MachineInfo.model_validate(info).model_dump(exclude_unset=True)
    location = None
    location_ip = None
    if info.get("ipv4") or info.get("ipv6"):
        ipv4, ipv6 = info.get("ipv4"), info.get("ipv6")
        if not ipv4:
            previous = (await get(state, client_id)).runtime
            ipv4 = previous.ipv4
            ipv6 = ipv6 or previous.ipv6
        location_ip = ipv4 or ipv6
        # Prefer the client's effective IPv4, including partial IPv6 reports.
        # File access stays outside the global database write transaction.
        location = await _geodata_service.client_location(state.geodata, ipv4, ipv6)
    now = utc_now()
    clock = time.monotonic()
    async with state.database.session(
        write=True, lock_key=f"client:{client_id}" if client_id else "default"
    ) as session:
        client = await session.get(Client, client_id)
        if client is None or not client.enabled:
            raise Forbidden("客户端已删除或停用")
        # 只改运行状态行；客户端管理字段及其 updated_at 不随心跳变化。
        row = client.runtime
        if not row.first_seen_at:
            row.first_seen_at = now
        if clock - state.persisted.get(client_id, -1000) >= LAST_SEEN_PERSIST_SECONDS or row.last_seen_at is None:
            row.last_seen_at = now
        effective_ip = info.get("ipv4") or row.ipv4 or info.get("ipv6") or row.ipv6
        ip_changed = effective_ip != (row.ipv4 or row.ipv6)
        if effective_ip != location_ip:
            # A concurrent report changed the preferred address during lookup.
            location = None
        if location is not None or ip_changed:
            for key in GEO_FIELDS:
                setattr(row, key, location[key] if location is not None else None)
        if info:
            for key, value in info.items():
                if getattr(row, key) != value:
                    setattr(row, key, value)
            if kind == "system":
                row.info_updated_at = now
        if kind in {"system", "heartbeat"} and "agent_version" in source:
            for listener in state.version_listeners:
                await listener(session, client_id, info.get("agent_version"), now)
    if kind == "heartbeat":
        for listener in state.heartbeat_listeners:
            listener(client_id, source.get("master_connection"))
    state.seen[client_id] = clock
    if row.last_seen_at == now:
        state.persisted[client_id] = clock


async def expire(state: ClientState):
    cutoff = time.monotonic() - 90
    state.seen = {key: value for key, value in state.seen.items() if value > cutoff}
