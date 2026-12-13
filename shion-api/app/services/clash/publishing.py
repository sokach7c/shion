"""公开订阅读取与可由个人订阅复用的无状态渲染接口。"""

from __future__ import annotations

import asyncio
import json
import re
from typing import TYPE_CHECKING
from urllib.parse import quote

from app.common.errors import Invalid
from app.parsers.util import Json
from app.schemas.links import PublicTargetParam
from app.services.clash.builder.defaults import DEFAULTS
from app.services.clash.builder.generator import GenerateError, generate_clash_config, generate_clash_yaml
from app.services.clash.builder.singbox import to_singbox
from app.services.clash.builder.subscription_config import (
    build_generate_options,
    build_proxy_providers,
    effective_test_options,
)
from app.services.clash.sources.userinfo import (
    format_user_info_header,
    resolve_client_update_interval_seconds,
)

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

from app.services.clash.builder.validation import CACHE_TTL_SECONDS, ClashError
from app.services.clash.storage import decode_subscription_secrets


async def generate_public_yaml(
    runtime_state: ClashState, subscription_id: str, token: str, *, head: bool = False, attachment: bool = False
) -> tuple[str, dict[str, str]] | None:
    row = await runtime_state.repository.get_subscription(subscription_id)
    if row is None:
        return None
    return await _generate_public_yaml(
        runtime_state, row, decode_subscription_secrets(row), token, head=head, attachment=attachment
    )


async def _generate_public_yaml(
    runtime_state: ClashState, row: Json, data: Json, token: str, *, head: bool, attachment: bool
) -> tuple[str, dict[str, str]] | None:
    test_url, test_interval = effective_test_options(data["config"])
    providers = build_proxy_providers(data["config"], test_url, test_interval)
    if not data["nodes"] and not providers:
        return None
    yaml_text = await asyncio.to_thread(render_yaml, data["config"], data["nodes"])
    # 生成期间 Token 被重置或订阅被删除时，不再交付旧配置。
    if not await runtime_state.repository.touch_accessed(row["id"], token):
        return None
    headers = response_headers(
        row["name"], data["subscriptionInfo"], row["auto_update_interval"], attachment=attachment
    )
    headers["content-length"] = str(len(yaml_text.encode()))
    return "" if head else yaml_text, headers


async def generate_public_delivery(
    runtime_state: ClashState,
    subscription_id: str,
    token: str,
    *,
    target: PublicTargetParam | None = None,
    head: bool = False,
    attachment: bool = False,
) -> tuple[str, str, dict[str, str]] | None:
    """Public delivery for Clash subscriptions (Clash YAML only)."""
    if target not in (None, "auto", "clash"):
        raise Invalid("该订阅仅支持 Clash 格式", code="subscription_format_unsupported")

    result = await generate_public_yaml(runtime_state, subscription_id, token, head=head, attachment=attachment)
    if result is None:
        return None
    content, headers = result
    return content, "application/yaml", headers


def _ascii_filename(name: str) -> str:
    text = re.sub(r"[^\x20-\x7E]+", "", name)
    text = re.sub(r'[<>:"/\\|?*]+', "", text).strip()
    return re.sub(r"\s+", "_", text)[:60] or "config"


def response_headers(
    name: str,
    info: Json,
    auto_update_interval: int | None,
    *,
    attachment: bool = False,
    extension: str = ".yaml",
) -> dict[str, str]:
    base = (
        re.sub(
            r"\.(?:ya?ml|json|conf|txt)$", "", re.sub(r'[\r\n"]', "", (name or "config").strip()), flags=re.IGNORECASE
        )[:80]
        or "config"
    )
    if attachment:
        base += extension
    ascii_name = _ascii_filename(base)
    encoded = quote(base, safe="")
    # 订阅客户端可能把 filename 当作订阅显示名，不追加 .yaml
    disposition = (
        f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded}"
        if ascii_name == base
        else f"attachment; filename*=UTF-8''{encoded}"
    )
    interval = resolve_client_update_interval_seconds(CACHE_TTL_SECONDS, auto_update_interval, True)
    headers = {
        "content-disposition": disposition,
        "cache-control": "no-store",
        "profile-update-interval": str(max(1, -(-interval // 3600))),
    }
    userinfo = format_user_info_header(info)
    if userinfo:
        headers["subscription-userinfo"] = userinfo
    if info.get("profileWebPageUrl"):
        headers["profile-web-page-url"] = info["profileWebPageUrl"]
    if info.get("planName"):
        # HTTP 头只能承载 latin-1，非 ASCII 套餐名按 URL 编码
        headers["plan-name"] = info["planName"] if info["planName"].isascii() else quote(info["planName"], safe="")
    return headers


def render_singbox(config: Json, nodes: list[Json]) -> tuple[str, list[str]]:
    """sing-box 完整配置（JSON 文本）与未导出内容说明；分组与规则取自同一份 Mihomo 生成结果。"""
    port = config.get("mixedPort")
    allow_lan = config.get("allowLan")
    skipped: list[str] = []
    try:
        clash = generate_clash_config(build_generate_options(config, nodes), singbox_warnings=skipped)
        result, warnings = to_singbox(
            clash,
            mixed_port=port if isinstance(port, int) else DEFAULTS["mixedPort"],
            allow_lan=allow_lan is True,
        )
    except (GenerateError, ValueError) as error:
        raise ClashError(str(error), 422) from error
    return json.dumps(result, ensure_ascii=False, indent=2), [*skipped, *warnings]


def render_yaml(config: Json, nodes: list[Json]) -> str:
    """纯渲染入口：由调用方校验授权，保留全部模板、分组、规则和监听器语义。"""
    try:
        return generate_clash_yaml(build_generate_options(config, nodes))
    except (GenerateError, ValueError) as error:
        raise ClashError(str(error), 422) from error


async def render_subscription(
    config: Json,
    nodes: list[Json],
    *,
    name: str = "Shion",
    subscription_info: Json | None = None,
    auto_update_interval: int | None = None,
    attachment: bool = False,
) -> tuple[str, dict[str, str]]:
    """Batch 3 稳定导出入口；不依赖套餐、门户或持久化，返回 YAML 与客户端响应头。"""
    text = await asyncio.to_thread(render_yaml, config, nodes)
    return text, response_headers(name, subscription_info or {}, auto_update_interval, attachment=attachment)
