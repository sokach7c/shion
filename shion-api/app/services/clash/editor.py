"""配置编辑器辅助：模板与订阅配置互转、规则条目列表、生成预览。"""

from __future__ import annotations

import copy
from typing import Any

from app.parsers.mihomo import valid_port
from app.parsers.nodes import is_subscription_info_node_name
from app.parsers.util import Json, is_record
from app.parsers.yaml_io import config_to_yaml
from app.services.clash.builder.defaults import (
    DEFAULT_BASE_CONFIG_YAML,
    DEFAULTS,
    TEMPLATE_CONFIG_SCHEMA,
    default_user_config,
    normalize_template_type,
)
from app.services.clash.builder.generator import GenerateError, _parse_base_config, generate_clash_config
from app.services.clash.builder.names import PROXY_GROUP_MODULES
from app.services.clash.builder.rules import (
    _canonical_entries,
    normalize_persisted_rule_order,
    normalize_rule_model,
    resolve_applied_rule_order,
)
from app.services.clash.builder.subscription_config import (
    build_generate_options,
    build_proxy_providers,
    effective_test_options,
    parse_cdn_config,
    resolve_node_name_filter,
)
from app.services.clash.builder.template_config import ensure_custom_rule_id, validate_template_config

_MODULE_IDS = {module["id"] for module in PROXY_GROUP_MODULES}


def base_listener_ports(config: Json) -> list[Json]:
    """与生成器使用相同的 YAML 语义，在还没有节点时也能检查监听端口。"""
    text = config.get("dnsYaml")
    explicit = isinstance(text, str)
    base = _parse_base_config(text) if explicit and text.strip() else {}
    ports = []
    mixed = base.get("mixed-port") if explicit else config.get("mixedPort", DEFAULTS["mixedPort"])
    if valid_port(mixed):
        ports.append({"port": mixed, "label": "全局 mixed-port"})
    listeners = base.get("listeners")
    if listeners is not None and not isinstance(listeners, list):
        raise GenerateError("基础和 DNS 配置中的 listeners 必须是数组")
    for listener in listeners or []:
        if is_record(listener) and valid_port(listener.get("port")):
            ports.append({"port": listener["port"], "label": "基础和 DNS 配置中的 listeners"})
    return ports


def _string_ids(value: Any, allowed: set[str] | None = None) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value:
        text = item.strip() if isinstance(item, str) else ""
        if text and text not in out and (allowed is None or text in allowed):
            out.append(text)
    return out


def _rule_options(config: Json) -> Json:
    options = build_generate_options(config, [])
    user = {**default_user_config(options["template"]), **options["userConfig"]}
    return {
        "enabledModules": user["enabledGroups"],
        "customRules": user.get("customRules") or [],
        "ruleOrder": user.get("ruleOrder") or [],
        "customProxyGroups": options["customProxyGroups"],
        "customRuleSets": options["customRuleSets"],
        "builtinRuleEdits": options["builtinRuleEdits"],
        "proxyGroupNameOverrides": options["proxyGroupNameOverrides"],
        "cnIpNoResolve": user.get("cnIpNoResolve"),
        "experimentalCnUseCnRuleSet": user.get("experimentalCnUseCnRuleSet"),
    }


def rule_entries(config: Json) -> Json:
    """规则窗口：按生效顺序列出可见规则，已禁用的内置规则排在最后便于恢复。"""
    options = _rule_options(config)
    entries, match = _canonical_entries(options)
    by_key = {entry["key"]: entry for entry in entries}
    ordered = [by_key[key] for key in resolve_applied_rule_order(options) if key in by_key]
    seen = {entry["key"] for entry in ordered}
    disabled = [entry for entry in entries if entry["key"] not in seen]
    return {"entries": [*ordered, *disabled], "match": match}


def apply_template(config: Json, template: Json) -> Json:
    """套用模板只改生成策略，不触碰导入源与节点。"""
    tpl = validate_template_config(template)
    hidden = _string_ids(tpl.get("hiddenProxyGroups"), _MODULE_IDS)
    enabled = [mid for mid in tpl["enabledProxyGroups"] if mid not in hidden]
    model = normalize_rule_model(tpl)
    custom_rules = [ensure_custom_rule_id(rule, index) for index, rule in enumerate(tpl.get("customRules") or [])]
    overrides = tpl.get("proxyGroupNameOverrides") or {}
    out = copy.deepcopy(config)
    out.update(
        {
            "template": tpl["template"],
            "enabledGroups": enabled,
            "enabledRules": enabled,
            "hiddenProxyGroups": hidden,
            "customProxyGroups": model["customProxyGroups"],
            "proxyGroupAdvanced": tpl.get("proxyGroupAdvanced") or {},
            "proxyGroupAdvancedModeEnabled": tpl.get("proxyGroupAdvancedModeEnabled") is True,
            "customRuleSets": model["customRuleSets"],
            "builtinRuleEdits": model["builtinRuleEdits"],
            "moduleRuleEditWarningAccepted": False,
            "customRules": custom_rules,
            "dialerProxyGroups": tpl.get("dialerProxyGroups") or [],
            "proxyGroupNameOverrides": overrides,
            "dnsYaml": tpl["dnsYaml"],
            "mixedPort": tpl["mixedPort"],
            "allowLan": tpl["allowLan"],
            "testUrl": tpl["testUrl"],
            "testInterval": tpl["testInterval"],
            "sharedHealthChecks": tpl.get("sharedHealthChecks") is True,
            "ruleProviderBaseUrl": tpl["ruleProviderBaseUrl"],
        }
    )
    for key in ("cnIpNoResolve", "experimentalCnUseCnRuleSet"):
        if isinstance(tpl.get(key), bool):
            out[key] = tpl[key]
    out["ruleOrder"] = normalize_persisted_rule_order(
        {
            "enabledModules": enabled,
            "customRules": custom_rules,
            "customRuleSets": model["customRuleSets"],
            "customProxyGroups": model["customProxyGroups"],
            "builtinRuleEdits": model["builtinRuleEdits"],
            "proxyGroupNameOverrides": overrides,
            "experimentalCnUseCnRuleSet": out.get("experimentalCnUseCnRuleSet", DEFAULTS["experimentalCnUseCnRuleSet"]),
            "cnIpNoResolve": out.get("cnIpNoResolve", DEFAULTS["cnIpNoResolve"]),
            "ruleOrder": tpl.get("ruleOrder"),
        }
    )
    return out


