"""订阅源安全抓取：仅 HTTP(S)、拒绝内网目标、固定解析地址、限制重定向/时长/体积。"""

from __future__ import annotations

from dataclasses import dataclass, field

from loguru import logger

from app.core.safe_fetch import FetchError, request_bytes
from app.parsers.util import Json
from app.services.clash.sources.import_error import create_error_info, infer_category, sanitize_public_error_text

MAX_REDIRECTS = 3
ACCEPT = "text/plain, application/yaml, application/x-yaml, */*;q=0.8"


@dataclass
class FetchResult:
    ok: bool
    content: str = ""
    headers: dict[str, str] = field(default_factory=dict)
    status: int | None = None
    error: str = ""
    error_info: Json | None = None
    public_reason: str | None = None


def _failure(message: str, status: int | None = None) -> FetchResult:
    text = sanitize_public_error_text(message) or "获取 url 失败"
    return FetchResult(
        ok=False,
        status=status,
        error=text,
        public_reason=f"HTTP {status}" if status else text,
        error_info=create_error_info(infer_category(text), text, text, status),
    )


def _security_failure(message: str) -> FetchResult:
    return FetchResult(
        ok=False, error=message, public_reason=message, error_info=create_error_info("security", message, message)
    )


async def fetch_text(
    url: str,
    *,
    user_agent: str,
    purpose: str = "content",
    timeout: float,
    max_bytes: int,
    allow_unsafe: bool,
) -> FetchResult:
    try:
        response = await request_bytes(
            url,
            method="HEAD" if purpose == "userinfo" else "GET",
            headers={"User-Agent": user_agent, "Accept": ACCEPT, "Cache-Control": "no-cache"},
            limit=max_bytes,
            timeout=timeout,
            allow_private=allow_unsafe,
            redirects=MAX_REDIRECTS,
        )
    except FetchError as error:
        logger.warning("Clash 订阅抓取失败：用途={}，原因={}", purpose, error.code)
        if error.code in {
            "invalid_url",
            "private_host_blocked",
            "private_address_blocked",
            "redirect_downgrade",
            "dns_failed",
            "dns_no_address",
            "invalid_data",
        }:
            return _security_failure("订阅地址无效、无法解析或被来源安全策略拦截")
        if error.code == "timeout":
            return _failure("订阅请求超时（ETIMEDOUT）")
        if error.code == "size_limit":
            return _failure("订阅响应过大", 413)
        if error.code == "redirect_invalid":
            return _failure("订阅重定向次数过多", 310)
        return _failure("无法读取订阅，请检查网络、证书或地址")
    if not 200 <= response.status < 300:
        return _failure(f"HTTP {response.status}", response.status)
    return FetchResult(
        ok=True,
        content=response.body.decode("utf-8", errors="replace"),
        headers=dict(response.headers),
        status=response.status,
    )
