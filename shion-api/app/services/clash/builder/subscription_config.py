"""订阅结构化配置：节点名过滤、URL 源 proxy-providers、生成参数构建。"""

from __future__ import annotations

import hashlib
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import ValidationError

from app.common.errors import Invalid
from app.common.regex import compile_user_regex, is_safe_regex, regex_test
from app.parsers.util import Json, is_int, is_record, trimmed
from app.schemas.clash import SubscriptionCdnSettings
from app.services.clash.builder.advanced import normalize_advanced_config, normalize_group_test_url
from app.services.clash.builder.defaults import DEFAULTS, default_builtin_rule_edits, normalize_template_type
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    LOAD_BALANCE_STRATEGIES,
    PROXY_GROUP_GROUP_TYPES,
    get_node_origin_name,
    normalize_target_ref,
)
from app.services.clash.builder.rules import (
    CUSTOM_RULE_DEFINITIONS,
    normalize_custom_proxy_groups,
    normalize_persisted_rule_order,
    normalize_rule_model,
    supports_no_resolve,
)
from app.services.clash.builder.template_config import (
    TemplateConfigError,
    ensure_custom_rule_id,
    normalize_custom_rule_value,
)

NODE_NAME_FILTER_MAX_REGEXES = 20
NODE_NAME_FILTER_MAX_REGEX_LENGTH = 200
IMPORTED_NODE_CONTROL_FIELDS = ("dialer-proxy", "dialer_proxy")


class NodeNameFilterError(ValueError):
    def __init__(self, errors: list[Json]):
        first = errors[0] if errors else None
        detail = (
            f"{'第 ' + str(first['line']) + ' 行：' if first.get('line') else ''}{first['message']}"
            if first
            else "配置格式无效"
        )
        super().__init__(f"节点名称过滤配置无效：{detail}")
        self.errors = errors


# ---- URL ----


def normalize_subscription_url(raw: Any) -> str:
    """修复把 query 错挂在 path 上的链接，如 https://a.com/sub&token=x。"""
    text = raw.strip() if isinstance(raw, str) else ""
    if not text:
        return ""
    try:
        parts = urlsplit(text)
    except ValueError:
        return text
    if not parts.scheme or not parts.netloc:
        return text
    path, query = parts.path, parts.query
    if not query and "&" in path:
        index = path.index("&")
        if 0 < index < len(path) - 1:
            path, dirty = path[:index], path[index + 1 :]
            query = urlencode(parse_qsl(dirty, keep_blank_values=True))
    return urlunsplit((parts.scheme, parts.netloc, path or "/", query, parts.fragment))


def try_normalize_subscription_url(raw: Any) -> str | None:
    text = normalize_subscription_url(raw)
    if not text:
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    return text if parts.scheme and parts.netloc else None


def is_http_url(value: str) -> bool:
    try:
        parts = urlsplit(value)
    except ValueError:
        return False
    return parts.scheme in ("http", "https") and bool(parts.hostname)


# ---- 节点名过滤 ----


def _inspect_patterns(raw_list: list[Any], field: str) -> tuple[list[str], list[Any], list[Json]]:
    patterns: list[str] = []
    compiled: list[Any] = []
    errors: list[Json] = []
    seen: set[str] = set()
    reported = False
    for index, raw in enumerate(raw_list):
        line = index + 1
        if not isinstance(raw, str):
            errors.append({"code": "invalid_line", "line": line, "message": "规则必须是文本", "field": field})
            continue
        pattern = raw.strip()
        if not pattern or pattern in seen:
            continue
        seen.add(pattern)
        if len(seen) > NODE_NAME_FILTER_MAX_REGEXES:
            if not reported:
                errors.append(
                    {
                        "code": "too_many_regexes",
                        "line": line,
                        "message": f"最多允许 {NODE_NAME_FILTER_MAX_REGEXES} 条规则",
                        "field": field,
                    }
                )
                reported = True
            continue
        if len(pattern) > NODE_NAME_FILTER_MAX_REGEX_LENGTH:
            errors.append(
                {
                    "code": "regex_too_long",
                    "line": line,
                    "message": f"每条规则最多 {NODE_NAME_FILTER_MAX_REGEX_LENGTH} 个字符",
                    "field": field,
                }
            )
            continue
        regex = compile_user_regex(pattern)
        if regex is None:
            errors.append({"code": "invalid_regex", "line": line, "message": "正则语法无效", "field": field})
            continue
        if not is_safe_regex(pattern):
            errors.append({"code": "unsafe_regex", "line": line, "message": "正则可能导致运行时间过长", "field": field})
            continue
        patterns.append(pattern)
        compiled.append(regex)
    return patterns, compiled, errors


