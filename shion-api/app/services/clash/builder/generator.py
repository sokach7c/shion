"""Clash / Mihomo 完整配置生成。"""

from __future__ import annotations

import copy
from typing import Any

from app.common.errors import Invalid
from app.parsers.mihomo import is_supported_node, normalize_vless_for_generation, stable_json
from app.parsers.nodes import is_subscription_info_node_name
from app.parsers.util import Json, is_int, is_record, trimmed
from app.parsers.yaml_io import (
    YamlParseError,
    canonicalize_proxy,
    collect_dns_policy_entries,
    config_to_yaml,
    load_yaml,
)
from app.services.clash.builder.defaults import default_base_config_patch, default_user_config
from app.services.clash.builder.groups import (
    build_typed_proxy_group,
    generate_proxy_groups,
    generate_rule_providers,
    unique_proxy_names,
)
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    MODULE_BY_ID,
    PROXY_GROUP_MODULES,
    build_module_name_map,
    resolve_module_name,
)
from app.services.clash.builder.rules import choose_fallback_policy_target, generate_rules, with_builtin_policy_targets


class GenerateError(Invalid, ValueError):
    pass


GENERATED_SECTION_KEYS = ("proxies", "proxy-groups", "rule-providers", "rules")


def _parse_base_config(text: str) -> Json:
    try:
        parsed = load_yaml(text)
    except YamlParseError as error:
        raise GenerateError(f"基础和 DNS 配置 YAML 解析失败：{error}") from error
    if not is_record(parsed):
        raise GenerateError(
            "基础和 DNS 配置必须是 YAML 对象（顶层 key/value 映射），不能是字符串、数组、数字、布尔值或 null。"
        )
    return parsed


def _normalize_base_patch(base: Json) -> Json:
    patch = {k: v for k, v in base.items() if v is not None and k not in GENERATED_SECTION_KEYS}
    entries = collect_dns_policy_entries(patch.get("nameserver-policy"))
    if not entries:
        return patch
    patch.pop("nameserver-policy", None)
    dns = patch.get("dns")
    if dns is not None and not is_record(dns):
        raise GenerateError("基础和 DNS 配置中的 dns 必须是对象，才能合并顶层 nameserver-policy。")
    if is_record(dns) and dns.get("nameserver-policy") is not None:
        return patch
    patch["dns"] = {**(dns or {}), "nameserver-policy": dict(entries)}
    return patch


def ensure_unique_proxy_names(nodes: list[Json]) -> list[Json]:
    """同名节点从第二次起追加 " (2)/(3)…"。"""
    used: set[str] = set()
    counter: dict[str, int] = {}
    out: list[Json] = []
    for node in nodes:
        base = str(node.get("name") or "").strip() or "未命名节点"
        if base not in used:
            used.add(base)
            counter[base] = 1
            out.append(node if base == node.get("name") else {**node, "name": base})
            continue
        index = counter.get(base, 1)
        candidate = f"{base} ({index + 1})"
        while candidate in used:
            index += 1
            candidate = f"{base} ({index + 1})"
        counter[base] = index + 1
        used.add(candidate)
        out.append({**node, "name": candidate})
    return out


def valid_dialer_relay_group_names(
    customs: Any, enabled_groups: Any, overrides: Any, default_enabled: list[str] | None = None
) -> set[str]:
    names = {trimmed(g.get("name")) for g in customs or [] if is_record(g) and g.get("enabled") is not False}
    configured = [trimmed(v) for v in enabled_groups or [] if trimmed(v)] if isinstance(enabled_groups, list) else []
    enabled = set(configured or default_enabled or [])
    override_map = overrides if is_record(overrides) else {}
    names |= {resolve_module_name(m["id"], override_map) for m in PROXY_GROUP_MODULES if m["id"] in enabled}
    names.discard("")
    return names


def _dialer_group_proxies(group: Json) -> list[str]:
    relays = group.get("relayNodes") or []
    if group.get("type") == "direct-first":
        return unique_proxy_names(["DIRECT", *relays])
    if group.get("type") == "reject-first":
        return unique_proxy_names(["REJECT", *relays])
    return unique_proxy_names(relays)


