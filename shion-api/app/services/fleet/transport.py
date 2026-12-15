"""Agent 接入与 RPC。单个请求失败后不重试远端变更。"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlencode
from weakref import WeakValueDictionary

from loguru import logger
from starlette.websockets import WebSocketDisconnect

import app.services.fleet.clients as _clients_service
from app.common.errors import (
    AgentResponseError,
    Forbidden,
    NotFound,
    ServiceError,
    TooLarge,
    Unauthorized,
)
from app.services.fleet.clients import ClientState
from app.services.fleet.upgrade_errors import REASONS, STAGES

PROBE_FRAMES = {
    "probe_sync": ("sync", "probe_config"),
    "probe_report": ("report", "probe_report_result"),
}

PROBE_LIMIT = 2 * 1024 * 1024
LIMIT = 4 * 1024 * 1024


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


def bearer_token(authorization: str) -> str:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token or any(ch.isspace() for ch in token):
        raise Unauthorized("缺少有效接入凭据")
    return token


def instance_id(payload) -> str:
    value = payload.get("instance_id", "")
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        return ""
    return value


class PeerState:
    def __init__(self, socket, instance_id: str = "", remote_ip: str = ""):
        self.instance_id, self.remote_ip = instance_id, remote_ip
        self.socket = socket
        self.closed = False
        self.workers: list[asyncio.Task] = []
        self.pending = {}
        self.streams = {}
        self.lock = asyncio.Lock()

    async def send(self, kind, payload):
        async with self.lock:
            if self.closed:
                raise AgentRequestNotSent("Agent 连接已关闭")
            frame = pack({"type": kind, "payload": payload})
            if len(frame) > LIMIT:
                raise AgentRequestNotSent("WebSocket 消息过大")
            try:
                await self.socket.send_text(frame.decode())
            except (WebSocketDisconnect, RuntimeError, OSError) as exc:
                raise ConnectionError("Agent 消息发送中断，请核对远端状态") from exc


async def send_backpressure(peer: PeerState, kind: str, payload: dict) -> None:
    request_id = payload.get("request_id")
    if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
        return
    if kind == "xray_sync":
        reply_kind = "xray_sync_reply"
        result = {"request_id": request_id, "status": 503, "code": "xray_sync_backpressure"}
    else:
        _, reply_kind = PROBE_FRAMES[kind]
        result = {"request_id": request_id, "version": 5, "result": "backpressure"}
    with contextlib.suppress(TimeoutError):
        async with asyncio.timeout(0.1):
            await peer.send(reply_kind, result)


class TransportState:
    def __init__(self, service: ClientState):
        self.service = service
        _clients_service.on_disconnect(service, self.disconnect)
        self.peers: dict[str, PeerState] = {}
        self.connect_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self.worker = None
        self.reports: dict[str, Callable[[str, Any], Awaitable[Any]]] = {}

    async def xray_wake(self, cid: str) -> bool:
        peer = self.peers.get(cid)
        if peer is None:
            return False
        try:
            async with asyncio.timeout(3):
                await peer.send("xray_wake", {})
            return True
        except Exception:
            return False

    def route(self, kind: str, handler: Callable[[str, Any], Awaitable[Any]]):
        self.reports[kind] = handler

    async def start(self):
        self.worker = asyncio.create_task(self.poll())

    async def stop(self):
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        for server_id in list(self.peers):
            await self.disconnect(server_id)

    async def disconnect(self, server_id):
        async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
            await self._disconnect(server_id)

    async def _disconnect(self, server_id):
        _clients_service.mark_offline(self.service, server_id)
        peer = self.peers.pop(server_id, None)
        if peer:
            peer.closed = True
            for worker in peer.workers:
                worker.cancel()
            for future in peer.pending.values():
                if not future.done():
                    future.set_result(None)
            with contextlib.suppress(Exception):
                async with asyncio.timeout(3):
                    await peer.socket.close(code=1000)

    async def websocket(self, socket):
        await socket.accept()
        server_id = None
        authenticated = False
        client = getattr(socket, "client", None)
        peer = PeerState(socket, remote_ip=client.host if client else "")
        try:
            async with asyncio.timeout(15):
                auth = await self.receive(socket)
                if auth.get("type") != "auth":
                    raise Unauthorized("缺少认证")
                payload = auth["payload"]
                header = getattr(socket, "headers", {}).get("authorization")
                token = payload.pop("token", None)
                if header is not None:
                    bearer = bearer_token(header)
                    if token is not None and token != bearer:
                        raise Unauthorized("接入凭据不一致")
                    token = bearer
                row = await _clients_service.authenticate(self.service, token)
                server_id = row.id
                peer.instance_id = instance_id(payload)
                if not peer.instance_id:
                    await peer.send("auth_result", {"success": False, "code": "invalid_identity"})
                    await socket.close(code=1008)
                    return
                async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
                    # Admission can wait behind a concurrent credential rotation.
                    await _clients_service.authenticate(self.service, token)
                    previous = self.peers.get(server_id)
                    if previous:
                        if previous.instance_id != peer.instance_id or previous.remote_ip != peer.remote_ip:
                            logger.warning(
                                "Agent 连接接管 client_id={} instance={} -> {} remote_ip={} -> {}",
                                server_id,
                                previous.instance_id,
                                peer.instance_id,
                                previous.remote_ip,
                                peer.remote_ip,
                            )
                        await self._disconnect(server_id)
                    await _clients_service.ingest(self.service, server_id, "heartbeat", payload)
                    self.service.seen[server_id] = time.monotonic()
                    self.peers[server_id] = peer
                    await peer.send("auth_result", {"success": True, "message": "ok"})
                    authenticated = True
            xray_queue: asyncio.Queue = asyncio.Queue(maxsize=64)
            probe_queue: asyncio.Queue = asyncio.Queue(maxsize=64)
            last_overflow_warning = -float("inf")

            async def exchange_worker(queue: asyncio.Queue):
                while True:
                    frame, data = await queue.get()
                    if frame == "xray_sync":
                        await self.exchange_xray(peer, server_id, data)
                    else:
                        await self.exchange_probe(peer, server_id, frame, data)

            async with asyncio.TaskGroup() as group:
                peer.workers = [group.create_task(exchange_worker(queue)) for queue in (xray_queue, probe_queue)]
                try:
                    while self.peers.get(server_id) is peer:
                        async with asyncio.timeout(90):
                            message = await self.receive(socket)
                        if self.peers.get(server_id) is not peer:
                            break
                        kind, payload = message.get("type"), message.get("payload", {})
                        if kind in PROBE_FRAMES or kind in {"xray_sync", "rpc_reply", "rpc_stream_data", "heartbeat"}:
                            self.service.seen[server_id] = time.monotonic()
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
                            queue = xray_queue if kind == "xray_sync" else probe_queue
                            if queue.full():
                                now = time.monotonic()
                                if now - last_overflow_warning >= 30:
                                    logger.warning("Agent 同步队列已满，通知退避 client_id={} type={}", server_id, kind)
                                    last_overflow_warning = now
                                await send_backpressure(peer, kind, payload)
                            else:
                                queue.put_nowait((kind, payload))
                        elif kind == "heartbeat":
                            async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
                                if self.peers.get(server_id) is not peer:
                                    break
                                await _clients_service.ingest(self.service, server_id, kind, payload)
                            await peer.send("heartbeat_ack", {"server_time": int(time.time())})
                finally:
                    for worker in peer.workers:
                        worker.cancel()
        except Unauthorized:
            if not authenticated:
                with contextlib.suppress(Exception):
                    async with asyncio.timeout(1):
                        await peer.send("auth_result", {"success": False, "code": "unauthorized"})
            with contextlib.suppress(Exception):
                await socket.close(code=1008)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - 单个连接错误不影响接入服务
            logger.info("Agent connection ended: {}", type(exc).__name__)
        finally:
            if server_id is not None:
                async with self.connect_locks.setdefault(server_id, asyncio.Lock()):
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
    async def receive(socket):
        data = await socket.receive_text()
        size = len(data.encode())
        if size > LIMIT:
            raise TooLarge("上报过大", code="payload_too_large")
        message = unpack(data)
        if not isinstance(message.get("payload"), dict):
            raise ValueError("消息载荷必须为对象")
        if message.get("type") in PROBE_FRAMES and size > PROBE_LIMIT + 256:
            raise TooLarge("探针上报过大", code="payload_too_large")
        return message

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
        peer = self.peers.get(server_id)
        if peer is None:
            raise AgentRequestNotSent("Agent 未连接")
        async with asyncio.timeout(timeout):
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
                if reply is None:
                    raise ConnectionError("Agent 连接断开，请核对远端状态")
                if collector:
                    return collector.finish(reply.get("status"))
                return self.reply(reply.get("status"), reply.get("body"), migration=migration)
            finally:
                peer.pending.pop(request_id, None)
                peer.streams.pop(request_id, None)
                if not future.done():
                    future.cancel()

    async def refresh(self, server_id):
        result = await self.call(server_id, "GET", "/api/v1/agent/info")
        await _clients_service.ingest(self.service, server_id, "system", result)
        return _clients_service.public(self.service, await _clients_service.get(self.service, server_id))

    async def poll(self):
        while True:
            await _clients_service.expire(self.service)
            await asyncio.sleep(5)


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