def _inspect_node_name_filter(value: Any) -> tuple[Json, list[Any], list[Any]]:
    if value is None:
        return {"enabled": False, "excludeRegexes": []}, [], []
    if not is_record(value):
        raise NodeNameFilterError([{"code": "invalid_config", "message": "配置必须是对象"}])
    includes: list[str] = []
    include_compiled: list[Any] = []
    if value.get("includeRegexes") is not None:
        if not isinstance(value["includeRegexes"], list):
            raise NodeNameFilterError(
                [{"code": "invalid_config", "message": "excludeRegexes 必须是字符串数组", "field": "includeRegexes"}]
            )
        includes, include_compiled, errors = _inspect_patterns(value["includeRegexes"], "includeRegexes")
        if errors:
            raise NodeNameFilterError(errors)
    errors = [
        {"code": "invalid_config", "message": f"{field} 必须是布尔值"}
        for field in ("includeEnabled", "excludeEnabled")
        if value.get(field) is not None and not isinstance(value[field], bool)
    ]
    if not isinstance(value.get("enabled"), bool):
        errors.append({"code": "invalid_config", "message": "enabled 必须是布尔值"})
    if not isinstance(value.get("excludeRegexes"), list):
        errors.append({"code": "invalid_config", "message": "excludeRegexes 必须是字符串数组"})
    if errors:
        raise NodeNameFilterError(errors)
    excludes, exclude_compiled, errors = _inspect_patterns(value["excludeRegexes"], "excludeRegexes")
    if errors:
        raise NodeNameFilterError(errors)
    config: Json = {"enabled": value["enabled"] is True and bool(excludes or includes)}
    if value.get("includeEnabled") is not None:
        config["includeEnabled"] = value["includeEnabled"] is True
    if value.get("excludeEnabled") is not None:
        config["excludeEnabled"] = value["excludeEnabled"] is True
    if includes:
        config["includeRegexes"] = includes
    config["excludeRegexes"] = excludes
    return (
        config,
        [] if value.get("excludeEnabled") is False else exclude_compiled,
        include_compiled if value.get("includeEnabled") is not False else [],
    )


def parse_node_name_filter(value: Any) -> Json:
    return _inspect_node_name_filter(value)[0]


def resolve_node_name_filter(nodes: list[Json], value: Any) -> Json:
    config, excludes, includes = _inspect_node_name_filter(value)
    if not config["enabled"]:
        return {
            "effectiveNodes": nodes,
            "excludedNodes": [],
            "rawCount": len(nodes),
            "excludedCount": 0,
            "effectiveCount": len(nodes),
        }
    effective: list[Json] = []
    excluded: list[Json] = []
    for node in nodes:
        name = get_node_origin_name(node)
        if (includes and not any(regex_test(r, name) for r in includes)) or any(regex_test(r, name) for r in excludes):
            excluded.append(node)
        else:
            effective.append(node)
    return {
        "effectiveNodes": effective,
        "excludedNodes": excluded,
        "rawCount": len(nodes),
        "excludedCount": len(excluded),
        "effectiveCount": len(effective),
    }


# ---- proxy-providers ----


def build_proxy_providers(config: Json, test_url: str, test_interval: int) -> Json | None:
    """URL 源的 proxy-providers；名称与缓存文件名（providerFileName）一致，便于对照客户端本地文件。"""
    out: Json = {}
    fallback_index = 0
    seen_sources: set[str] = set()
    file_names = set()
    for item in config.get("sources") or []:
        if not is_record(item) or item.get("type") != "url" or item.get("useProxyProviders") is not True:
            continue
        content = item.get("content")
        url = (try_normalize_subscription_url(content) or content.strip()) if isinstance(content, str) else ""
        if not url or not is_http_url(url):
            continue
        rid = trimmed(item.get("id"))
        if not rid:
            fallback_index += 1
            rid = str(fallback_index)
        if rid in seen_sources:
            continue
        seen_sources.add(rid)
        file_name = trimmed(item.get("providerFileName")) or hashlib.sha256(rid.encode()).hexdigest()[:32]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", file_name):
            raise Invalid("provider 文件名仅允许 1–64 位字母、数字、下划线或连字符，不含扩展名")
        if file_name.lower() in file_names:
            raise Invalid("provider 文件名不能重复")
        file_names.add(file_name.lower())
        out[file_name] = {
            "type": "http",
            "url": url,
            "interval": 3600,
            "path": f"./proxy_providers/{file_name}.yaml",
            **({} if item.get("providerUseProxy") is True else {"proxy": "DIRECT"}),
            "health-check": {"enable": True, "url": test_url, "interval": test_interval},
        }
    return out or None