def generate_dialer_proxy_groups(
    groups: list[Json], test_url: str, test_interval: int, provider_names: list[str]
) -> list[Json]:
    extra = {"use": provider_names} if provider_names else {}
    out = []
    for group in groups:
        proxies = _dialer_group_proxies(group)
        if not proxies:
            continue
        url = (group.get("testUrl") or test_url) if group.get("type") == "url-test" else test_url
        strategy = group.get("strategy") or DEFAULT_LOAD_BALANCE_STRATEGY
        out.append(
            build_typed_proxy_group(
                group["name"], group.get("type", "select"), proxies, url, test_interval, strategy, extra, lazy=True
            )
        )
    return out


def apply_dialer_proxy(nodes: list[Json], groups: list[Json]) -> list[Json]:
    mapping: dict[str, str] = {}
    for group in groups:
        for target in group.get("targetNodes") or []:
            mapping.setdefault(target, group["name"])
    return [{**node, "dialer-proxy": mapping[node["name"]]} if node.get("name") in mapping else node for node in nodes]


def _sanitize_dialer_groups(groups: list[Json], node_names: set[str], group_names: set[str]) -> list[Json]:
    out = []
    for group in groups:
        relays = [
            n
            for n in unique_proxy_names([trimmed(n) for n in group.get("relayNodes") or []])
            if n == "DIRECT" or n in node_names or n in group_names
        ]
        targets = [
            n for n in unique_proxy_names([trimmed(n) for n in group.get("targetNodes") or []]) if n in node_names
        ]
        # 无中转节点时清空目标，避免 dialer-proxy 指向不存在的组
        out.append({**group, "relayNodes": relays, "targetNodes": targets if relays else []})
    return out


# 基础配置中参与绑定的全局入站端口；生成的 mixed 监听同时占用 TCP/UDP，必须避开。
GLOBAL_PORT_KEYS = ("mixed-port", "port", "socks-port", "redir-port", "tproxy-port")


def global_ports(base: Json) -> dict[int, str]:
    return {base[key]: f"全局 {key}" for key in reversed(GLOBAL_PORT_KEYS) if is_int(base.get(key))}


def _resolve_group_listeners(
    bindings: list[Any],
    resolve_target: Any,
    base_global: dict[int, str],
    node_ports: list[int],
    base_ports: list[Any],
    used_names: set[str],
) -> list[Json]:
    if not bindings:
        return []

    def valid(port: Any) -> bool:
        return is_int(port) and 1 <= port <= 65535

    used_ports: dict[int, str] = {port: label for port, label in base_global.items() if valid(port)}
    for port in node_ports:
        if valid(port):
            used_ports.setdefault(port, "节点监听端口")
    for port in base_ports:
        if valid(port):
            used_ports.setdefault(port, "基础和 DNS 配置中的 listeners")
    seen: set[str] = set()
    names = set(used_names)
    out: list[Json] = []
    auto_index = 0
    for binding in bindings:
        if not is_record(binding):
            continue
        exists, active, name = resolve_target(binding)
        if not exists:
            raise GenerateError("分组监听的目标策略组已被删除，请在对应策略组的高级设置中移除或修改该监听配置。")
        if binding.get("enabled") is False or not active:
            continue
        target_name = (name or "").strip()
        if not target_name:
            raise GenerateError("分组监听的目标策略组名称为空，无法生成 listener。")
        target = binding.get("target") or {}
        key = f"{target.get('kind')}:{target.get('id')}"
        if key in seen:
            continue
        seen.add(key)
        port = binding["port"]
        if not valid(port):
            raise GenerateError(f"策略组「{target_name}」的监听端口无效（需为 1-65535 的整数）。")
        if port in used_ports:
            raise GenerateError(f"策略组「{target_name}」的监听端口 {port} 与{used_ports[port]}冲突，请修改后再生成。")
        used_ports[port] = f"策略组「{target_name}」的监听端口"
        listener_name = f"group-mixed-{auto_index}"
        auto_index += 1
        while listener_name in names:
            listener_name = f"group-mixed-{auto_index}"
            auto_index += 1
        names.add(listener_name)
        out.append(
            {
                "name": listener_name,
                "type": "mixed",
                "listen": "0.0.0.0" if binding.get("allowLan") is True else "127.0.0.1",
                "port": port,
                "proxy": target_name,
                "udp": True,
            }
        )
    return out


_SHARED_EXCLUDED_KEYS = (
    "use",
    "filter",
    "exclude-filter",
    "exclude-type",
    "include-all",
    "include-all-proxies",
    "include-all-providers",
)


