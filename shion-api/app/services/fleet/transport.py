"""Agent 接入与 RPC。单个请求失败后不重试远端变更。"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import json
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlencode
from weakref import WeakValueDictionary

import httpx
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from loguru import logger
from sqlalchemy import select

import app.services.fleet.clients as _clients_service
from app.common.errors import (
    AgentResponseError,
    Conflict,
    Forbidden,
    Invalid,
    NotFound,
    PreconditionFailed,
    ServiceError,
    TooLarge,
    Unauthorized,
)
from app.core.vault import derive_key
from app.models import Client
from app.services.fleet.channel import (
    HANDSHAKE_HTTP_PUSH,
    HANDSHAKE_WEBSOCKET,
    Channel,
    encoded,
    handshake_message,
    push_aad,
    push_identity,
    raw,
)
from app.services.fleet.clients import ClientState
from app.services.fleet.upgrade_errors import REASONS, STAGES

PROBE_FRAMES = {
    "probe_sync": ("sync", "probe_config"),
    "probe_config_applied": ("applied", "probe_config_applied_result"),
    "probe_epoch": ("epoch", "probe_epoch_result"),
    "probe_report": ("report", "probe_report_result"),
}

PROBE_LIMIT = 2 * 1024 * 1024
LIMIT = 4 * 1024 * 1024
USER_AGENT = "shion-agent/0.1"
# Agent 缓存 Pull 会话 1 小时；主控提前续期，过期或 Agent 重启时按 412 重新握手。
PULL_SESSION_SECONDS = 50 * 60
# Pull 通道的令牌证明标签（与 Agent securechan.PullProof* 一致）。令牌本身从不出现在报文中：
# 握手证明绑定主控签名的临时公钥，Agent 以证明绑定双方临时公钥回应，防止中间人替换密钥。
PULL_PROOF_MASTER = b"shion-pull-kx-v1"
PULL_PROOF_REQUEST = b"shion-pull-request-v1"
PULL_PROOF_AGENT = b"shion-pull-agent-v1"


def pull_proof(token: str, label: bytes, *parts: bytes) -> bytes:
    return hmac.new(token.encode(), label + b"".join(parts), hashlib.sha256).digest()


def reject_non_finite(value):
    raise ValueError("Non-finite JSON number")


def unpack(data):
    value = json.loads(data, parse_constant=reject_non_finite)
    if not isinstance(value, dict):
        raise ValueError("Message must be an object")
    return value


def pack(value):
    return json.dumps(value, allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()


class AgentRequestNotSent(ConnectionError):
    """Transport failed before dispatching the operation."""


class MigrationRejected(ConnectionError):
    def __init__(self, code):
        self.code = code
        super().__init__("Agent rejected controller migration")


MIGRATION_ERRORS = {
    "maintenance_busy",
    "cli_override",
    "config_unavailable",
    "migration_conflict",
    "restart_pending",
    "target_unreachable",
    "identity_mismatch",
    "config_write_failed",
    "config_sync_failed",
}


TOKEN_IN_USE = "该客户端 Token 已被另一在线节点占用"
MACHINE_MISMATCH = "该客户端 Token 已绑定其他服务器，请在主控端切换绑定或轮转凭据"
IDENTITY_REQUIRED = "缺少有效的服务器标识，请重新安装最新版 Agent"


def instance_id(payload) -> str:
    value = payload.get("instance_id", "")
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        return ""
    return value


def machine_id(payload) -> str:
    value = payload.get("machine_id", "")
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        return ""
    return value


def safe_metadata(value) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = "".join(ch for ch in value.strip() if ord(ch) >= 32)
    return cleaned[:120]


@dataclass
class PushChannelState:
    channel: Channel
    created_at: float = field(default_factory=time.monotonic)
    last_active_at: float = field(default_factory=time.monotonic)
    instance_id: str = ""
    machine_id: str = ""
    remote_ip: str = ""
    pending: bool = False
    previous: PushChannelState | None = None


class PeerState:
    def __init__(self, socket, channel, instance_id: str = "", remote_ip: str = "", machine_id: str = ""):
        self.instance_id, self.remote_ip, self.machine_id = instance_id, remote_ip, machine_id
        self.last_seen = time.monotonic()
        self.socket, self.channel = socket, channel
        self.pending = {}
        self.streams = {}
        self.lock = asyncio.Lock()

    async def send(self, kind, payload):
        async with self.lock:
            await self.socket.send_bytes(self.channel.encrypt(pack({"type": kind, "payload": payload})))


class TransportState:
    def __init__(self, service: ClientState):
        self.service = service
        _clients_service.on_disconnect(service, self.disconnect)
        _clients_service.on_delete(service, self.deleted)
        self.identity = Ed25519PrivateKey.from_private_bytes(derive_key("server-identity:"))
        self.peers = {}
        self.push_channels: dict[str, PushChannelState] = {}
        self.connect_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self.push_channel_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self.http_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        # 客户端 → (Pull 加密通道, 失效时间, Agent 地址)；仅在持有 http_locks 时读写。
        self.pull_channels: dict[str, tuple[Channel, float, str]] = {}
        self.http = None
        self.worker = None
        # HTTP 通道上由其他领域处理的加密上报（如 xray/sync），由对应服务构造时登记。
        self.reports: dict[str, Callable[[str, Any], Awaitable[Any]]] = {}
        self.refresh_at = {}

    def route(self, kind: str, handler: Callable[[str, Any], Awaitable[Any]]):
        """登记 HTTP 加密上报的处理器；处理器接收客户端 ID 与解密后的载荷。"""
        self.reports[kind] = handler

    @property
    def public_key(self):
        return encoded(raw(self.identity.public_key()))

    async def start(self):
        self.http = httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=15)
        self.worker = asyncio.create_task(self.poll())

    async def stop(self):
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        for server_id in list(self.peers):
            await self.disconnect(server_id)
        if self.http:
            await self.http.aclose()

    async def disconnect(self, server_id):
        async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
            async with self.push_channel_locks.setdefault(server_id, asyncio.Lock()):
                await self._disconnect(server_id)

    async def _disconnect(self, server_id):
        """Caller owns connect_lock then push_lock, including admission replacements."""
        _clients_service.mark_offline(self.service, server_id)
        peer = self.peers.pop(server_id, None)
        self.push_channels.pop(server_id, None)
        async with self.http_locks.setdefault(server_id, asyncio.Lock()):
            self.pull_channels.pop(server_id, None)
        if peer:
            for future in peer.pending.values():
                if not future.done():
                    future.set_exception(ConnectionError("Agent 连接断开，请核对远端状态"))
            with contextlib.suppress(Exception):
                await peer.socket.close(code=1000)

    async def deleted(self, server_id):
        await self.disconnect(server_id)
        # Drain an already-running pull RPC before removing its cached channel.
        # Queued calls recheck existence after acquiring the lock. Weak registries
        # keep one lock until all waiters finish, then reclaim it without splitting it.
        async with self.http_locks.setdefault(server_id, asyncio.Lock()):
            self.pull_channels.pop(server_id, None)
        self.refresh_at.pop(server_id, None)

    async def is_peer_alive(self, peer: PeerState, timeout: float = 3.0) -> bool:
        request_id = secrets.token_urlsafe(16)
        future = asyncio.get_running_loop().create_future()
        peer.pending[request_id] = future
        try:
            async with asyncio.timeout(timeout):
                await peer.send(
                    "rpc_call",
                    {"request_id": request_id, "method": "GET", "path": "/api/v1/agent/info", "timeout_ms": 2500},
                )
                reply = await future
                status = reply.get("status")
                return type(status) is int and 200 <= status < 300
        except Exception:  # noqa: BLE001 - 活体探测失败仅意味着旧连接无法确认存活
            return False
        finally:
            peer.pending.pop(request_id, None)
            if future.done() and not future.cancelled():
                future.exception()
            future.cancel()

    async def admit(
        self,
        server_id: str,
        incoming_id: str,
        incoming_machine_id: str,
        incoming_ip: str,
        *,
        incoming_hostname: str = "",
        incoming_os: str = "",
    ) -> bool:
        """Check machine binding and runtime exclusivity under connect_lock then push_lock.

        Returns True when the client has no bound machine yet and should bind `incoming_machine_id`.
        """
        current = await _clients_service.get(self.service, server_id)
        if not current.enabled:
            raise Unauthorized("客户端已停用")
        bound = current.runtime.bound_machine_id
        if bound is not None and bound != incoming_machine_id:
            active = self.peers.get(server_id) or self.push_channels.get(server_id)
            existing_ip = (
                active.remote_ip if active is not None else (current.runtime.ipv4 or current.runtime.ipv6 or "")
            )
            _clients_service.record_token_conflict(
                self.service,
                server_id,
                reason="machine_mismatch",
                existing_ip=existing_ip,
                incoming_ip=incoming_ip,
                existing_id=bound,
                incoming_id=incoming_id,
                incoming_machine_id=incoming_machine_id,
                incoming_hostname=incoming_hostname,
                incoming_os=incoming_os,
            )
            logger.warning(
                "Agent machine_mismatch: client_id={} bound_machine={} incoming_machine={} incoming_ip={}",
                server_id,
                bound[:12],
                incoming_machine_id[:12],
                incoming_ip,
            )
            raise Conflict(MACHINE_MISMATCH, code="token_in_use")

        existing = self.peers.get(server_id)
        if existing is not None:
            if incoming_id == existing.instance_id:
                return bound is None
            occupied = await self.is_peer_alive(existing)
        else:
            existing = self.push_channels.get(server_id)
            if existing is None:
                return bound is None
            occupied = time.monotonic() - existing.last_active_at < 45 and existing.instance_id != incoming_id
        if occupied:
            _clients_service.record_token_conflict(
                self.service,
                server_id,
                reason="live_session",
                existing_ip=existing.remote_ip,
                incoming_ip=incoming_ip,
                existing_id=existing.instance_id,
                incoming_id=incoming_id,
                incoming_machine_id=incoming_machine_id,
                incoming_hostname=incoming_hostname,
                incoming_os=incoming_os,
            )
            logger.warning(
                "Agent token_in_use: client_id={} existing_ip={} incoming_ip={}",
                server_id,
                existing.remote_ip,
                incoming_ip,
            )
            raise Conflict(TOKEN_IN_USE, code="token_in_use")
        return bound is None

    async def websocket(self, socket):
        await socket.accept()
        server_id, peer = None, None
        workers: list[asyncio.Task] = []
        try:
            async with asyncio.timeout(15):
                message = await socket.receive_text()
                if len(message) > 4096:
                    raise ValueError("握手过大")
                exchange = unpack(message)
                if exchange.get("type") != "key_exchange":
                    raise ValueError("需要加密握手")
                agent = base64.b64decode(exchange["payload"]["agent_ephemeral_pub"], validate=True)
                channel, master = Channel.exchange(agent)
                await socket.send_json(
                    {
                        "type": "key_exchange_resp",
                        "payload": {
                            "master_ephemeral_pub": encoded(master),
                            # v1 仅供旧版 Agent；新版 Agent 只接受绑定双方临时公钥的 v2。
                            "signature": encoded(self.identity.sign(master)),
                            "signature_v2": encoded(
                                self.identity.sign(handshake_message(HANDSHAKE_WEBSOCKET, agent, master))
                            ),
                        },
                    }
                )
                auth = await self.receive(socket, channel)
                if auth.get("type") != "auth":
                    raise ValueError("缺少认证")
                payload = auth["payload"]
                row = await _clients_service.authenticate(self.service, payload.get("token"))
                server_id = row.id
                incoming_id = instance_id(payload)
                incoming_machine_id = machine_id(payload)
                incoming_hostname = safe_metadata(payload.get("hostname"))
                incoming_os = safe_metadata(payload.get("os_name") or payload.get("os"))
                client = getattr(socket, "client", None)
                incoming_ip = client.host if client else ""
                peer = PeerState(socket, channel, incoming_id, incoming_ip, incoming_machine_id)
                if not incoming_id or not incoming_machine_id:
                    await peer.send(
                        "auth_result",
                        {"success": False, "code": "invalid_identity", "message": IDENTITY_REQUIRED},
                    )
                    await socket.close(code=1008)
                    return
                async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
                    async with self.push_channel_locks.setdefault(server_id, asyncio.Lock()):
                        # Authentication may predate a token rotation while waiting for admission.
                        await _clients_service.authenticate(self.service, payload.get("token"))
                        try:
                            needs_bind = await self.admit(
                                server_id,
                                incoming_id,
                                incoming_machine_id,
                                incoming_ip,
                                incoming_hostname=incoming_hostname,
                                incoming_os=incoming_os,
                            )
                        except Conflict as error:
                            await peer.send(
                                "auth_result", {"success": False, "code": error.code, "message": error.detail}
                            )
                            await socket.close(code=1008)
                            return
                        if needs_bind:
                            await _clients_service.bind_machine(self.service, server_id, incoming_machine_id)
                        previous = self.peers.get(server_id) or self.push_channels.get(server_id)
                        previous_id = previous.instance_id if previous is not None else ""
                        await self._disconnect(server_id)
                        await peer.send("auth_result", {"success": True, "message": "ok"})
                        self.peers[server_id] = peer
                        if previous_id != incoming_id:
                            _clients_service.resolve_token_conflict_on_takeover(
                                self.service, server_id, incoming_id=incoming_id, previous_id=previous_id
                            )
                        payload = {k: v for k, v in payload.items() if k != "token"}
                        await _clients_service.ingest(self.service, server_id, "heartbeat", payload)
            queue: asyncio.Queue = asyncio.Queue(maxsize=8)

            async def exchange_worker():
                while True:
                    frame, data = await queue.get()
                    if frame == "xray_sync":
                        await self.exchange_xray(peer, server_id, data)
                    else:
                        await self.exchange_probe(peer, server_id, frame, data)

            async with asyncio.TaskGroup() as group:
                workers = [group.create_task(exchange_worker()) for _ in range(2)]
                try:
                    while self.peers.get(server_id) is peer:
                        async with asyncio.timeout(90):
                            message = await self.receive(socket, channel)
                        if self.peers.get(server_id) is not peer:
                            break
                        peer.last_seen = time.monotonic()
                        kind, payload = message.get("type"), message.get("payload", {})
                        if kind == "rpc_reply":
                            future = peer.pending.get(payload.get("request_id"))
                            if future and not future.done():
                                future.set_result(payload)
                        elif kind == "rpc_stream_data":
                            collector = peer.streams.get(payload.get("request_id"))
                            if collector:
                                collector.feed(payload.get("data", ""))
                        elif kind == "xray_sync" or kind in PROBE_FRAMES:
                            # Bound both running handlers and queued frames without blocking RPC replies.
                            queue.put_nowait((kind, payload))
                        elif kind == "heartbeat":
                            await _clients_service.ingest(self.service, server_id, kind, payload)
                            await peer.send("heartbeat_ack", {"server_time": int(time.time())})
                finally:
                    for worker in workers:
                        worker.cancel()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - 单个连接错误不影响接入服务
            logger.info("Agent connection ended: {}", type(exc).__name__)
        finally:
            for worker in workers:
                worker.cancel()
            await asyncio.gather(*workers, return_exceptions=True)
            if server_id is not None and peer is not None:
                async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
                    async with self.push_channel_locks.setdefault(server_id, asyncio.Lock()):
                        if self.peers.get(server_id) is peer:
                            await self._disconnect(server_id)
            with contextlib.suppress(Exception):
                await socket.close()

    async def exchange_xray(self, peer: PeerState, server_id: str, payload):
        if not isinstance(payload, dict):
            raise ValueError("无效的 Xray 同步帧")
        request_id = payload.get("request_id")
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
            raise ValueError("无效的 Xray 同步请求 ID")
        try:
            handler = self.reports.get("xray/sync")
            if handler is None:
                raise NotFound("Xray 同步尚未就绪")
            async with asyncio.timeout(20):
                result = await handler(server_id, payload.get("data"))
            reply = {"request_id": request_id, "status": 200, "data": result}
        except ServiceError as exc:
            reply = {"request_id": request_id, "status": exc.status_code, "code": exc.code, "error": exc.detail}
        except (ValueError, KeyError, TypeError):
            reply = {"request_id": request_id, "status": 400, "code": "invalid_xray_sync", "error": "Xray 同步消息无效"}
        except TimeoutError:
            reply = {"request_id": request_id, "status": 504, "code": "xray_sync_timeout", "error": "Xray 同步超时"}
        await peer.send("xray_sync_reply", reply)

    async def exchange_probe(self, peer, server_id, kind, payload):
        action, reply_kind = PROBE_FRAMES[kind]
        try:
            handler = self.reports.get("probe/" + action)
            if handler is None:
                raise NotFound("探针服务尚未就绪")
            async with asyncio.timeout(15):
                result = await handler(server_id, payload)
        except Forbidden:
            raise
        except (ServiceError, ValueError, KeyError, TypeError, TimeoutError) as error:
            timed_out = isinstance(error, TimeoutError)
            result = {
                "version": 5,
                "result": "backpressure" if timed_out else "rejected",
                "error": error.detail
                if isinstance(error, ServiceError)
                else "探针处理超时"
                if timed_out
                else "探针消息无效",
            }
            request_id = payload.get("request_id") if isinstance(payload, dict) else None
            if isinstance(request_id, str) and 1 <= len(request_id) <= 128:
                result["request_id"] = request_id
            logger.info(
                "探针消息处理失败 client_id={} action={} error_type={}", server_id, action, type(error).__name__
            )
        await peer.send(reply_kind, result)

    async def probe_changed(self):
        async def notify(peer):
            try:
                async with asyncio.timeout(3):
                    await peer.send("probe_config_changed", {"version": 5})
            except (ConnectionError, OSError, RuntimeError, TimeoutError):
                # Config sync runs every 30 seconds; missed hints require no replay.
                logger.debug("探针配置提示未送达，等待 Agent 定期同步")

        await asyncio.gather(*(notify(peer) for peer in tuple(self.peers.values())))

    @staticmethod
    async def receive(socket, channel):
        data = await socket.receive_bytes()
        if len(data) > LIMIT:
            raise ValueError("上报过大")
        plaintext = channel.decrypt(data)
        message = unpack(plaintext)
        if message.get("type") in PROBE_FRAMES and len(plaintext) > PROBE_LIMIT + 256:
            raise TooLarge("探针上报过大", code="payload_too_large")
        return message

    async def report(self, request, kind):
        if kind not in {
            "heartbeat",
            "disconnect",
            "xray/sync",
            "probe/sync",
            "probe/applied",
            "probe/epoch",
            "probe/report",
        }:
            raise NotFound("不支持此上报类型")
        if "x-key-exchange" in request.headers and request.headers.get("x-encrypted") == "1":
            raise Invalid("密钥交换与加密标记不能同时使用", code="invalid_encryption_headers", status_code=400)
        authorization = request.headers.get("authorization", "")
        try:
            proof_binding = base64.b64decode(request.headers.get("x-key-exchange", ""), validate=True)
            if proof_binding:
                proof_binding += request.headers.get("x-push-identity", "").encode()
        except ValueError as exc:
            raise Unauthorized("接入证明无效") from exc
        row = await _clients_service.authenticate(
            self.service, authorization, proof_label=b"shion-http-push-v1", proof_binding=proof_binding
        )
        body = bytearray()
        body_limit = PROBE_LIMIT + 25 if kind.startswith("probe/") else LIMIT
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > body_limit:
                    raise TooLarge("上报过大", code="payload_too_large")
        headers = {}
        push_lock = self.push_channel_locks.setdefault(row.id, asyncio.Lock())
        async with self.connect_locks.setdefault(row.id, asyncio.Lock()), push_lock:
            # Authentication can predate a slow body read and deletion/disablement.
            current = await _clients_service.get(self.service, row.id)
            if not current.enabled:
                raise Unauthorized("客户端已停用")
            # A slow body read or queued admission must not outlive credential rotation.
            await _clients_service.authenticate(
                self.service, authorization, proof_label=b"shion-http-push-v1", proof_binding=proof_binding
            )
            if exchange := request.headers.get("x-key-exchange"):
                if kind != "heartbeat":
                    raise PreconditionFailed("先通过基础心跳建立加密会话")
                payload = unpack(body)
                if (
                    not isinstance(payload, dict)
                    or payload.get("handshake") is not True
                    or not set(payload) <= {"handshake", "instance_id", "machine_id"}
                ):
                    raise Invalid("握手消息只能包含身份字段", code="invalid_handshake")
                incoming_id = instance_id(payload)
                incoming_machine_id = machine_id(payload)
                if not incoming_id or not incoming_machine_id:
                    raise Unauthorized(IDENTITY_REQUIRED)
                identity = push_identity(incoming_id, incoming_machine_id)
                if identity != request.headers.get("x-push-identity"):
                    raise Unauthorized(IDENTITY_REQUIRED)
                incoming_ip = request.client.host if request.client else ""
                agent = base64.b64decode(exchange, validate=True)
                channel, master = Channel.exchange(agent)
                await self.admit(row.id, incoming_id, incoming_machine_id, incoming_ip)
                if row.id in self.peers:
                    await self._disconnect(row.id)
                previous = self.push_channels.get(row.id)
                if previous and previous.pending:
                    previous = previous.previous
                cached = PushChannelState(
                    channel,
                    instance_id=incoming_id,
                    machine_id=incoming_machine_id,
                    remote_ip=incoming_ip,
                    pending=True,
                    previous=previous,
                )
                self.push_channels[row.id] = cached
                headers["X-Key-Exchange"] = encoded(master) + "|" + encoded(self.identity.sign(master))
                headers["X-Key-Exchange-Signature"] = encoded(
                    self.identity.sign(handshake_message(f"{HANDSHAKE_HTTP_PUSH}\n{identity}", agent, master))
                )
                return pack({"success": True}), headers
            else:
                if row.id in self.peers:
                    raise Conflict(TOKEN_IN_USE, code="token_in_use")
                cached = self.push_channels.get(row.id)
                if not cached or time.monotonic() - cached.created_at > 3600:
                    raise PreconditionFailed("加密会话已过期")
                if request.headers.get("x-encrypted") != "1":
                    raise ValueError("必须加密")
                channel = cached.channel
                identity = push_identity(cached.instance_id, cached.machine_id)
                payload = unpack(channel.decrypt(body, push_aad(kind, identity)))
                response_aad = push_aad(kind, identity, body)
                if kind == "heartbeat" and (
                    not isinstance(payload, dict)
                    or instance_id(payload) != cached.instance_id
                    or machine_id(payload) != cached.machine_id
                ):
                    raise Unauthorized(IDENTITY_REQUIRED)
                if kind == "disconnect":
                    disconnect_id = instance_id(payload) if isinstance(payload, dict) else ""
                    if not cached.instance_id or disconnect_id == cached.instance_id:
                        self.push_channels.pop(row.id, None)
                        _clients_service.mark_offline(self.service, row.id)
                    response = channel.encrypt(pack({"success": True}), response_aad)
                    headers["X-Encrypted"] = "1"
                    return response, headers
                confirming, previous = cached.pending, cached.previous
                if confirming:
                    if current.runtime.bound_machine_id is None:
                        await _clients_service.bind_machine(self.service, row.id, cached.machine_id)
                    cached.pending, cached.previous = False, None
        try:
            if handler := self.reports.get(kind):
                result = await handler(row.id, payload)
            else:
                await _clients_service.ingest(self.service, row.id, kind, payload)
                result = {"success": True}
        except BaseException:
            if confirming:
                async with self.connect_locks.setdefault(row.id, asyncio.Lock()), push_lock:
                    if self.push_channels.get(row.id) is cached:
                        if previous is None:
                            self.push_channels.pop(row.id)
                        else:
                            self.push_channels[row.id] = previous
            raise
        cached.last_active_at = time.monotonic()
        previous_id = previous.instance_id if previous else ""
        if confirming and previous_id != cached.instance_id:
            _clients_service.resolve_token_conflict_on_takeover(
                self.service, row.id, incoming_id=cached.instance_id, previous_id=previous_id
            )
        response = pack(result)
        async with push_lock:
            response = channel.encrypt(response, response_aad)
            headers["X-Encrypted"] = "1"
        return response, headers

    @staticmethod
    def reply(status, body, *, migration=False):
        if migration and status == 404:
            raise MigrationRejected("upgrade_required")
        if (
            migration
            and isinstance(body, dict)
            and isinstance(body.get("code"), str)
            and body["code"] in MIGRATION_ERRORS
        ):
            raise MigrationRejected(body["code"])
        if not isinstance(status, int) or not 200 <= status < 300 or not isinstance(body, dict):
            raise AgentResponseError(status, body)
        return body

    async def call(
        self, server_id, method, path, body=None, *, stream=False, timeout: float = 60, query=None, migration=False
    ) -> dict[str, Any]:
        if migration and path != "/api/v1/agent/master-url":
            raise ValueError("Migration transport is restricted to master URL management")
        collector = StreamState() if stream else None
        row = await _clients_service.get(self.service, server_id)
        if not row.enabled:
            raise Conflict("服务器已停用")
        async with asyncio.timeout(timeout):
            if peer := self.peers.get(server_id):
                request_id = secrets.token_urlsafe(16)
                future = asyncio.get_running_loop().create_future()
                peer.pending[request_id] = future
                if collector:
                    peer.streams[request_id] = collector
                try:
                    await peer.send(
                        "rpc_call",
                        {
                            "request_id": request_id,
                            "method": method,
                            "path": path,
                            "query": urlencode(query or {}),
                            "timeout_ms": int((timeout - 5) * 1000),
                            "body": body,
                            "stream": stream,
                        },
                    )
                    reply = await future
                    if collector:
                        return collector.finish(reply.get("status"))
                    return self.reply(reply.get("status"), reply.get("body"), migration=migration)
                finally:
                    peer.pending.pop(request_id, None)
                    peer.streams.pop(request_id, None)
                    if not future.done():
                        future.cancel()
            if (row.connection_mode == "websocket" and not migration) or not row.agent_address:
                raise AgentRequestNotSent("Agent 未连接或未设置管理地址")
            async with self.http_locks.setdefault(server_id, asyncio.Lock()):
                current = await _clients_service.get(self.service, server_id)
                if not current.enabled:
                    raise Conflict("服务器已停用")
                if (current.connection_mode == "websocket" and not migration) or not current.agent_address:
                    raise AgentRequestNotSent("Agent 未连接或未设置管理地址")
                if self.http is None:
                    raise AgentRequestNotSent("Agent 通道尚未启动")
                token = _clients_service.agent_token(self.service, current)
                base = current.agent_address.rstrip("/")
                headers = {
                    "Authorization": "Shion-Proof " + encoded(pull_proof(token, PULL_PROOF_REQUEST)),
                    "User-Agent": USER_AGENT,
                    "X-Encrypted": "1",
                    "Content-Type": "application/octet-stream",
                }
                url = httpx.URL(base + path + ("?" + urlencode(query) if query else ""))
                route = method.upper().encode() + b"\n" + url.raw_path
                for attempt in range(2):
                    try:
                        channel = await self.pull_channel(server_id, base, token)
                    except AgentResponseError:
                        raise
                    except (ConnectionError, TimeoutError) as error:
                        raise AgentRequestNotSent("Agent 握手失败，指令未发送") from error
                    try:
                        async with self.http.stream(
                            method,
                            url,
                            headers=headers,
                            content=channel.encrypt(pack(body) if body is not None else b"", b"pull-req-v1\n" + route),
                            timeout=timeout - 5,
                        ) as response:
                            status = response.status_code
                            encrypted = response.headers.get("X-Encrypted") == "1"
                            data = bytearray()
                            if encrypted:
                                async for chunk in response.aiter_bytes():
                                    data.extend(chunk)
                                    if len(data) > LIMIT:
                                        raise ValueError("响应过大")
                        if status == 412 and not encrypted:
                            # Agent 加密层未持有会话（重启或过期），请求未进入处理器：重新握手后只再发送一次。
                            self.pull_channels.pop(server_id, None)
                            if attempt == 0:
                                continue
                            raise AgentRequestNotSent("Agent 加密会话无法建立，请核对远端状态")
                        if not encrypted:
                            raise ValueError("Agent 响应未加密")
                        decoded = channel.decrypt(data, b"pull-resp-v1\n" + route)
                    except httpx.TransportError as exc:
                        self.pull_channels.pop(server_id, None)
                        raise ConnectionError("Agent 连接中断或不可达") from exc
                    except BaseException:
                        # 传输或解密失败时通道状态不确定：丢弃缓存，下次请求重新握手；失败的请求本身不重发。
                        self.pull_channels.pop(server_id, None)
                        raise
                    if collector:
                        collector.feed(decoded.decode())
                        return collector.finish(status)
                    return self.reply(
                        status, json.loads(decoded, parse_constant=reject_non_finite), migration=migration
                    )
                raise AgentRequestNotSent("Agent 加密会话无法建立，请核对远端状态")

    async def pull_channel(self, server_id, base, token) -> Channel:
        """返回缓存的 Pull 加密通道，必要时握手；调用方持有该客户端的 http_locks。"""
        cached = self.pull_channels.get(server_id)
        if cached and cached[2] == base and time.monotonic() < cached[1]:
            return cached[0]
        self.pull_channels.pop(server_id, None)
        if self.http is None:
            raise AgentRequestNotSent("Agent 通道尚未启动")
        private = X25519PrivateKey.generate()
        master = raw(private.public_key())
        stamp = str(int(time.time()))
        signed = b"shion-pull-kx-v1\n" + stamp.encode() + b"\n" + master
        try:
            response = await self.http.get(
                base + "/api/v1/agent/info",
                headers={
                    "Authorization": "Shion-Proof "
                    + encoded(pull_proof(token, PULL_PROOF_MASTER, master, stamp.encode())),
                    "User-Agent": USER_AGENT,
                    "X-Key-Exchange": encoded(master) + "|" + encoded(self.identity.sign(signed)) + "|" + stamp,
                },
            )
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise AgentResponseError(exc.response.status_code) from exc
        except httpx.TransportError as exc:
            raise ConnectionError("Agent 连接中断或不可达") from exc
        agent_part, _, proof_part = response.headers.get("X-Key-Exchange", "").partition("|")
        try:
            agent = base64.b64decode(agent_part, validate=True)
            proof = base64.b64decode(proof_part, validate=True)
        except ValueError as exc:
            raise ConnectionError("Agent 身份校验失败，请确认 Agent 已更新到配套版本") from exc
        if len(agent) != 32 or not hmac.compare_digest(proof, pull_proof(token, PULL_PROOF_AGENT, master, agent)):
            raise ConnectionError("Agent 身份校验失败，请确认 Agent 已更新到配套版本")
        channel = Channel(private, agent, master)
        self.pull_channels[server_id] = (channel, time.monotonic() + PULL_SESSION_SECONDS, base)
        return channel

    async def refresh(self, server_id):
        result = await self.call(server_id, "GET", "/api/v1/agent/info")
        await _clients_service.ingest(self.service, server_id, "system", result)
        return _clients_service.public(self.service, await _clients_service.get(self.service, server_id))

    async def poll(self):
        while True:
            started = time.monotonic()
            try:
                await _clients_service.expire(self.service)
                async with self.service.database.session() as session:
                    ids = list(
                        await session.scalars(
                            select(Client.id).where(
                                Client.enabled.is_(True),
                                Client.agent_address.is_not(None),
                                Client.agent_address != "",
                                Client.connection_mode != "websocket",
                            )
                        )
                    )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - 瞬态数据库错误不终止后台状态轮询
                logger.opt(exception=True).warning("客户端状态轮询异常，稍后重试：{}", type(exc).__name__)
                await asyncio.sleep(5)
                continue

            async def refresh_one(server_id):
                try:
                    if server_id in self.peers:
                        return
                    push = self.push_channels.get(server_id)
                    if push and time.monotonic() - push.last_active_at < 45:
                        return
                    if time.monotonic() - self.refresh_at.get(server_id, -1000) >= 15:
                        async with asyncio.timeout(15):
                            await self.refresh(server_id)
                        self.refresh_at[server_id] = time.monotonic()
                except Exception:  # noqa: BLE001 - 隔离单客户端轮询失败
                    logger.debug("Server refresh unavailable: {}", server_id)

            queue = iter(ids)

            async def worker():
                for server_id in queue:
                    await refresh_one(server_id)

            async with asyncio.TaskGroup() as pool:
                for _ in range(min(4, len(ids))):
                    pool.create_task(worker())
            # Keep liveness checks independent when monitoring reports are infrequent.
            await asyncio.sleep(max(1, 5 - (time.monotonic() - started)))


class StreamState:
    """Keep terminal events and allowlisted diagnostics, never command output."""

    def __init__(self):
        self.buffer = ""
        self.complete = False
        self.failed = False
        self.total = 0
        self.diagnostic = {}

    def feed(self, text):
        if not isinstance(text, str):
            self.failed = True
            return
        self.total += len(text)
        if self.total > LIMIT:
            self.failed = True
            return
        self.buffer += text
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            if not line.startswith("data:"):
                continue
            try:
                event = json.loads(line[5:].strip())
            except ValueError:
                continue
            if event.get("type") == "error":
                self.failed = True
                for field, allowed in (("stage", STAGES), ("reason", REASONS)):
                    value = event.get(field)
                    if isinstance(value, str) and value in allowed:
                        self.diagnostic[field] = value
            if event.get("type") == "complete":
                self.complete = True

    def finish(self, status):
        if type(status) is not int:
            raise ConnectionError("Agent 升级回执无效")
        if not 200 <= status < 300:
            raise AgentResponseError(status)
        return {"complete": self.complete, "failed": self.failed, **self.diagnostic}
