"""分流代理组与规则提供者生成。"""

from __future__ import annotations

from typing import Any

from app.parsers.nodes import is_subscription_info_node_name
from app.parsers.util import Json, trimmed
from app.services.clash.builder.advanced import resolve_proxy_group_members
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    MODULE_BY_ID,
    PROXY_GROUP_MODULES,
    build_module_name_map,
    is_disabled_custom_group_target,
    resolve_module_name,
)
from app.services.clash.builder.rules import (
    EXPERIMENTAL_CN_RULE,
    build_rule_set_url,
    module_rule_key,
    validate_rule_ids_and_targets,
)

# Clash 客户端中的分组排列顺序
PROXY_GROUP_ORDER = [
    "select", "auto", "ad", "ai", "gemini", "anthropic", "chatgpt", "grok", "youtube", "google", "microsoft",
    "apple", "telegram", "twitter", "meta", "discord", "social-other", "netflix", "disney", "spotify",
    "streaming-west", "streaming-asia", "steam", "gaming-pc", "gaming-console", "github", "cloud", "dev-tools",
    "storage", "payment", "crypto", "google-scholar", "education", "news", "shopping", "adult", "private", "cn",
    "global", "final",
]  # fmt: skip


def unique_proxy_names(values: list[Any]) -> list[str]:
    out: list[str] = []
    for value in values:
        if isinstance(value, str) and value and value not in out:
            out.append(value)
    return out


def build_typed_proxy_group(
    name: str,
    group_type: str,
    proxies: list[str],
    test_url: str,
    test_interval: int,
    strategy: str | None = None,
    extra: Json | None = None,
    lazy: bool = False,
) -> Json:
    group: Json = {"name": name, "type": "select", "proxies": proxies, **(extra or {})}
    if group_type == "url-test":
        group.update(type="url-test", url=test_url, interval=test_interval, lazy=lazy)
    elif group_type == "fallback":
        group.update(type="fallback", url=test_url, interval=test_interval)
    elif group_type == "load-balance":
        group.update(
            type="load-balance",
            url=test_url,
            interval=test_interval,
            strategy=strategy or DEFAULT_LOAD_BALANCE_STRATEGY,
        )
    return group