def share_health_checks(config: Json) -> Json:
    """成员与探测参数完全相同的非 lazy url-test 组共享一个 inline provider 的健康检查。"""
    nodes = [n for n in config.get("proxies") or [] if is_record(n)]
    groups = [g for g in config.get("proxy-groups") or [] if is_record(g)]
    by_name = {n.get("name"): n for n in nodes}
    existing = config["proxy-providers"] if is_record(config.get("proxy-providers")) else {}
    used = {*existing, *(n.get("name") for n in nodes), *(g.get("name") for g in groups)}
    cohorts: dict[str, Json] = {}
    for group in groups:
        if group.get("type") != "url-test" or group.get("lazy") is not False or not isinstance(group.get("url"), str):
            continue
        if any(group.get(key) is not None for key in _SHARED_EXCLUDED_KEYS):
            continue
        members = group.get("proxies")
        if not isinstance(members, list) or not members or len(set(map(str, members))) != len(members):
            continue
        if any(not isinstance(m, str) or m not in by_name for m in members):
            continue
        interval = group.get("interval")
        if not is_int(interval) or interval < 0:
            continue
        health: Json = {
            "enable": True,
            "url": group["url"],
            "interval": interval or 300,
            "timeout": group.get("timeout", 5000),
            "lazy": False,
        }
        if group.get("expected-status") is not None:
            health["expected-status"] = group["expected-status"]
        key = stable_json([members, health])
        cohorts.setdefault(key, {"groups": [], "members": members, "health": health})["groups"].append(group)
    replacements: dict[int, Json] = {}
    providers = dict(existing)
    next_id = 1
    for cohort in cohorts.values():
        if len(cohort["groups"]) < 2:
            continue
        while f"subboost_shared_{next_id}" in used:
            next_id += 1
        name = f"subboost_shared_{next_id}"
        next_id += 1
        used.add(name)
        providers[name] = {
            "type": "inline",
            "payload": [canonicalize_proxy(by_name[m]) for m in cohort["members"]],
            "health-check": cohort["health"],
        }
        for group in cohort["groups"]:
            replacement = {k: v for k, v in group.items() if k != "proxies"}
            replacement["use"] = [name]
            replacements[id(group)] = replacement
    if not replacements:
        return config
    return {**config, "proxy-providers": providers, "proxy-groups": [replacements.get(id(g), g) for g in groups]}


