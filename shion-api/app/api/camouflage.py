"""Master camouflage ASGI gate: OpenAI-style decoy API, AI chat root, secret route prefix and strict 404."""

from __future__ import annotations

import asyncio
import json
import re
import secrets
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.portal import PORTAL_API, send_not_found

# Decoy API: every key looks valid-but-exhausted, so nothing ever succeeds yet every answer is OpenAI-shaped.
_DECOY_ENDPOINTS = {
    "/v1/chat/completions": "POST",
    "/v1/completions": "POST",
    "/v1/responses": "POST",
    "/v1/embeddings": "POST",
    "/v1/models": "GET",
}
_API_KEY = re.compile(r"sk-[A-Za-z0-9_-]{20,200}")
_MISSING_KEY = (
    "You didn't provide an API key. You need to provide your API key in an Authorization header "
    "using Bearer auth (i.e. Authorization: Bearer YOUR_KEY)."
)


def _header_values(scope: dict[str, Any], name: bytes) -> list[bytes]:
    return [value for key, value in scope.get("headers", ()) if key.lower() == name]


def has_portal_cookie(scope: dict[str, Any]) -> bool:
    for raw in _header_values(scope, b"cookie"):
        for chunk in raw.decode("latin1").split(";"):
            key, sep, value = chunk.strip().partition("=")
            if sep and key in {"shion_portal_session", "shion_portal_http_session"} and value.strip():
                return True
    return False


def is_decoy_api_path(path: str) -> bool:
    return path == "/v1" or path.startswith("/v1/")


def _decoy_error(scope: dict[str, Any]) -> tuple[int, str, str, str | None]:
    method = scope.get("method", "")
    path = scope["path"]
    authorization = _header_values(scope, b"authorization")
    scheme, _, key = (authorization[0].decode("latin1") if len(authorization) == 1 else "").partition(" ")
    key = key.strip()
    if scheme.lower() != "bearer" or not key:
        return 401, _MISSING_KEY, "invalid_request_error", None
    if not _API_KEY.fullmatch(key):
        return 401, "Incorrect API key provided.", "invalid_request_error", "invalid_api_key"
    expected = _DECOY_ENDPOINTS.get(path)
    if expected is None or method not in {expected, "HEAD" if expected == "GET" else expected}:
        return 404, f"Invalid URL ({method} {path[:200]})", "invalid_request_error", None
    return (
        429,
        "You exceeded your current quota, please check your plan and billing details.",
        "insufficient_quota",
        "insufficient_quota",
    )