# ---- 生成参数 ----


def _string_list(value: Any) -> list[str]:
    return [item.strip() for item in value if isinstance(item, str) and item.strip()] if isinstance(value, list) else []


def _port(value: Any) -> int | None:
    return value if is_int(value) and 1 <= value <= 65535 else None


def _custom_rules(value: Any) -> list[Json] | None:
    if not isinstance(value, list):
        return None
    out: list[Json] = []
    for index, item in enumerate(value):
        if not is_record(item):
            continue
        rule_type = item.get("type")
        if not isinstance(rule_type, str) or rule_type not in CUSTOM_RULE_DEFINITIONS:
            continue
        try:
            rule_value = normalize_custom_rule_value(rule_type, trimmed(item.get("value")))
        except TemplateConfigError:
            continue
        target = normalize_target_ref(item.get("target")) or trimmed(item.get("target"))
        if not target:
            continue
        rule: Json = {"id": trimmed(item.get("id")) or None, "type": rule_type, "value": rule_value, "target": target}
        if isinstance(item.get("noResolve"), bool):
            rule["noResolve"] = item["noResolve"] and supports_no_resolve(rule_type)
        out.append(ensure_custom_rule_id(rule, index))
    return out or None


def _string_map(value: Any) -> dict[str, str] | None:
    if not is_record(value):
        return None
    out = {str(k).strip(): v.strip() for k, v in value.items() if str(k).strip() and isinstance(v, str) and v.strip()}
    return out or None


def _listener_ports(value: Any) -> dict[str, int] | None:
    if not is_record(value):
        return None
    out = {str(k).strip(): v for k, v in value.items() if str(k).strip() and _port(v) is not None}
    return out or None


def normalize_group_listeners(value: Any) -> list[Json]:
    if not isinstance(value, list):
        return []
    out: list[Json] = []
    used_ids: set[str] = set()
    used_targets: set[str] = set()
    for index, item in enumerate(value):
        if not is_record(item) or not is_record(item.get("target")):
            continue
        kind = item["target"].get("kind")
        target_id = trimmed(item["target"].get("id"))
        port = _port(item.get("port"))
        if kind not in ("module", "custom", "dialer") or not target_id or port is None:
            continue
        key = f"{kind}:{target_id}"
        if key in used_targets:
            continue
        used_targets.add(key)
        lid = trimmed(item.get("id")) or f"group_listener_{index + 1}"
        while lid in used_ids:
            lid = f"{lid}_{index + 1}"
        used_ids.add(lid)
        binding: Json = {"id": lid, "target": {"kind": kind, "id": target_id}, "port": port}
        if item.get("enabled") is False:
            binding["enabled"] = False
        if item.get("allowLan") is True:
            binding["allowLan"] = True
        out.append(binding)
    return out


def normalize_dialer_groups(value: Any) -> list[Json]:
    if not isinstance(value, list):
        return []
    out: list[Json] = []
    for item in value:
        if not is_record(item):
            continue
        gid, name, group_type = trimmed(item.get("id")), trimmed(item.get("name")), item.get("type")
        if not gid or not name or group_type not in PROXY_GROUP_GROUP_TYPES:
            continue
        group: Json = {"id": gid, "name": name, "type": group_type}
        if group_type == "load-balance":
            group["strategy"] = (
                item.get("strategy")
                if item.get("strategy") in LOAD_BALANCE_STRATEGIES
                else DEFAULT_LOAD_BALANCE_STRATEGY
            )
        group["relayNodes"] = _string_list(item.get("relayNodes"))
        group["targetNodes"] = _string_list(item.get("targetNodes"))
        if test_url := normalize_group_test_url(item.get("testUrl")):
            group["testUrl"] = test_url
        if isinstance(item.get("enabled"), bool):
            group["enabled"] = item["enabled"]
        out.append(group)
    return out


def effective_test_options(config: Json) -> tuple[str, int]:
    test_url = (
        config["testUrl"].strip()
        if isinstance(config.get("testUrl"), str) and config["testUrl"].strip().startswith("http")
        else DEFAULTS["testUrl"]
    )
    interval = config.get("testInterval")
    return test_url, interval if is_int(interval) and interval >= 0 else DEFAULTS["testInterval"]


def parse_cdn_config(value: Any) -> SubscriptionCdnSettings:
    try:
        return SubscriptionCdnSettings.model_validate(value)
    except ValidationError as error:
        first = error.errors()[0]
        message = str(first.get("msg") or "CDN 加速配置无效").removeprefix("Value error, ")
        raise ValueError(message) from error


