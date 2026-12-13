"""固定 DNS 解析结果、逐跳隔离、拒绝压缩编码并限制正文大小的共享 HTTP 下载。"""

import asyncio
import ipaddress
import json
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from loguru import logger

from app.common.urls import http_url


class FetchError(ValueError):
    """下载器生成的安全原因；不包含请求地址、响应正文或底层异常。"""

    def __init__(self, detail: str, *, code: str = "fetch_failed"):
        super().__init__(detail)
        self.code = code
        self.safe_detail = detail


def _fail(code: str, detail: str, *, exc: BaseException | None = None, quiet: bool = False) -> FetchError:
    # quiet：安全拦截等可预期拒绝，避免刷屏；其余一次 warning 作为底层诊断。
    if quiet:
        logger.debug("受控下载拦截：code={}", code)
    elif exc is None:
        logger.warning("受控下载失败：code={}", code)
    else:
        logger.warning("受控下载失败：code={}，异常={}", code, type(exc).__name__)
    return FetchError(detail, code=code)


async def checked_addresses(url, allow_private=False):
    if not http_url(url):
        raise _fail("invalid_url", "目标地址不能为空", quiet=True)
    parts = urlsplit(url)
    host = parts.hostname or ""
    if not allow_private and (host.lower() == "localhost" or host.lower().endswith((".localhost", ".local"))):
        raise _fail("private_host_blocked", "目标为本机或内网地址，已拦截", quiet=True)
    try:
        direct = ipaddress.ip_address(host)
        addresses = [str(direct)]
    except ValueError:
        try:
            async with asyncio.timeout(10):
                infos = await asyncio.get_running_loop().getaddrinfo(
                    host, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM
                )
            addresses = list(dict.fromkeys(str(info[4][0]) for info in infos))
        except (OSError, UnicodeError, TimeoutError) as exc:
            raise _fail("dns_failed", "目标域名解析失败", exc=exc) from None
    if not addresses:
        raise _fail("dns_no_address", "目标域名没有可用地址")
    for value in addresses:
        address = ipaddress.ip_address(value)
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        if not allow_private and (not address.is_global or address.is_multicast or address.is_reserved):
            raise _fail("private_address_blocked", "目标解析到本机、内网或保留地址，已拦截", quiet=True)
    return addresses


def pinned_request(client, method, url, address, *, headers=None, **kwargs):
    """Connect only to a checked IP, retaining the original HTTP Host and TLS identity."""
    parts = urlsplit(url)
    host = "[" + address + "]" if ":" in address else address
    authority = host + (":" + str(parts.port) if parts.port else "")
    pinned = urlunsplit((parts.scheme, authority, parts.path or "/", parts.query, ""))
    request_headers = httpx.Headers({"User-Agent": "shion/0.1"})
    request_headers.update(headers or {})
    request_headers["Accept-Encoding"] = "identity"
    request_headers["Host"] = parts.netloc
    return client.build_request(
        method,
        pinned,
        headers=request_headers,
        extensions={"sni_hostname": parts.hostname} if parts.scheme == "https" else {},
        **kwargs,
    )


def origin(url):
    parts = urlsplit(url)
    return parts.scheme.lower(), (parts.hostname or "").lower(), parts.port or (443 if parts.scheme == "https" else 80)


def request_timeout(timeout):
    return httpx.Timeout(connect=15, read=timeout, write=15, pool=15)


def _check_body(response: httpx.Response, limit: int) -> None:
    if response.headers.get("content-encoding", "identity").strip().lower() != "identity":
        raise _fail("unsupported_encoding", "不接受压缩编码的响应")
    length = response.headers.get("content-length", "")
    if length.isdecimal() and int(length) > limit:
        raise _fail("size_limit", "响应超过大小限制")


async def post_json(url: str, payload: dict, *, timeout: float = 10, limit: int = 65536):
    """One bounded JSON delivery to a public address; never follow redirects or replay POST."""
    try:
        async with (
            asyncio.timeout(timeout),
            httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=request_timeout(timeout)) as client,
        ):
            url = http_url(url)
            addresses = await checked_addresses(url)
            response = None
            for address in addresses:
                request = pinned_request(client, "POST", url, address, json=payload)
                try:
                    response = await client.send(request, stream=True)
                    break
                except httpx.ConnectError:
                    # Only a failed connection is safe to retry; never replay a sent POST.
                    continue
            if response is None:
                raise _fail("connection_failed", "无法连接目标服务或完成 TLS 握手")
            try:
                if response.is_redirect:
                    raise _fail("redirect_blocked", "JSON 投递不允许重定向")
                if not response.is_success:
                    raise _fail("http_status", f"JSON 投递返回 HTTP {response.status_code}")
                _check_body(response, limit)
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(body) + len(chunk) > limit:
                        raise _fail("size_limit", "响应超过大小限制")
                    body.extend(chunk)
                return json.loads(body)
            finally:
                await response.aclose()
    except FetchError:
        raise
    except (httpx.TimeoutException, TimeoutError) as exc:
        raise _fail("timeout", "JSON 投递或等待响应超时", exc=exc) from None
    except httpx.HTTPError as exc:
        raise _fail("transport_failed", "JSON 投递失败，请检查网络和目标服务", exc=exc) from None
    except OSError as exc:
        raise _fail("io_failed", "JSON 投递的系统网络操作失败", exc=exc) from None
    except ValueError as exc:
        raise _fail("invalid_data", "JSON 投递地址或响应格式无效", exc=exc) from None


