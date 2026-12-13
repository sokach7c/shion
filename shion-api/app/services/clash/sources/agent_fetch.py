"""经节点（Agent）代拉订阅：主控无法直连的订阅源由指定节点以固定 mihomo UA 拉取后回传。

节点只连接公网地址并限制时长与体积（见 Agent `internal/subfetch`）；回传正文为 gzip+base64，
这里解码后交给与直连相同的解析与合并流程。节点离线、停用、版本过低等属于暂时性失败，
文案不含超时/HTTP 状态等关键词，不会累计到停用自动更新的稳定失败中。
"""

from __future__ import annotations

import base64
import binascii
import zlib
from collections.abc import Awaitable, Callable
from typing import Any

from loguru import logger

from app.common.errors import AgentResponseError, Conflict, NotFound
from app.services.clash.sources.fetcher import FetchResult
from app.services.clash.sources.import_error import create_error_info

AGENT_USER_AGENT = "mihomo/1.19.24"
OPERATION_PATH = "/api/v1/operations/subscription_fetch"
MAX_TIMEOUT = 30.0
MAX_BYTES = 10 * 1024 * 1024

AgentCall = Callable[..., Awaitable[dict[str, Any]]]

# Agent 错误码 → (公开文案, 错误分类, 附带的 HTTP 状态)
_AGENT_ERRORS: dict[str, tuple[str, str, int | None]] = {
    "private_address": ("订阅地址解析到内网或保留地址，节点拒绝访问", "security", None),
    "invalid_url": ("订阅地址无效，节点拒绝访问", "security", None),
    "invalid_redirect": ("订阅重定向到无效地址，节点拒绝访问", "security", None),
    "insecure_redirect": ("订阅从 HTTPS 重定向到 HTTP，节点拒绝访问", "security", None),
    "dns_failed": ("节点无法解析订阅域名（DNS）", "network", None),
    "connect_failed": ("节点无法连接订阅服务器", "network", None),
    "tls_failed": ("节点与订阅服务器的 TLS 证书校验失败（certificate）", "network", None),
    "timeout": ("经节点拉取订阅请求超时（ETIMEDOUT）", "network", None),
    "redirect_limit": ("订阅重定向次数过多", "network", 310),
    "too_large": ("订阅响应过大", "network", 413),
    "busy": ("节点代拉任务繁忙，稍后自动重试", "network", None),
}


def _unavailable(message: str) -> FetchResult:
    return FetchResult(
        ok=False,
        error=message,
        public_reason=message,
        error_info=create_error_info("network", message, message, user_facing=True),
    )


def _failed(message: str, category: str, status: int | None = None) -> FetchResult:
    return FetchResult(
        ok=False,
        status=status,
        error=message,
        public_reason=f"HTTP {status}" if status and status >= 400 else message,
        error_info=create_error_info(category, message, message, status),
    )


def _decode_body(encoded: Any, size: Any, max_bytes: int) -> str | None:
    if not isinstance(encoded, str) or type(size) is not int or not 0 <= size <= max_bytes:
        return None
    try:
        compressed = base64.b64decode(encoded, validate=True)
        inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = inflater.decompress(compressed, max_bytes + 1)
    except (binascii.Error, zlib.error):
        return None
    if len(raw) != size or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
        return None
    return raw.decode("utf-8", errors="replace")


async def agent_fetch_text(
    call: AgentCall | None,
    client_id: str,
    url: str,
    *,
    user_agent: str = AGENT_USER_AGENT,
    purpose: str = "content",
    timeout: float,
    max_bytes: int,
    allow_unsafe: bool = False,
) -> FetchResult:
    """与直连 fetch_text 同签名；UA 固定为 mihomo，忽略调用方传入的 UA 与 allow_unsafe。"""
    del user_agent, allow_unsafe
    if call is None:
        return _unavailable("节点通道尚未启动，暂时无法经节点拉取")
    budget = max(1.0, min(float(timeout), MAX_TIMEOUT))
    limit = max(1, min(int(max_bytes), MAX_BYTES))
    payload = {"url": url, "user_agent": AGENT_USER_AGENT, "timeout_ms": int(budget * 1000), "max_bytes": limit}
    try:
        reply = await call(client_id, "POST", OPERATION_PATH, payload, timeout=budget + 10)
    except NotFound:
        return _unavailable("拉取节点不存在，请在高级编辑中重新选择节点")
    except Conflict:
        return _unavailable("拉取节点已停用，请启用节点或重新选择")
    except AgentResponseError as error:
        if error.status == 404:
            return _unavailable("拉取节点的 Agent 版本过低，不支持代拉订阅，请先升级 Agent")
        if error.status == 400:
            return _failed("节点拒绝了拉取请求：订阅地址无效", "security")
        logger.warning("经节点拉取订阅失败：用途={}，状态={}", purpose, error.status)
        return _unavailable(f"节点代拉失败（状态 {error.status}），稍后重试")
    except TimeoutError:
        return _unavailable("等待节点回传订阅内容超时，稍后自动重试")
    except (ConnectionError, OSError):
        return _unavailable("拉取节点离线或未连接，暂时无法拉取")
    if not isinstance(reply, dict):
        return _unavailable("节点回传格式无效")
    status = reply.get("status") if type(reply.get("status")) is int else None
    code = reply.get("error_code")
    if code:
        if code == "http_status" and status:
            return _failed(f"HTTP {status}", "network", status)
        message, category, extra = _AGENT_ERRORS.get(str(code), ("节点拉取订阅失败", "network", None))
        logger.warning("经节点拉取订阅失败：用途={}，原因={}", purpose, code)
        return _failed(message, category, extra)
    if reply.get("encoding") != "gzip+base64":
        return _unavailable("节点回传格式无效")
    content = _decode_body(reply.get("body"), reply.get("size"), limit)
    if content is None:
        return _failed("订阅响应过大或节点回传内容损坏", "network", 413)
    raw_headers = reply.get("headers")
    headers: dict[str, Any] = raw_headers if isinstance(raw_headers, dict) else {}
    return FetchResult(
        ok=True,
        content=content,
        headers={str(key).lower(): value for key, value in headers.items() if isinstance(value, str)},
        status=status or 200,
    )