def generate_clash_config(options: Json) -> Json:
    """options: nodes, proxyProviders, template, userConfig, dialerProxyGroups, customProxyGroups, customRuleSets,
    proxyGroupAdvanced, builtinRuleEdits, proxyGroupNameOverrides, proxyGroupOrder, groupListeners。"""
    nodes: list[Json] = [n for n in options.get("nodes") or [] if is_record(n)]
    template = options.get("template") or "standard"
    user_config: Json = options.get("userConfig") or {}
    dialer_groups: list[Json] = options.get("dialerProxyGroups") or []
    custom_groups: list[Json] = options.get("customProxyGroups") or []
    overrides = options.get("proxyGroupNameOverrides")
    config: Json = {**default_user_config(template), **{k: v for k, v in user_config.items() if v is not None}}
    explicit_base = isinstance(user_config.get("dnsYaml"), str)

    providers_in = options.get("proxyProviders")
    resolved_providers = providers_in if is_record(providers_in) and providers_in else None
    provider_names = sorted(k.strip() for k in resolved_providers if k.strip()) if resolved_providers else []

    base_yaml = config.get("dnsYaml") or ""
    base = _parse_base_config(base_yaml) if base_yaml.strip() else {}
    conflicts = [key for key in GENERATED_SECTION_KEYS if base.get(key) is not None]
    if conflicts:
        raise GenerateError(f"基础和 DNS 配置不能包含 {', '.join(conflicts)}；这些段由系统根据节点、代理组和规则生成。")
    fingerprint = (
        base["global-client-fingerprint"].strip() if isinstance(base.get("global-client-fingerprint"), str) else ""
    )

    normalized: list[Json] = []
    for node in nodes:
        node_type = node.get("type") if isinstance(node.get("type"), str) else ""
        has_fp = isinstance(node.get("client-fingerprint"), str) and bool(node["client-fingerprint"].strip())
        apply_fp = (
            bool(fingerprint)
            and node_type in ("vmess", "vless", "trojan", "anytls")
            and not has_fp
            and (
                node_type in ("trojan", "anytls")
                or node.get("tls") is True
                or (node_type == "vless" and bool(node.get("reality-opts")))
            )
        )
        current = {**node, "client-fingerprint": fingerprint} if apply_fp else node
        normalized.append(normalize_vless_for_generation(current) if node_type == "vless" else current)

    unique_nodes = ensure_unique_proxy_names([n for n in normalized if is_supported_node(n)])
    node_names = {n["name"] for n in unique_nodes}
    active_custom = [g for g in custom_groups if g and g.get("enabled") is not False]
    relay_group_names = valid_dialer_relay_group_names(custom_groups, config["enabledGroups"], overrides)
    enabled_dialers = [g for g in dialer_groups if g and g.get("enabled") is not False]
    sanitized_dialers = (
        _sanitize_dialer_groups(enabled_dialers, node_names, relay_group_names) if enabled_dialers else []
    )
    all_nodes = apply_dialer_proxy(unique_nodes, sanitized_dialers) if sanitized_dialers else unique_nodes
    valid_dialer_names = {
        "DIRECT",
        *node_names,
        *provider_names,
        *relay_group_names,
        *(trimmed(g.get("name")) for g in sanitized_dialers),
    }
    output_nodes: list[Json] = []
    for node in all_nodes:
        dialer = node["dialer-proxy"].strip() if isinstance(node.get("dialer-proxy"), str) else ""
        output_nodes.append(
            {k: v for k, v in node.items() if k != "dialer-proxy"}
            if dialer and dialer not in valid_dialer_names
            else node
        )

    # 节点监听：mixed 入站固定走指定节点
    node_listeners: list[Json] = []
    ports = config.get("listenerPorts")
    if is_record(ports):
        used_ports: set[int] = set()
        for node in output_nodes:
            port = ports.get(node["name"])
            if is_int(port) and 1 <= port <= 65535:
                if port in used_ports:
                    raise GenerateError(f"节点「{node['name']}」的监听端口 {port} 与其它节点冲突，请修改后再生成。")
                used_ports.add(port)
                node_listeners.append(
                    {"name": f"mixed{len(node_listeners)}", "type": "mixed", "port": port, "proxy": node["name"]}
                )

    dialer_out = generate_dialer_proxy_groups(
        sanitized_dialers, config["testUrl"], config["testInterval"], provider_names
    )
    gen_opts: Json = {
        "nodes": output_nodes,
        "proxyProviderNames": provider_names,
        "enabledModules": config["enabledGroups"],
        "ruleProviderBaseUrl": config["ruleProviderBaseUrl"],
        "testUrl": config["testUrl"],
        "testInterval": config["testInterval"],
        "customProxyGroups": custom_groups,
        "customRuleSets": options.get("customRuleSets") or [],
        "proxyGroupAdvanced": options.get("proxyGroupAdvanced") or {},
        "builtinRuleEdits": options.get("builtinRuleEdits"),
        "cnIpNoResolve": config.get("cnIpNoResolve"),
        "experimentalCnUseCnRuleSet": config.get("experimentalCnUseCnRuleSet"),
        "proxyGroupNameOverrides": overrides,
    }
    base_patch = (
        _normalize_base_patch(base)
        if explicit_base
        else default_base_config_patch(config.get("mixedPort"), config.get("allowLan"))
    )

    groups = generate_proxy_groups(gen_opts)
    if dialer_out:
        module_names = build_module_name_map(overrides)
        indexes = [i for i, g in enumerate(groups) if g["name"] in (module_names["select"], module_names["auto"])]
        insert_at = max(indexes) + 1 if indexes else 0
        groups = [*groups[:insert_at], *dialer_out, *groups[insert_at:]]
    order_keys = [k.strip() for k in options.get("proxyGroupOrder") or [] if isinstance(k, str) and k.strip()]
    if order_keys:
        name_to_key = {resolve_module_name(m["id"], overrides): f"module:{m['id']}" for m in PROXY_GROUP_MODULES}
        name_to_key.update(
            {trimmed(g.get("name")): f"custom:{g['id']}" for g in active_custom if trimmed(g.get("name"))}
        )
        name_to_key.update(
            {trimmed(g.get("name")): f"dialer:{g['id']}" for g in sanitized_dialers if trimmed(g.get("name"))}
        )
        by_key: dict[str, Json] = {}
        default_keys: list[str] = []
        for group in groups:
            key = name_to_key.get(group["name"], f"name:{group['name']}")
            default_keys.append(key)
            by_key[key] = group
        ordered = list(dict.fromkeys([k for k in order_keys if k in by_key] + default_keys))
        groups = [by_key[k] for k in ordered]

    usable_nodes = [n["name"] for n in output_nodes if not is_subscription_info_node_name(n["name"])]
    available_targets = with_builtin_policy_targets([*(g["name"] for g in groups), *usable_nodes])
    fallback_target = choose_fallback_policy_target(
        [groups[0]["name"] if groups else None, usable_nodes[0] if usable_nodes else None, "DIRECT"], available_targets
    )

    base_listeners = base_patch.get("listeners")
    if base_listeners is not None and not isinstance(base_listeners, list):
        raise GenerateError("基础和 DNS 配置中的 listeners 必须是数组，才能与节点监听端口合并。")
    base_listener_list = base_listeners or []
    reserved_ports = {item.get("port") for item in base_listener_list if is_record(item) and is_int(item.get("port"))}
    reserved_ports.update(global_ports(base_patch))
    for listener in node_listeners:
        if listener["port"] in reserved_ports:
            raise GenerateError(
                f"节点「{listener['proxy']}」的监听端口 {listener['port']} 与基础和 DNS 配置中的端口冲突，请修改后再生成。"
            )
    final_names = {g["name"] for g in groups}

    def resolve_target(binding: Json) -> tuple[bool, bool, str]:
        target = binding.get("target")
        if not is_record(target) or not isinstance(target.get("id"), str):
            return False, False, ""
        kind, tid = target.get("kind"), target["id"]
        if kind == "module":
            if tid not in MODULE_BY_ID:
                return False, False, ""
            name = resolve_module_name(tid, overrides)
            return True, name in final_names, name
        pool = custom_groups if kind == "custom" else dialer_groups if kind == "dialer" else []
        group = next((g for g in pool if g and g.get("id") == tid), None)
        if not group:
            return False, False, ""
        name = trimmed(group.get("name"))
        return True, group.get("enabled") is not False and name in final_names, name

    group_listeners = _resolve_group_listeners(
        options.get("groupListeners") or [],
        resolve_target,
        global_ports(base_patch),
        [listener["port"] for listener in node_listeners],
        [listener.get("port") for listener in base_listener_list if is_record(listener)],
        {
            *(listener["name"] for listener in node_listeners),
            *(
                listener["name"]
                for listener in base_listener_list
                if is_record(listener) and isinstance(listener.get("name"), str)
            ),
        },
    )
    generated_listeners = [*node_listeners, *group_listeners]
    listeners = (
        base_listeners
        if not generated_listeners
        else generated_listeners
        if base_listeners is None
        else [*base_listener_list, *generated_listeners]
    )

    base_providers = base_patch.get("proxy-providers")
    if resolved_providers is None:
        merged_providers = base_providers
    elif base_providers is None:
        merged_providers = resolved_providers
    elif is_record(base_providers):
        merged_providers = {**base_providers, **resolved_providers}
    else:
        raise GenerateError("基础和 DNS 配置中的 proxy-providers 必须是对象，才能与 URL 源 proxy-providers 合并。")

    clash: Json = {k: v for k, v in base_patch.items() if k != "listeners"}
    if listeners is not None:
        clash["listeners"] = listeners
    clash["proxies"] = output_nodes
    if merged_providers is not None:
        clash["proxy-providers"] = merged_providers
    clash["proxy-groups"] = groups
    clash["rule-providers"] = generate_rule_providers(gen_opts)
    clash["rules"] = generate_rules(
        {
            **gen_opts,
            "customRules": config.get("customRules") or [],
            "ruleOrder": config.get("ruleOrder") or [],
            "availablePolicyTargets": available_targets,
            "fallbackPolicyTarget": fallback_target,
        }
    )
    return share_health_checks(clash) if config.get("sharedHealthChecks") is True else clash


def generate_clash_yaml(options: Json) -> str:
    return config_to_yaml(generate_clash_config(copy.deepcopy(options)))