async def send_decoy_api(scope: dict[str, Any], send) -> None:
    """Answer /v1/* like an OpenAI-compatible gateway: preflight, 401 without a key, 404 routes, 429 quota."""
    headers = [
        (b"access-control-allow-origin", b"*"),
        (b"x-request-id", f"req_{secrets.token_hex(16)}".encode("ascii")),
        (b"cache-control", b"no-store"),
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
    ]
    if scope.get("method") == "OPTIONS":
        headers += [
            (b"access-control-allow-methods", b"GET, POST, OPTIONS"),
            (b"access-control-allow-headers", b"authorization, content-type, openai-organization, openai-project"),
            (b"access-control-max-age", b"86400"),
        ]
        await send({"type": "http.response.start", "status": 204, "headers": headers})
        await send({"type": "http.response.body", "body": b""})
        return
    status, message, kind, code = _decoy_error(scope)
    body = json.dumps(
        {"error": {"message": message, "type": kind, "param": None, "code": code}},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    headers = [
        (b"content-type", b"application/json; charset=utf-8"),
        (b"content-length", str(len(body)).encode("ascii")),
        *headers,
    ]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": b"" if scope.get("method") == "HEAD" else body})


async def serve_camouflage_html(scope: dict[str, Any], send, page: Path) -> bool:
    if not page.is_file():
        return False
    data = await asyncio.to_thread(page.read_bytes)
    headers = [
        (b"content-type", b"text/html; charset=utf-8"),
        (b"content-length", str(len(data)).encode("ascii")),
        (b"cache-control", b"no-cache"),
        (b"content-security-policy", b"frame-ancestors 'none'"),
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
    ]
    await send({"type": "http.response.start", "status": 200, "headers": headers})
    await send({"type": "http.response.body", "body": b"" if scope.get("method") == "HEAD" else data})
    return True


def _is_root_subscription_path(scope: dict[str, Any], path: str) -> bool:
    if scope["type"] != "http":
        return False
    method = scope.get("method", "")
    if method in {"GET", "HEAD"}:
        if path.startswith("/s/") and len(path.split("/")) == 3:
            return True
        if path.startswith("/f/"):
            return True
        if path in {"/portal", "/portal/", "/portal/favicon.svg"} or path.startswith("/portal/assets/"):
            return True
    portal_header = b"1" in _header_values(scope, b"x-shion-portal")
    return path in PORTAL_API and portal_header and has_portal_cookie(scope)


async def serve_masked_public(app, scope: dict[str, Any], receive, send) -> None:
    """Serve root public paths, replacing every refusal with the canonical 404.

    Any error status, and any portal API answer without a verified portal session (including the
    idempotent logout), becomes the exact same 404 as an unknown path, so neither status codes,
    JSON bodies, header sets nor rate-limit replies reveal which public routes exist.
    """
    portal_api = scope["path"] in PORTAL_API
    if portal_api:
        scope["shion.portal"] = True
    masked = False

    async def guarded(message):
        nonlocal masked
        if message["type"] == "http.response.start":
            if message["status"] >= 400 or (portal_api and not scope.get("shion.authenticated")):
                masked = True
                await send_not_found(scope, send)
                return
        elif masked:
            return
        await send(message)

    await app(scope, receive, guarded)


class CamouflageMiddleware:
    """Enforce the decoy API, secret console prefix and strict root 404 for HTTP and WebSockets."""

    def __init__(self, app, *, base_path: str = "", camouflage_file: Callable[[], Path] | None = None):
        self.app = app
        self.base_path = base_path
        self.camouflage_file = camouflage_file

    async def __call__(self, scope: dict[str, Any], receive, send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return

        path: str = scope["path"]
        on_sub = bool(scope.get("shion.on_sub"))

        # Readiness probe: local-only when camouflage prefix is active.
        if scope["type"] == "http" and path == "/_shion_health":
            if scope.get("shion.local_health") or not self.base_path:
                await self.app(scope, receive, send)
                return
            await send_not_found(scope, send)
            return

        # OpenAI-compatible decoy API (master domain only).
        if not on_sub and scope["type"] == "http" and is_decoy_api_path(path):
            await send_decoy_api(scope, send)
            return

        # Without a prefix the master root is the console itself; only an independent
        # subscription domain still needs the anti-probe treatment below.
        if not self.base_path and not on_sub:
            await self.app(scope, receive, send)
            return

        scoped = dict(scope)
        if self.base_path:
            scoped["shion.base_path"] = self.base_path

        # Independent subscription domain: strictly allowlisted subscription/portal traffic only.
        if on_sub:
            if _is_root_subscription_path(scoped, path):
                await serve_masked_public(self.app, scoped, receive, send)
                return
            await send_not_found(scoped, send)
            return

        # Real master console & API under /{route_prefix}.
        if path == self.base_path or path.startswith(self.base_path + "/"):
            inner_path = path[len(self.base_path) :] or "/"
            if (
                inner_path == "/_shion_health"
                or inner_path in {"/portal", "/portal/"}
                or inner_path.startswith(("/portal/", "/s/", "/f/"))
            ):
                await send_not_found(scoped, send)
                return
            scoped["path"] = inner_path
            raw_path = scoped.get("raw_path")
            if isinstance(raw_path, bytes):
                raw_prefix = self.base_path.encode("ascii")
                if raw_path == raw_prefix:
                    scoped["raw_path"] = b"/"
                elif raw_path.startswith(raw_prefix + b"/"):
                    scoped["raw_path"] = raw_path[len(raw_prefix) :]
            scoped["shion.console"] = True
            await self.app(scoped, receive, send)
            return

        # Root camouflage AI chat page (standalone single-file HTML, strictly "/" only).
        if (
            scope["type"] == "http"
            and scope.get("method") in {"GET", "HEAD"}
            and path == "/"
            and self.camouflage_file is not None
        ):
            if await serve_camouflage_html(scoped, send, self.camouflage_file()):
                return
            await send_not_found(scoped, send)
            return

        # Root subscription short links, shared files and anti-probe passwordless portal.
        if _is_root_subscription_path(scoped, path):
            await serve_masked_public(self.app, scoped, receive, send)
            return

        await send_not_found(scoped, send)