def generate_proxy_groups(options: Json) -> list[Json]:
    nodes: list[Json] = options.get("nodes") or []
    provider_names: list[str] = options.get("proxyProviderNames") or []
    enabled = set(options.get("enabledModules") or [])
    test_url: str = options["testUrl"]
    test_interval: int = options["testInterval"]
    custom_groups: list[Json] = options.get("customProxyGroups") or []
    advanced_map: Json = options.get("proxyGroupAdvanced") or {}
    overrides = options.get("proxyGroupNameOverrides")

    active_custom = [group for group in custom_groups if group and group.get("enabled") is not False]
    provider_use: Json = {"use": provider_names} if provider_names else {}
    node_names: list[str] = [node["name"] for node in nodes]
    # 业务组/测速组过滤“信息节点”，仅在节点选择中保留
    filtered_names = [name for name in node_names if not is_subscription_info_node_name(name)]
    leading_custom = [group for group in active_custom if group.get("memberSource") == "filtered-nodes"]
    inline_custom = [group for group in active_custom if group.get("memberSource") != "filtered-nodes"]

    def enabled_target(module_id: str) -> str | None:
        return resolve_module_name(module_id, overrides) if module_id in enabled else None

    module_names = build_module_name_map(overrides)
    custom_member_names = [trimmed(g.get("name")) for g in active_custom if g.get("includeInGroupMembers") is True]
    custom_member_names = [name for name in custom_member_names if name]

    def fallback_targets(*targets: Any) -> list[str]:
        return unique_proxy_names([*targets, "DIRECT", "REJECT"])

    select_target = enabled_target("select")
    auto_target = enabled_target("auto")
    if select_target:
        module_base = fallback_targets(
            select_target, auto_target, "DIRECT", "REJECT", *custom_member_names, *filtered_names
        )
    else:
        module_base = fallback_targets(auto_target, *custom_member_names, *filtered_names, "DIRECT", "REJECT")
    custom_base = fallback_targets("DIRECT", "REJECT", *filtered_names)
    available_members = fallback_targets(
        "DIRECT",
        "REJECT",
        auto_target,
        select_target,
        *filtered_names,
        *[module_names[m["id"]] for m in PROXY_GROUP_MODULES if m["id"] in enabled],
        *custom_member_names,
    )

    def members(default: list[str], advanced: Any, kind: str, gid: str, name: str) -> list[str]:
        return resolve_proxy_group_members(
            default_names=default,
            nodes=nodes,
            available_names=available_members,
            module_names=module_names,
            custom_groups=active_custom,
            advanced=advanced,
            self_ref={"kind": kind, "id": gid, "name": name},
        )["proxyNames"]

    def typed(
        name: str,
        group_type: str,
        proxies: list[str],
        strategy: str | None = None,
        extra: Json | None = None,
        group_test_url: str | None = None,
    ) -> Json:
        url = (group_test_url or test_url) if group_type == "url-test" else test_url
        return build_typed_proxy_group(
            name, group_type, proxies, url, test_interval, strategy, provider_use if extra is None else extra
        )

    groups: list[Json] = []

    def generate_module_group(module: Json) -> None:
        mid = module["id"]
        name = module_names[mid]
        advanced = advanced_map.get(mid) or {}
        group_type = advanced.get("groupType") or module["groupType"]

        def resolve(default: list[str]) -> list[str]:
            return members(default, advanced_map.get(mid), "module", mid, name)

        if group_type in ("url-test", "fallback", "load-balance"):
            strategy = (
                (advanced.get("strategy") or DEFAULT_LOAD_BALANCE_STRATEGY) if group_type == "load-balance" else None
            )
            groups.append(
                typed(
                    name,
                    group_type,
                    resolve(filtered_names),
                    strategy,
                    None,
                    advanced.get("testUrl") if group_type == "url-test" else None,
                )
            )
            return
        if group_type == "select" and mid == "select":
            # 节点选择不包含自己；默认先走自动选择
            default = fallback_targets(auto_target, "DIRECT", "REJECT", *node_names)
        elif group_type == "reject-first":
            default = [t for t in fallback_targets("REJECT", "DIRECT", select_target) if t != name]
        elif group_type == "direct-first":
            default = [
                t
                for t in fallback_targets(
                    "DIRECT", "REJECT", *custom_member_names, select_target, auto_target, *filtered_names
                )
                if t != name
            ]
        else:
            default = [t for t in module_base if t != name]
        groups.append({"name": name, "type": "select", "proxies": resolve(default), **provider_use})

    def custom_group(group: Json) -> Json:
        name = group["name"]
        group_type = group.get("groupType")
        advanced = group.get("advanced") or {}
        strategy = group.get("strategy") or DEFAULT_LOAD_BALANCE_STRATEGY

        def resolve(default: list[str]) -> list[str]:
            return members(default, group.get("advanced"), "custom", group["id"], name)

        if group.get("memberSource") == "filtered-nodes":
            if group_type in ("url-test", "fallback"):
                return typed(name, group_type, resolve(filtered_names), None, {}, advanced.get("testUrl"))
            if group_type == "load-balance":
                return typed(name, group_type, resolve(filtered_names), strategy, {})
            head = ["REJECT", "DIRECT"] if group_type == "reject-first" else ["DIRECT", "REJECT"]
            return {"name": name, "type": "select", "proxies": resolve([*head, *filtered_names])}
        if group_type == "url-test":
            return typed(name, group_type, resolve(filtered_names), None, None, advanced.get("testUrl"))
        if group_type == "fallback":
            return typed(name, group_type, resolve(filtered_names))
        if group_type == "load-balance":
            return typed(name, group_type, resolve(filtered_names), strategy)
        if group_type == "direct-first":
            default = [t for t in fallback_targets("DIRECT", "REJECT", *filtered_names) if t != name]
        elif group_type == "reject-first":
            default = [t for t in fallback_targets("REJECT", "DIRECT", *filtered_names) if t != name]
        else:
            default = [t for t in custom_base if t != name]
        return {"name": name, "type": "select", "proxies": resolve(default), **provider_use}

    groups.extend(custom_group(group) for group in leading_custom)
    inserted = False
    processed: set[str] = set()
    for module_id in PROXY_GROUP_ORDER:
        # 自定义分流组插入在 AI 服务之前
        if not inserted and module_id == "ai" and inline_custom:
            inserted = True
            groups.extend(custom_group(group) for group in inline_custom)
        if module_id not in enabled or module_id not in MODULE_BY_ID:
            continue
        processed.add(module_id)
        generate_module_group(MODULE_BY_ID[module_id])
    for module in PROXY_GROUP_MODULES:
        if module["id"] in enabled and module["id"] not in processed:
            generate_module_group(module)
    if not inserted:
        groups.extend(custom_group(group) for group in inline_custom)
    return groups


def _http_provider(behavior: str, url: str, path: str, fmt: str = "mrs") -> Json:
    return {"type": "http", "behavior": behavior, "url": url, "path": path, "interval": 86400, "format": fmt}


def generate_rule_providers(options: Json) -> Json:
    validate_rule_ids_and_targets([], options.get("customRuleSets") or [])
    enabled = set(options.get("enabledModules") or [])
    base_url: str = options["ruleProviderBaseUrl"]
    edits: Json = options.get("builtinRuleEdits") or {}
    custom_groups = options.get("customProxyGroups") or []
    module_names = build_module_name_map(options.get("proxyGroupNameOverrides"))
    providers: Json = {}
    for module in PROXY_GROUP_MODULES:
        if module["id"] not in enabled:
            continue
        for rule in module["rules"]:
            if (edits.get(module_rule_key(module["id"], rule["id"])) or {}).get("enabled") is False:
                continue
            providers[rule["id"]] = _http_provider(
                rule["behavior"], f"{base_url}/{rule['path']}", f"./ruleset/{rule['id']}.mrs"
            )
    cn = EXPERIMENTAL_CN_RULE
    if options.get("experimentalCnUseCnRuleSet") and "cn" in enabled and cn["id"] not in providers:
        providers[cn["id"]] = _http_provider(cn["behavior"], f"{base_url}/{cn['path']}", f"./ruleset/{cn['id']}.mrs")
    for rule_set in options.get("customRuleSets") or []:
        if is_disabled_custom_group_target(rule_set.get("target"), module_names, custom_groups):
            continue
        rid, path = rule_set.get("id"), rule_set.get("path")
        if not rid or not path or rid in providers:
            continue
        fmt = rule_set.get("format") or "mrs"
        ext = "txt" if fmt == "text" else fmt
        providers[rid] = _http_provider(
            rule_set["behavior"], build_rule_set_url(path, base_url), f"./ruleset/{rid}.{ext}", fmt
        )
    return providers