def config_to_template(config: Json) -> Json:
    template = normalize_template_type(config.get("template"))
    groups = (
        _string_ids(config["enabledGroups"], _MODULE_IDS) if isinstance(config.get("enabledGroups"), list) else None
    )
    defaults = default_user_config(template, groups)

    def pick(key: str, fallback: Any) -> Any:
        return config[key] if key in config and config[key] is not None else fallback

    enabled = defaults["enabledGroups"]
    return validate_template_config(
        {
            "schema": TEMPLATE_CONFIG_SCHEMA,
            "template": template,
            "enabledProxyGroups": enabled,
            "hiddenProxyGroups": _string_ids(config.get("hiddenProxyGroups"), _MODULE_IDS),
            "customProxyGroups": pick("customProxyGroups", []),
            "proxyGroupAdvanced": pick("proxyGroupAdvanced", {}),
            "proxyGroupAdvancedModeEnabled": config.get("proxyGroupAdvancedModeEnabled") is True,
            "customRuleSets": pick("customRuleSets", []),
            "builtinRuleEdits": pick("builtinRuleEdits", defaults["builtinRuleEdits"]),
            "customRules": pick("customRules", []),
            "ruleOrder": pick("ruleOrder", []),
            "cnIpNoResolve": pick("cnIpNoResolve", DEFAULTS["cnIpNoResolve"]),
            "experimentalCnUseCnRuleSet": pick("experimentalCnUseCnRuleSet", DEFAULTS["experimentalCnUseCnRuleSet"]),
            # 模板不携带节点引用，链式代理组只保留结构
            "dialerProxyGroups": [
                {**group, "relayNodes": [], "targetNodes": []}
                for group in pick("dialerProxyGroups", [])
                if is_record(group)
            ],
            "proxyGroupNameOverrides": pick("proxyGroupNameOverrides", {}),
            "dnsYaml": pick("dnsYaml", DEFAULT_BASE_CONFIG_YAML),
            "mixedPort": pick("mixedPort", DEFAULTS["mixedPort"]),
            "allowLan": pick("allowLan", DEFAULTS["allowLan"]),
            "testUrl": pick("testUrl", DEFAULTS["testUrl"]),
            "testInterval": pick("testInterval", DEFAULTS["testInterval"]),
            "sharedHealthChecks": config.get("sharedHealthChecks") is True,
            "ruleProviderBaseUrl": pick("ruleProviderBaseUrl", DEFAULTS["ruleProviderBaseUrl"]),
        }
    )


def preview(config: Json, nodes: list[Json]) -> Json:
    """生成预览：返回 YAML 与结构摘要（代理组、规则、统计），供前端可视化。"""
    filtered = resolve_node_name_filter(nodes, config.get("nodeNameFilter"))
    test_url, test_interval = effective_test_options(config)
    providers = build_proxy_providers(config, test_url, test_interval)
    stats = {
        "rawNodeCount": filtered["rawCount"],
        "excludedNodeCount": filtered["excludedCount"],
        "effectiveNodeCount": filtered["effectiveCount"],
        "providerCount": len(providers or {}),
    }
    excluded = [node.get("name") for node in filtered["excludedNodes"]]
    if not filtered["effectiveNodes"] and not providers:
        return {
            "yaml": "",
            "error": None,
            "groups": [],
            "rules": [],
            "ruleProviders": [],
            "excludedNodes": excluded,
            "stats": stats,
        }
    try:
        if "cdn" in config and config["cdn"] is not None:
            parse_cdn_config(config["cdn"])
        clash = generate_clash_config(build_generate_options(config, nodes, providers))
    except (GenerateError, ValueError) as error:
        return {
            "yaml": "",
            "error": str(error) or "生成配置失败",
            "groups": [],
            "rules": [],
            "ruleProviders": [],
            "excludedNodes": excluded,
            "stats": stats,
        }
    groups = [
        {
            "name": group.get("name"),
            "type": group.get("type"),
            "proxies": group.get("proxies") or [],
            "use": group.get("use") or [],
            "filter": group.get("filter"),
            "excludeFilter": group.get("exclude-filter"),
            "dialerProxy": group.get("dialer-proxy"),
            "hidden": group.get("hidden") is True,
        }
        for group in clash.get("proxy-groups") or []
    ]
    info_nodes = [
        node["name"] for node in clash.get("proxies") or [] if is_subscription_info_node_name(node.get("name") or "")
    ]
    return {
        "yaml": config_to_yaml(clash),
        "error": None,
        "groups": groups,
        "rules": clash.get("rules") or [],
        "ruleProviders": sorted((clash.get("rule-providers") or {}).keys()),
        "listeners": [
            {"name": item.get("name"), "port": item.get("port"), "proxy": item.get("proxy")}
            for item in clash.get("listeners") or []
            if is_record(item)
        ],
        "infoNodes": info_nodes,
        "excludedNodes": excluded,
        "stats": {**stats, "groupCount": len(groups), "ruleCount": len(clash.get("rules") or [])},
    }
