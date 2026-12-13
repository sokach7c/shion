"""Single managed listener switching cleanly between HTTP and HTTPS on one port."""

from __future__ import annotations

import asyncio
import socket
import ssl
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import h11
import uvicorn
from loguru import logger
from uvicorn.protocols.http.h11_impl import H11Protocol

from app.core import portal as _portal
from app.core.tls import TLSMaterial, probe
from app.schemas.config import AppConfig

HEADER_TIMEOUT = 15.0


class OriginProtocol(H11Protocol):
    header_timer: asyncio.TimerHandle | None = None

    def connection_made(self, transport):
        super().connection_made(transport)
        self.header_timer = self.loop.call_later(HEADER_TIMEOUT, transport.close)
        # Uvicorn copies this connection state into both HTTP and upgraded WS scopes.
        peer = transport.get_extra_info("ssl_object")
        self.app_state = {**self.app_state, "tls_hostname": getattr(peer, "shion_hostname", None)}

    def handle_events(self):
        super().handle_events()
        if self.conn.their_state is h11.IDLE:
            if self.header_timer is None:
                self.header_timer = self.loop.call_later(HEADER_TIMEOUT, self.transport.close)
        elif self.header_timer is not None:
            self.header_timer.cancel()
            self.header_timer = None

    def connection_lost(self, exc):
        if self.header_timer is not None:
            self.header_timer.cancel()
        super().connection_lost(exc)


class ManagedServer(uvicorn.Server):
    @contextmanager
    def capture_signals(self):
        yield


@dataclass
class Listener:
    server: ManagedServer
    task: asyncio.Task
    socket: socket.socket