def read_cdn_config(config: Json) -> SubscriptionCdnSettings:
    raw = config.get("cdn")
    if not isinstance(raw, dict):
        return SubscriptionCdnSettings()
    try:
        return SubscriptionCdnSettings.model_validate(raw)
    except ValidationError:
        return SubscriptionCdnSettings()


def strip_imported_node_controls(nodes: list[Json]) -> list[Json]:
    return [{k: v for k, v in node.items() if k not in IMPORTED_NODE_CONTROL_FIELDS} for node in nodes]


def build_generate_options(config: Json, nodes: list[Json], proxy_providers: Json | None = None) -> Json:
    test_url, test_interval = effective_test_options(config)
    providers = (
        proxy_providers if proxy_providers is not None else build_proxy_providers(config, test_url, test_interval)
    )
    template = normalize_template_type(config.get("template"))
    enabled_groups = _string_list(config.get("enabledGroups")) or None
    enabled_rules = _string_list(config.get("enabledRules")) or None
    custom_rules = _custom_rules(config.get("customRules"))
    model = normalize_rule_model(config)
    builtin_rule_edits = (
        model["builtinRuleEdits"]
        if config.get("builtinRuleEdits") is not None
        else default_builtin_rule_edits(template, enabled_groups)
    )
    custom_groups = model["customProxyGroups"] or normalize_custom_proxy_groups(config.get("customProxyGroups"))
    overrides = _string_map(config.get("proxyGroupNameOverrides"))
    cn_ip = config.get("cnIpNoResolve") if isinstance(config.get("cnIpNoResolve"), bool) else None
    experimental = (
        config.get("experimentalCnUseCnRuleSet") if isinstance(config.get("experimentalCnUseCnRuleSet"), bool) else None
    )
    rule_order = normalize_persisted_rule_order(
        {
            "enabledModules": enabled_groups or [],
            "customProxyGroups": custom_groups,
            "customRules": custom_rules or [],
            "customRuleSets": model["customRuleSets"],
            "builtinRuleEdits": builtin_rule_edits,
            "proxyGroupNameOverrides": overrides,
            "experimentalCnUseCnRuleSet": experimental,
            "cnIpNoResolve": cn_ip,
            "ruleOrder": _string_list(config.get("ruleOrder")),
        }
    )
    base_url = config.get("ruleProviderBaseUrl")
    user: Json = {
        "enabledGroups": enabled_groups,
        "enabledRules": enabled_rules,
        "customRules": custom_rules,
        "ruleOrder": rule_order or None,
        "dnsYaml": config.get("dnsYaml") if isinstance(config.get("dnsYaml"), str) else None,
        "ruleProviderBaseUrl": base_url.strip()
        if isinstance(base_url, str) and base_url.strip().startswith("http")
        else None,
        "listenerPorts": _listener_ports(config.get("listenerPorts")),
        "autoSelectStrategy": config.get("autoSelectStrategy")
        if config.get("autoSelectStrategy") in ("url-test", "fallback", "load-balance")
        else None,
        "testUrl": test_url,
        "testInterval": test_interval,
        "sharedHealthChecks": config.get("sharedHealthChecks") is True,
        "cnIpNoResolve": cn_ip,
        "experimentalCnUseCnRuleSet": experimental,
        "mixedPort": _port(config.get("mixedPort")),
        "allowLan": config.get("allowLan") if isinstance(config.get("allowLan"), bool) else None,
    }
    advanced_raw = config.get("proxyGroupAdvanced")
    advanced = {}
    if is_record(advanced_raw):
        for key, raw in advanced_raw.items():
            normalized = normalize_advanced_config(raw)
            if str(key).strip() and normalized:
                advanced[str(key).strip()] = normalized
    filtered = resolve_node_name_filter(nodes, config.get("nodeNameFilter"))
    return {
        "nodes": strip_imported_node_controls(filtered["effectiveNodes"]),
        "excludedNodeNames": [node["name"] for node in filtered["excludedNodes"]],
        "proxyProviders": providers,
        "template": template,
        "userConfig": {k: v for k, v in user.items() if v is not None},
        "dialerProxyGroups": normalize_dialer_groups(config.get("dialerProxyGroups")),
        "customProxyGroups": custom_groups,
        "customRuleSets": model["customRuleSets"],
        "proxyGroupAdvanced": advanced,
        "builtinRuleEdits": builtin_rule_edits,
        "proxyGroupNameOverrides": overrides,
        "proxyGroupOrder": _string_list(config.get("proxyGroupOrder")),
        "groupListeners": normalize_group_listeners(config.get("groupListeners")),
        "cdn": read_cdn_config(config).model_dump(),
    }