@dataclass
class SafeResponse:
    status: int
    headers: httpx.Headers
    body: bytes


async def request_bytes(
    url: str,
    *,
    limit: int,
    timeout: float = 30,
    allow_private: bool = False,
    redirects: int = 3,
    sink=None,
    method: str = "GET",
    headers: Mapping[str, str] | None = None,
    accepted_statuses: range | tuple[int, ...] = range(200, 300),
) -> SafeResponse:
    """逐跳校验并固定地址；仅读取成功响应，sink 可接收受限流式正文。"""
    try:
        async with (
            asyncio.timeout(timeout),
            httpx.AsyncClient(
                trust_env=False,
                follow_redirects=False,
                timeout=request_timeout(timeout),
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as client,
        ):
            current = url
            forwarded = httpx.Headers(headers or {})
            for step in range(redirects + 1):
                addresses = await checked_addresses(current, allow_private)
                response = None
                for address in addresses:
                    request = pinned_request(client, method, current, address, headers=forwarded)
                    try:
                        response = await client.send(request, stream=True)
                        break
                    except httpx.ConnectError:
                        continue
                if response is None:
                    raise _fail("connection_failed", "无法连接目标服务或完成 TLS 握手")
                try:
                    if response.is_redirect:
                        location = response.headers.get("location")
                        if not location:
                            return SafeResponse(response.status_code, response.headers, b"")
                        if step == redirects:
                            raise _fail("redirect_invalid", "重定向过多或缺少目标")
                        target = urljoin(current, location)
                        if urlsplit(current).scheme == "https" and urlsplit(target).scheme == "http":
                            raise _fail("redirect_downgrade", "不允许从 HTTPS 重定向至 HTTP", quiet=True)
                        client.cookies.clear()
                        if origin(current) != origin(target):
                            for name in ("authorization", "cookie", "proxy-authorization", "x-api-key"):
                                forwarded.pop(name, None)
                        current = target
                        continue
                    if method == "HEAD" or response.status_code not in accepted_statuses:
                        return SafeResponse(response.status_code, response.headers, b"")
                    _check_body(response, limit)
                    chunks = []
                    size = 0
                    async for data in response.aiter_bytes():
                        size += len(data)
                        if size > limit:
                            raise _fail("size_limit", "响应超过大小限制")
                        if sink is None:
                            chunks.append(data)
                        else:
                            sink.write(data)
                    return SafeResponse(response.status_code, response.headers, b"".join(chunks))
                finally:
                    await response.aclose()
    except FetchError:
        raise
    except (httpx.TimeoutException, TimeoutError) as exc:
        raise _fail("timeout", "下载或等待响应超时", exc=exc) from None
    except httpx.HTTPError as exc:
        raise _fail("transport_failed", "HTTP 传输失败，请检查网络和目标服务", exc=exc) from None
    except OSError as exc:
        raise _fail("io_failed", "下载文件写入或系统网络操作失败", exc=exc) from None
    except ValueError as exc:
        raise _fail("invalid_data", "下载地址或响应格式无效", exc=exc) from None
    raise _fail("empty_response", "下载未返回有效内容")


async def fetch(url, *, limit, timeout=30, allow_private=False, redirects=3, sink=None):
    """When sink is set, write bounded bytes to its already-open private file."""
    response = await request_bytes(
        url,
        limit=limit,
        timeout=timeout,
        allow_private=allow_private,
        redirects=redirects,
        sink=sink,
        accepted_statuses=(200,),
    )
    if 300 <= response.status < 400:
        raise _fail("redirect_invalid", "重定向过多或缺少目标")
    if response.status != 200:
        raise _fail("http_status", f"下载返回 HTTP {response.status}")
    return response.body, response.headers.get("content-type", "application/octet-stream")