class ListenerState:
    def __init__(self, config: AppConfig):
        self.config = config
        self.app: Any = None
        self.active: tuple[Listener, ...] = ()
        self.closing = False
        self.switching = False
        self.changed = asyncio.Event()
        self.lock = asyncio.Lock()
        self.operation: asyncio.Task | None = None
        self.tls_map: dict[str, TLSMaterial] = {}
        self.subscription_url: str = ""
        self.public_url = ""

    @property
    def local_host(self):
        return {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(self.config.server.listen, self.config.server.listen)

    @property
    def expected_count(self):
        return 1

    async def verify(self, *, restoring=False):
        if self.tls_map:
            for hostname, material in tuple(self.tls_map.items()):
                try:
                    await probe(self.local_host, self.config.server.port, material)
                except (ssl.SSLError, ConnectionResetError) as error:
                    sub_host = (urlsplit(self.subscription_url).hostname or "").encode("idna").decode()
                    if not restoring or hostname != sub_host or len(self.tls_map) == 1:
                        raise
                    del self.tls_map[hostname]
                    logger.warning("独立订阅 TLS 探测失败，已停用该 SNI 路由：异常={}", type(error).__name__)
        else:
            await probe(self.local_host, self.config.server.port)

    def select_context(self, connection, name, _context):
        selected = self.tls_map.get(name.lower()) if name else None
        if name is None and not self.subscription_url and len(self.tls_map) == 1:
            host = urlsplit(self.public_url).hostname
            candidate = self.tls_map.get(host) if host else None
            if candidate and candidate.ip_san:
                selected = candidate
        if selected is None:
            return ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME
        connection.context = selected.context
        connection.shion_hostname = selected.hostname
        return None

    def ssl_context(self, _config, _factory) -> ssl.SSLContext:
        if not self.tls_map:
            raise RuntimeError("TLS is unavailable")
        # This acceptor context stays alive across renewals; each handshake uses
        # the currently confirmed/candidate context via the SNI callback.
        context = next(iter(self.tls_map.values())).context
        context.set_servername_callback(self.select_context)
        return context

    async def replace(self, tls: dict[str, TLSMaterial], public_url: str, subscription_url: str):
        await self.stop_all()
        self.tls_map = tls
        self.subscription_url = subscription_url
        self.public_url = public_url
        await self.start(restoring=False)

    async def start(self, *, restoring=True):
        if self.active:
            raise RuntimeError("Listeners are already running")
        if self.tls_map and urlsplit(self.public_url).scheme != "https":
            raise RuntimeError("HTTPS requires a public HTTPS origin")
        self.active = (await self.open(self.config.server.port, secure_port=bool(self.tls_map)),)
        await self.verify(restoring=restoring)
        self.changed.set()

    async def dispatch(self, secure_port: bool, scope, receive, send):
        # Keep the readiness endpoint strictly loopback-only; external probes always get 404.
        if scope["type"] == "http" and scope["path"] == "/_shion_health":
            is_local = (b"host", b"localhost") in scope.get("headers", []) and (scope.get("client") or ("",))[0] in {
                self.local_host,
                "127.0.0.1",
                "::1",
            }
            if is_local:
                scope["shion.local_health"] = True
                await self.app(scope, receive, send)
                return
            await _portal.send_not_found(scope, send)
            return

        if self.closing:
            await _portal.send_not_found(scope, send)
            return
        if not await _portal.classify(self, secure_port, scope, send):
            return
        await self.app(scope, receive, send)

    async def open(self, port: int, *, secure_port: bool) -> Listener:
        if self.closing or self.app is None:
            raise RuntimeError("Listener runtime is unavailable")
        cfg = self.config
        use_tls = secure_port and bool(self.tls_map)

        async def endpoint(scope, receive, send):
            await self.dispatch(secure_port, scope, receive, send)

        sock = socket.socket(socket.AF_INET6 if ":" in cfg.server.listen else socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((cfg.server.listen, port))
            sock.listen(128)
            sock.setblocking(False)
            config = uvicorn.Config(
                endpoint,
                host=cfg.server.listen,
                port=port,
                lifespan="off",
                http=OriginProtocol,
                ssl_context_factory=self.ssl_context if use_tls else None,
                log_config=None,
                access_log=cfg.logging.access_log,
                log_level=cfg.logging.level.lower(),
                workers=1,
                proxy_headers=bool(cfg.server.trusted_proxies),
                forwarded_allow_ips=cfg.server.trusted_proxies,
                timeout_graceful_shutdown=int(cfg.server.shutdown_timeout.total_seconds()),
                server_header=False,
            )
            server = ManagedServer(config)
            task = asyncio.create_task(server.serve(sockets=[sock]))
            listener = Listener(server, task, sock)
            try:
                async with asyncio.timeout(10):
                    while not server.started:
                        if task.done():
                            await task
                            raise RuntimeError("Listener failed to start")
                        await asyncio.sleep(0.02)
            except BaseException:
                for acceptor in getattr(server, "servers", []):
                    acceptor.close()
                for connection in list(server.server_state.connections):
                    connection.transport.close()
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise
            logger.debug("后端监听已启动：协议={}，端口={}", "HTTPS" if use_tls else "HTTP", port)
            return listener
        except BaseException:
            sock.close()
            raise

    async def stop(self, listener: Listener):
        # Close acceptors immediately; Uvicorn drains HTTP and WebSocket connections.
        for server in listener.server.servers:
            server.close()
        listener.server.should_exit = True
        try:
            await asyncio.wait_for(
                asyncio.shield(listener.task), self.config.server.shutdown_timeout.total_seconds() + 3
            )
        except TimeoutError:
            for connection in list(listener.server.server_state.connections):
                connection.transport.close()
            for task in list(listener.server.server_state.tasks):
                task.cancel()
            listener.task.cancel()
            await asyncio.gather(listener.task, return_exceptions=True)
            raise RuntimeError("Listener shutdown was not confirmed") from None
        finally:
            listener.socket.close()
        logger.debug("后端监听已关闭")

    async def stop_all(self):
        previous, self.active = self.active, ()
        self.changed.set()
        results = await asyncio.gather(*(self.stop(listener) for listener in previous), return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result

    async def close(self):
        self.closing = True
        try:
            if self.operation and not self.operation.done():
                await self.operation
        finally:
            await self.stop_all()
