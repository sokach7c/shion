"""Mandatory server-side Turnstile verification when enabled; never log challenge material."""

import asyncio
from ipaddress import ip_address

import httpx
from pydantic import ValidationError
from sqlalchemy import delete

from app.common.errors import Conflict, Invalid, RateLimited, Unauthorized, Unavailable
from app.core.database import Database
from app.models import AuthSession
from app.models.base import new_id
from app.schemas.persistent_settings import TurnstileSetting
from app.schemas.system_settings import TurnstileConfig, TurnstileUpdate
from app.services.system import settings as setting_store

SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


KEY = "security.turnstile"


async def initialize(db: Database):
    async with db.session(write=True) as session:
        if not (await setting_store.read_in_session(session, KEY, TurnstileSetting)).revision:
            config = TurnstileConfig()
            await setting_store.write_in_session(
                session, KEY, TurnstileSetting(**config.model_dump(), revision=new_id())
            )


async def settings_value(db) -> TurnstileSetting:
    value = await setting_store.read_in_session(db, KEY, TurnstileSetting)
    if not value.revision:
        raise Unavailable("登录安全设置尚未就绪")
    return value


async def read(db: Database):
    async with db.session() as session:
        value = (await settings_value(session)).model_dump()
        return TurnstileConfig(
            enabled=value["enabled"], site_key=value["site_key"], secret_key=value["secret_key"]
        ), value["revision"]


def public_settings(config: TurnstileConfig, revision: str):
    return {
        "enabled": config.enabled,
        "site_key": config.site_key,
        "secret_configured": bool(config.secret_key),
        "revision": revision,
    }


async def update(db: Database, payload: TurnstileUpdate):
    async with db.session(write=True, lock_key=("default", "portal")) as session:
        previous = (await settings_value(session)).model_dump()
        if previous["revision"] != payload.revision:
            raise Conflict("Turnstile 设置已变化，请刷新后重试")
        secret = previous["secret_key"] if payload.secret_key is None else payload.secret_key.strip()
        try:
            config = TurnstileConfig(enabled=payload.enabled, site_key=payload.site_key, secret_key=secret)
        except ValidationError:
            raise Invalid("启用 Turnstile 需要填写 Site Key 和 Secret Key") from None
        toggled = config.enabled != previous["enabled"]
        revision = previous["revision"]
        if any(previous[k] != v for k, v in config.model_dump().items()):
            revision = new_id()
            await setting_store.write_in_session(
                session, KEY, TurnstileSetting(**config.model_dump(), revision=revision)
            )
        if toggled:
            await session.execute(delete(AuthSession))
        return {**public_settings(config, revision), "sessions_revoked": toggled}


def normalized_host(value: str) -> str:
    try:
        return value.rstrip(".").encode("idna").decode().lower()
    except UnicodeError:
        return ""


async def verify_turnstile(
    config: TurnstileConfig, slots: asyncio.Semaphore, token: str, hostname: str, source: str
) -> None:
    if not config.enabled:
        return
    if not token or len(token) > 2048:
        raise Unauthorized("请先完成人机校验")
    if slots.locked():
        raise RateLimited("人机校验请求过于频繁，请稍后重试", headers={"Retry-After": "2"})
    body = {"secret": config.secret_key, "response": token}
    try:
        body["remoteip"] = str(ip_address(source))
    except ValueError:
        pass
    async with slots:
        try:
            async with asyncio.timeout(10):
                async with httpx.AsyncClient(timeout=8, trust_env=False, follow_redirects=False) as client:
                    response = await client.post(SITEVERIFY, json=body)
                    response.raise_for_status()
                    data = response.json()
        except (httpx.HTTPError, ValueError, TimeoutError):
            raise Unavailable("人机校验服务暂不可用，请重新校验后重试") from None
    if not isinstance(data, dict):
        raise Unavailable("人机校验服务响应异常，请稍后重试")
    errors = data.get("error-codes", [])
    if isinstance(errors, list) and any(
        code in errors for code in ("missing-input-secret", "invalid-input-secret", "internal-error")
    ):
        raise Unavailable("人机校验服务配置或响应异常，请联系管理员")
    expected_host = normalized_host(hostname)
    received_host = data.get("hostname")
    if (
        data.get("success") is not True
        or not expected_host
        or not isinstance(received_host, str)
        or normalized_host(received_host) != expected_host
        or data.get("action") != "console_login"
    ):
        raise Unauthorized("人机校验未通过或已过期，请重新校验")
