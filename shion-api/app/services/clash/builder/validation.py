"""订阅领域约束、节点语义校验和配置规范化。"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import ServiceError
from app.parsers.mihomo import STRING_SCALAR_FIELDS, node_endpoint_error, string_scalar
from app.parsers.util import Json
from app.schemas.ids import canonical_id
from app.services.clash.builder.generator import generate_clash_yaml
from app.services.clash.builder.rules import validate_rule_ids_and_targets
from app.services.clash.builder.subscription_config import (
    IMPORTED_NODE_CONTROL_FIELDS,
    build_generate_options,
    parse_cdn_config,
    parse_node_name_filter,
    try_normalize_subscription_url,
)
from app.services.clash.builder.subscription_config import (
    read_cdn_config as read_cdn_config,
)
from app.services.clash.sources.refresh import (
    normalize_saved_sources,
)

MAX_NODES_PER_SUBSCRIPTION = 10000
CACHE_TTL_SECONDS = 3600
AUTO_UPDATE_MIN_SECONDS = 360


class ClashError(ServiceError, ValueError):
    """面向用户的 Clash 业务错误；保留 ValueError 语义供内部校验链捕获。"""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message, status_code=status)


def validate_node_list(value: list[Json] | None) -> list[Json]:
    if value is None:
        return []
    if len(value) > MAX_NODES_PER_SUBSCRIPTION:
        raise ClashError(f"节点数量不能超过 {MAX_NODES_PER_SUBSCRIPTION}")
    for index, item in enumerate(value, start=1):
        raw_name, raw_type = item.get("name"), item.get("type")
        name = raw_name.strip() if isinstance(raw_name, str) else ""
        node_type = raw_type.strip().lower() if isinstance(raw_type, str) else ""
        if not name:
            raise ClashError(f"节点 #{index} 缺少有效名称")
        if not node_type:
            raise ClashError(f"节点 #{index} 缺少有效类型")
        if node_type == "relay":
            proxies = item.get("proxies")
            if (
                not isinstance(proxies, list)
                or not proxies
                or any(not isinstance(p, str) or not p.strip() for p in proxies)
            ):
                raise ClashError(f"节点 #{index} 的 relay proxies 必须是非空字符串数组")
            continue
        error = node_endpoint_error(item)
        if error:
            raise ClashError(f"节点 #{index} {'的' if error.startswith('端口') else ''}{error}")
        for field in STRING_SCALAR_FIELDS:
            if item.get(field) is not None and string_scalar(item[field]) is None:
                raise ClashError(f"节点 #{index} 的 {field} 必须是字符串或可无损表示的整数")
    return [{k: v for k, v in node.items() if k not in IMPORTED_NODE_CONTROL_FIELDS} for node in value]


def normalize_url_list(value: list[str] | None) -> list[str]:
    return [url for item in value or [] if (url := try_normalize_subscription_url(item) or item.strip())]


def normalize_cdn_config(value: Any) -> Json:
    try:
        parsed = parse_cdn_config(value)
    except ValueError as error:
        raise ClashError(str(error)) from error
    return parsed.model_dump()


def normalize_subscription_config(body: Json, existing: Json | None = None) -> Json:
    """提交的 config 整体替换已保存配置；导入源按行拆分 URL，补齐稳定 id。"""
    submitted = body.get("config")
    if submitted is None and "config" not in body:
        config = dict(existing or {})
    else:
        config = dict(submitted or {})
    if "dnsYaml" in config and not isinstance(config["dnsYaml"], str):
        raise ClashError("基础和 DNS 配置必须是 YAML 文本")
    try:
        validate_rule_ids_and_targets(config.get("customRules") or [], config.get("customRuleSets") or [])
    except ValueError as error:
        raise ClashError(str(error)) from error
    if "sources" in config:
        sources = normalize_saved_sources(config["sources"], id_factory=lambda: uuid.uuid4().hex, split_url_lines=True)
        if len(sources) > 32:
            raise ClashError("单份配置最多保存 32 个导入来源")
        if sources:
            config["sources"] = sources
        else:
            config.pop("sources")
    if "nodeNameFilter" in config:
        try:
            config["nodeNameFilter"] = parse_node_name_filter(config["nodeNameFilter"])
        except ValueError as error:
            raise ClashError(str(error)) from error
    if isinstance(body.get("smartNodeMatchingEnabled"), bool):
        config["smartNodeMatchingEnabled"] = body["smartNodeMatchingEnabled"]
    elif not isinstance(config.get("smartNodeMatchingEnabled"), bool):
        config["smartNodeMatchingEnabled"] = True
    if "cdn" in body:
        config["cdn"] = normalize_cdn_config(body["cdn"])
    elif "cdn" in config:
        config["cdn"] = normalize_cdn_config(config["cdn"])
    return config


def validate_delivery(nodes: list[Json], config: Json, *, allow_draft: bool) -> None:
    try:
        options = build_generate_options(config, nodes)
        if not nodes and not options["proxyProviders"] and allow_draft:
            return
        if not options["nodes"] and not options["proxyProviders"]:
            raise ClashError("过滤后没有可用节点")
        generate_clash_yaml(options)
    except ValueError as error:
        raise ClashError(str(error), 422) from error
    except (TypeError, KeyError, OverflowError, RecursionError) as error:
        raise ClashError("订阅配置字段无效", 422) from error


def storage_id(value):
    try:
        return canonical_id(value)
    except (ValueError, AttributeError):
        raise ClashError("对象不存在", 404) from None


async def require_unique_name(session: AsyncSession, model, name, item_id=None):
    statement = select(model.id).where(func.lower(model.name) == func.lower(name))
    if item_id:
        statement = statement.where(model.id != item_id)
    if await session.scalar(statement.limit(1)) is not None:
        raise ClashError("名称已存在，请使用其他名称", 409)
