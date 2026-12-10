from __future__ import annotations

import hashlib
import hmac
import re
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote, unquote, urlencode, urlsplit
from xml.etree import ElementTree

import httpx

import app.services.system.settings as _system_settings
from app.core.database import Database
from app.schemas.storage import StorageConfiguration, StorageUpdate


class StorageError(RuntimeError):
    pass


class StorageState:
    def __init__(self, settings: Database):
        self.settings = settings


KEY = "system.storage"


def configured(config: StorageConfiguration) -> bool:
    return bool(
        config.endpoint
        and config.bucket
        and config.region
        and config.access_key_id.strip()
        and config.secret_access_key.strip()
    )


async def configuration(state: StorageState) -> StorageConfiguration:
    return await _system_settings.read_setting(state.settings, KEY, StorageConfiguration)


def public_configuration(config: StorageConfiguration) -> dict[str, Any]:
    return {
        **config.model_dump(exclude={"access_key_id", "secret_access_key"}),
        "configured": configured(config),
        "access_key_configured": bool(config.access_key_id),
        "secret_key_configured": bool(config.secret_access_key),
    }


async def public(state: StorageState) -> dict[str, Any]:
    return public_configuration(await configuration(state))


async def update(state: StorageState, payload: StorageUpdate) -> dict[str, Any]:
    async with state.settings.session(write=True) as session:
        previous = await _system_settings.read_in_session(session, KEY, StorageConfiguration)
        config = StorageConfiguration.model_validate(
            {
                **previous.model_dump(),
                **payload.model_dump(
                    exclude={"access_key_id", "secret_access_key", "clear_access_key", "clear_secret_key"}
                ),
            }
        )
        for name, clear in (
            ("access_key_id", payload.clear_access_key),
            ("secret_access_key", payload.clear_secret_key),
        ):
            value = getattr(payload, name)
            if clear:
                setattr(config, name, "")
            elif value is not None and value.get_secret_value().strip():
                setattr(config, name, value.get_secret_value().strip())
        await _system_settings.write_in_session(session, KEY, config)
    return public_configuration(config)


async def client_options(state: StorageState) -> dict[str, Any]:
    config = await configuration(state)
    if not config.endpoint or not config.bucket or not config.region:
        raise ValueError("请先在系统设置中完整配置 S3 存储")
    if not config.access_key_id or not config.secret_access_key:
        raise ValueError("S3 访问凭据未配置")
    return {"config": config, "access": config.access_key_id, "secret": config.secret_access_key}


def object_url(config: StorageConfiguration, key: str) -> httpx.URL:
    endpoint = urlsplit(config.endpoint)
    path = unquote(endpoint.path).rstrip("/") + "/"
    host = endpoint.netloc
    if config.addressing_style == "path":
        path += config.bucket + "/"
    else:
        host = config.bucket + "." + host
    # Escape dot segments so the HTTP client does not normalize S3 object keys.
    uri = "/".join(
        "%2E" * len(part) if part in {".", ".."} else quote(part, safe="-_.~") for part in (path + key).split("/")
    )
    return httpx.URL(f"{endpoint.scheme}://{host}").copy_with(raw_path=uri.encode("ascii"))


def sign(options: dict[str, Any], stamp: str, canonical: str) -> tuple[str, str]:
    scope = f"{stamp[:8]}/{options['config'].region}/s3/aws4_request"
    signing_key = ("AWS4" + options["secret"]).encode()
    for part in scope.split("/"):
        signing_key = hmac.digest(signing_key, part.encode(), "sha256")
    message = f"AWS4-HMAC-SHA256\n{stamp}\n{scope}\n{hashlib.sha256(canonical.encode()).hexdigest()}"
    return scope, hmac.new(signing_key, message.encode(), hashlib.sha256).hexdigest()


def request_headers(options: dict[str, Any], url: httpx.URL, stamp: str) -> dict[str, str]:
    payload = hashlib.sha256(b"").hexdigest()
    headers = {"host": url.netloc.decode(), "x-amz-content-sha256": payload, "x-amz-date": stamp}
    names = ";".join(headers)
    canonical = "\n".join(
        (
            "GET",
            url.raw_path.decode(),
            "",
            "".join(f"{name}:{value}\n" for name, value in headers.items()),
            names,
            payload,
        )
    )
    scope, signature = sign(options, stamp, canonical)
    headers["authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={options['access']}/{scope}, SignedHeaders={names}, Signature={signature}"
    )
    return headers


def response_error(status: int, body: bytes) -> StorageError:
    try:
        code = ElementTree.fromstring(body).findtext("{*}Code")
    except ElementTree.ParseError:
        code = None
    if code == "NoSuchBucket":
        detail = "S3 桶不存在，请检查桶名称与 Endpoint"
    elif status == 404 or code in {"NoSuchKey", "404", "NotFound"}:
        detail = "S3 中未找到 Agent latest.json：请确认存储前缀与 S3_PREFIX 一致，并使用 Agent 的 scripts/build.sh 发布签名二进制"
    elif status == 403 or code in {
        "AccessDenied",
        "InvalidAccessKeyId",
        "SignatureDoesNotMatch",
        "ExpiredToken",
        "403",
    }:
        detail = "S3 拒绝读取 Agent 发布清单，请检查凭据、区域和对象读取权限"
    else:
        detail = "S3 返回读取错误，请检查 Endpoint、区域和存储服务状态"

    suffix = f"，code={code}" if code and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", code) else ""
    return StorageError(f"{detail}（HTTP {status}{suffix}）")


async def read_object(state: StorageState, options: dict[str, Any], key: str, limit: int) -> bytes:
    url = object_url(options["config"], key)
    headers = request_headers(options, url, datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ"))
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(60, connect=10), trust_env=False, follow_redirects=False
        ) as client:
            async with client.stream("GET", url, headers=headers) as response:
                chunks: list[bytes] = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > limit:
                        raise ValueError("S3 发布清单超过大小限制")
                    chunks.append(chunk)
                body = b"".join(chunks)
                if not response.is_success:
                    raise response_error(response.status_code, body)
                return body
    except httpx.RequestError as error:
        raise StorageError("无法连接 S3 读取 Agent 发布清单，请检查 Endpoint、网络和 TLS 配置") from error


async def download_url(state: StorageState, options: dict[str, Any], key: str) -> str:
    url = object_url(options["config"], key)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    scope = f"{stamp[:8]}/{options['config'].region}/s3/aws4_request"
    query = urlencode(
        sorted(
            {
                "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
                "X-Amz-Credential": f"{options['access']}/{scope}",
                "X-Amz-Date": stamp,
                "X-Amz-Expires": "1800",
                "X-Amz-SignedHeaders": "host",
            }.items()
        ),
        quote_via=quote,
        safe="-_.~",
    )
    canonical = "\n".join(
        (
            "GET",
            url.raw_path.decode(),
            query,
            f"host:{url.netloc.decode()}\n",
            "host",
            "UNSIGNED-PAYLOAD",
        )
    )
    _, signature = sign(options, stamp, canonical)
    return str(url.copy_with(query=f"{query}&X-Amz-Signature={signature}".encode("ascii")))
