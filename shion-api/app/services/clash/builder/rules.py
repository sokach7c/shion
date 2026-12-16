"""规则生成：内置模块规则集、自定义规则 / 规则集、排序与 MATCH 兜底。"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import unquote, urlsplit

from app.parsers.util import Json, is_record, trimmed
from app.services.clash.builder.advanced import normalize_advanced_config
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    LOAD_BALANCE_STRATEGIES,
    MODULE_BY_ID,
    PROXY_GROUP_GROUP_TYPES,
    PROXY_GROUP_MODULES,
    build_module_name_map,
    is_disabled_custom_group_target,
    normalize_target_ref,
    resolve_module_name,
    resolve_target_name,
)
from app.services.clash.common import load_data

CUSTOM_RULE_DEFINITIONS: dict[str, Json] = load_data("custom_rule_definitions.json")
CUSTOM_RULE_TYPES = list(CUSTOM_RULE_DEFINITIONS)

EXPERIMENTAL_CN_RULE: Json = {"id": "cn", "name": "国内域名 (完整)", "behavior": "domain", "path": "geosite/cn.mrs"}
BUILTIN_PROVIDER_IDS = {rule["id"] for module in PROXY_GROUP_MODULES for rule in module["rules"]} | {
    EXPERIMENTAL_CN_RULE["id"]
}


def validate_policy_name(value: Any) -> None:
    if isinstance(value, str) and re.search(r"[,\x00-\x1f\x7f-\x9f\u2028\u2029]", value):
        raise ValueError("策略名称不能包含逗号、换行或控制字符")


def validate_rule_ids_and_targets(rules: list[Json], rule_sets: list[Json]) -> None:
    for items, provider in ((rules, False), (rule_sets, True)):
        if not isinstance(items, list):
            raise ValueError("自定义规则和规则集必须是数组")
        seen: set[str] = set()
        for item in items:
            if not is_record(item):
                raise ValueError("规则必须是对象")
            raw_id = item.get("id")
            rid = trimmed(raw_id)
            if provider and (
                not isinstance(raw_id, str)
                or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", raw_id)
                or rid in BUILTIN_PROVIDER_IDS
            ):
                raise ValueError("规则集 ID 仅允许 1–64 位字母、数字、下划线或连字符，且不能与内置规则集冲突")
            if rid and rid in seen:
                raise ValueError("自定义规则或规则集 ID 不能重复")
            seen.add(rid)
            validate_policy_name(item.get("target"))


# 自上而下、首次命中即停：子服务必须排在父服务之前
RULE_ORDER = [
    "ad", "private", "gemini", "anthropic", "chatgpt", "grok", "ai", "cn", "youtube", "google-scholar",
    "education", "cloud", "google", "telegram", "github", "microsoft", "apple", "twitter", "meta", "discord",
    "social-other", "netflix", "disney", "spotify", "streaming-west", "streaming-asia", "steam", "gaming-pc",
    "gaming-console", "dev-tools", "storage", "payment", "crypto", "news", "shopping", "adult", "global",
]  # fmt: skip


def supports_no_resolve(rule_type: str) -> bool:
    return rule_type == "RULE-SET" or bool(CUSTOM_RULE_DEFINITIONS.get(rule_type, {}).get("noResolve"))


def has_comma_payload(rule_type: str) -> bool:
    return bool(CUSTOM_RULE_DEFINITIONS.get(rule_type, {}).get("commaPayload"))


def module_rule_key(module_id: str, rule_id: str) -> str:
    return f"module:{module_id}:{rule_id}"


def custom_rule_key(rule_id: str) -> str:
    return f"custom-rule:{rule_id}"


def custom_rule_set_key(rule_set_id: str) -> str:
    return f"custom-rule-set:{rule_set_id}"


PRESET_MODULE_RULE_KEYS = [module_rule_key(m["id"], r["id"]) for m in PROXY_GROUP_MODULES for r in m["rules"]]
PRESET_MODULE_RULE_KEY_SET = set(PRESET_MODULE_RULE_KEYS)


# ---- 规则集路径 ----

RULE_SET_PATH_RE = re.compile(r"^(geosite|geoip)/[^/?#\s]+\.mrs$", re.IGNORECASE)
_HTTP_RE = re.compile(r"^https?://", re.IGNORECASE)
_PATH_IN_URL_RE = re.compile(r"^(?:/+)?(geosite|geoip)/[^/?#\s]+\.mrs$", re.IGNORECASE)


def normalize_rule_set_path(value: str) -> str:
    text = value.strip()
    if not _HTTP_RE.match(text):
        match = _PATH_IN_URL_RE.match(text)
        if match:
            text = match.group(0)
    return text.lstrip("/").strip()


def is_valid_rule_set_path_or_url(value: str) -> bool:
    text = value.strip()
    return bool(RULE_SET_PATH_RE.match(text) or _HTTP_RE.match(text))


def build_rule_set_url(path: str, base_url: str) -> str:
    normalized = normalize_rule_set_path(path)
    if _HTTP_RE.match(normalized):
        return normalized
    return f"{base_url.rstrip('/')}/{normalized}"


def parse_rule_set_url(value: str) -> Json:
    path = value.strip()
    try:
        url = urlsplit(path)
    except ValueError as error:
        raise ValueError("请输入有效的规则集 HTTP/HTTPS 链接") from error
    if len(path) > 8192 or url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
        raise ValueError("请输入有效的规则集 HTTP/HTTPS 链接")
    pathname = unquote(url.path)
    filename = pathname.split("/")[-1]
    name = re.sub(r"\.(mrs|yaml|yml|txt|list)$", "", filename, flags=re.IGNORECASE) or url.hostname
    return {"name": name, "path": path, "pathname": pathname}


def is_valid_format_behavior(fmt: Any, behavior: Any) -> bool:
    effective = "mrs" if fmt is None else fmt
    return effective in ("mrs", "yaml", "text") and (
        behavior in ("domain", "ipcidr") or (behavior == "classical" and effective != "mrs")
    )


# ---- 规则模型规范化（自定义分组 / 规则集 / 内置规则修改）----


def _normalize_custom_rule_set(item: Any) -> Json | None:
    if not is_record(item):
        return None
    rid = trimmed(item.get("id"))
    path = normalize_rule_set_path(trimmed(item.get("path")))
    target = normalize_target_ref(item.get("target")) or trimmed(item.get("target"))
    behavior = item.get("behavior") if item.get("behavior") in ("domain", "ipcidr", "classical") else None
    if not is_valid_format_behavior(item.get("format"), behavior):
        return None
    if not rid or not behavior or not path or not target or not is_valid_rule_set_path_or_url(path):
        return None
    result: Json = {"id": rid, "name": trimmed(item.get("name")) or rid, "behavior": behavior}
    if item.get("format") is not None:
        result["format"] = item["format"]
    result["path"] = path
    result["target"] = target
    if isinstance(item.get("noResolve"), bool):
        result["noResolve"] = item["noResolve"]
    return result


def normalize_builtin_rule_edits(value: Any) -> Json:
    if not is_record(value):
        return {}
    out: Json = {}
    for raw_key, raw_edit in value.items():
        key = str(raw_key).strip()
        if not key or not is_record(raw_edit):
            continue
        target = normalize_target_ref(raw_edit.get("target")) or trimmed(raw_edit.get("target"))
        disabled = raw_edit.get("enabled") is False
        if not target and not disabled:
            continue
        edit: Json = {}
        if target:
            edit["target"] = target
        if disabled:
            edit["enabled"] = False
        out[key] = edit
    return out


def normalize_custom_proxy_groups(value: Any) -> list[Json]:
    if not isinstance(value, list):
        return []
    groups: list[Json] = []
    names: set[str] = set()
    ids: set[str] = set()
    for raw in value:
        if not is_record(raw):
            continue
        gid, name = trimmed(raw.get("id")), trimmed(raw.get("name"))
        group_type = trimmed(raw.get("groupType"))
        if not gid or not name or group_type not in PROXY_GROUP_GROUP_TYPES:
            continue
        validate_policy_name(raw.get("name"))
        if name in names or gid in ids:
            raise ValueError("自定义分组名称或 ID 不能重复")
        names.add(name)
        ids.add(gid)
        group: Json = {"id": gid, "name": name, "emoji": trimmed(raw.get("emoji"))}
        if raw.get("enabled") is False:
            group["enabled"] = False
        if description := trimmed(raw.get("description")):
            group["description"] = description
        if raw.get("memberSource") == "filtered-nodes":
            group["memberSource"] = "filtered-nodes"
        if isinstance(raw.get("includeInGroupMembers"), bool):
            group["includeInGroupMembers"] = raw["includeInGroupMembers"]
        group["groupType"] = group_type
        if group_type == "load-balance":
            strategy = raw.get("strategy")
            group["strategy"] = strategy if strategy in LOAD_BALANCE_STRATEGIES else DEFAULT_LOAD_BALANCE_STRATEGY
        group["advanced"] = normalize_advanced_config(raw.get("advanced"))
        groups.append(group)
    return groups


def normalize_custom_rule_sets(value: Any) -> list[Json]:
    if not isinstance(value, list):
        return []
    out: list[Json] = []
    seen: set[str] = set()
    for raw in value:
        rule_set = _normalize_custom_rule_set(raw)
        if rule_set and rule_set["id"] not in seen:
            seen.add(rule_set["id"])
            out.append(rule_set)
    return out


def normalize_rule_model(value: Any) -> Json:
    record = value if is_record(value) else {}
    validate_rule_ids_and_targets(record.get("customRules") or [], record.get("customRuleSets") or [])
    edits = record.get("builtinRuleEdits")
    for edit in edits.values() if is_record(edits) else []:
        if is_record(edit):
            validate_policy_name(edit.get("target"))
    return {
        "customProxyGroups": normalize_custom_proxy_groups(record.get("customProxyGroups")),
        "customRuleSets": normalize_custom_rule_sets(record.get("customRuleSets")),
        "builtinRuleEdits": normalize_builtin_rule_edits(record.get("builtinRuleEdits")),
    }


# ---- 策略目标兜底 ----


def unique_policy_targets(targets: list[Any]) -> list[str]:
    out: list[str] = []
    for target in targets:
        value = trimmed(target)
        if value and value not in out:
            out.append(value)
    return out


def with_builtin_policy_targets(targets: list[Any]) -> list[str]:
    return unique_policy_targets([*targets, "DIRECT", "REJECT"])


def choose_fallback_policy_target(candidates: list[Any], available: list[str]) -> str:
    available_set = set(unique_policy_targets(available))
    for candidate in candidates:
        value = trimmed(candidate)
        if value and value in available_set:
            return value
    return "DIRECT"


def policy_target_resolver(available: list[str] | None, fallback: str | None):
    available_set = set(unique_policy_targets(available)) if isinstance(available, list) else None
    fallback_value = trimmed(fallback)

    def resolve(target: str) -> str:
        validate_policy_name(target)
        value = trimmed(target)
        if available_set is None:
            return value
        if value and value in available_set:
            return value
        if fallback_value and fallback_value in available_set:
            return fallback_value
        return "DIRECT"

    return resolve


# ---- 规则条目 ----


def _entry(
    key: str,
    text: str,
    kind: str,
    source: str,
    summary: str,
    target: str,
    no_resolve: bool,
    editable: bool,
    enabled: bool = True,
) -> Json:
    return {
        "key": key,
        "text": text,
        "kind": kind,
        "sourceLabel": source,
        "summary": summary,
        "target": target,
        "noResolve": no_resolve,
        "editable": editable,
        "enabled": enabled,
    }


def _normalize_order_input(order: Any) -> list[str]:
    if not isinstance(order, list):
        return []
    out: list[str] = []
    for raw in order:
        key = trimmed(raw)
        if key and key not in out:
            out.append(key)
    return out


def _normalize_editable_order(order: Any, editable_keys: list[str]) -> list[str]:
    if not editable_keys:
        return []
    editable_set = set(editable_keys)
    result = [key for key in _normalize_order_input(order) if key in editable_set]
    used = set(result)
    result += [key for key in editable_keys if key not in used]
    return result


def _uses_full_order(order: list[str], editable_keys: list[str], all_keys: list[str]) -> bool:
    all_set = set(all_keys) | PRESET_MODULE_RULE_KEY_SET
    editable_set = set(editable_keys)
    return any(key in all_set and key not in editable_set for key in _normalize_order_input(order))


def _canonical_entries(options: Json) -> tuple[list[Json], Json]:
    enabled = set(options.get("enabledModules") or [])
    custom_rules = options.get("customRules") or []
    custom_rule_sets = options.get("customRuleSets") or []
    validate_rule_ids_and_targets(custom_rules, custom_rule_sets)
    custom_groups = options.get("customProxyGroups") or []
    edits = options.get("builtinRuleEdits") or {}
    overrides = options.get("proxyGroupNameOverrides")
    cn_ip_no_resolve = options.get("cnIpNoResolve")
    fallback_target = options.get("fallbackPolicyTarget")
    module_names = build_module_name_map(overrides)
    active_groups = [group for group in custom_groups if group and group.get("enabled") is not False]
    literal_names = [group.get("name", "") for group in custom_groups]
    resolve_policy = policy_target_resolver(options.get("availablePolicyTargets"), fallback_target)

    def target_name(target: Any, fallback: str = "") -> str:
        return resolve_policy(resolve_target_name(target, module_names, active_groups, literal_names, fallback))

    editable: list[Json] = []
    for rule in custom_rules:
        if is_disabled_custom_group_target(rule.get("target"), module_names, custom_groups):
            continue
        no_resolve = bool(rule.get("noResolve")) and supports_no_resolve(rule.get("type", ""))
        target = target_name(rule.get("target"))
        text = f"{rule.get('type')},{rule.get('value')},{target}" + (",no-resolve" if no_resolve else "")
        editable.append(
            _entry(
                custom_rule_key(rule.get("id", "")),
                text,
                "custom-rule",
                "自定义规则",
                rule.get("value", ""),
                target,
                no_resolve,
                True,
            )
        )
    for rule_set in custom_rule_sets:
        if is_disabled_custom_group_target(rule_set.get("target"), module_names, custom_groups):
            continue
        no_resolve = bool(rule_set.get("noResolve"))
        target = target_name(rule_set.get("target"))
        text = f"RULE-SET,{rule_set.get('id')},{target}" + (",no-resolve" if no_resolve else "")
        editable.append(
            _entry(
                custom_rule_set_key(rule_set.get("id", "")),
                text,
                "custom-rule-set",
                "自定义规则集",
                rule_set.get("name", ""),
                target,
                no_resolve,
                True,
            )
        )

    entries: list[Json] = []
    emitted: set[str] = set()
    inserted_editable = False

    def push_editable() -> None:
        nonlocal inserted_editable
        if inserted_editable or not editable:
            return
        inserted_editable = True
        entries.extend(editable)

    def push_module_rule(module: Json, rule: Json) -> None:
        key = module_rule_key(module["id"], rule["id"])
        if key in emitted:
            return
        edit = edits.get(key) or {}
        default_target = resolve_module_name(module["id"], overrides)
        target = target_name(edit.get("target") or default_target, default_target)
        if module["id"] == "cn" and rule["id"] == "cn-ip" and isinstance(cn_ip_no_resolve, bool):
            no_resolve = cn_ip_no_resolve
        else:
            no_resolve = bool(rule.get("noResolve"))
        text = f"RULE-SET,{rule['id']},{target}" + (",no-resolve" if no_resolve else "")
        emitted.add(key)
        entries.append(
            _entry(
                key,
                text,
                "module",
                default_target,
                rule["name"],
                target,
                no_resolve,
                False,
                edit.get("enabled") is not False,
            )
        )

    processed: set[str] = set()
    for module_id in RULE_ORDER:
        if not inserted_editable and module_id == "gemini":
            push_editable()
        if module_id == "apple" and "streaming-west" in enabled:
            # Apple TV+ 规则保持在苹果服务之前
            west = MODULE_BY_ID["streaming-west"]
            apple_tv = next((rule for rule in west["rules"] if rule["id"] == "apple-tvplus"), None)
            if apple_tv:
                push_module_rule(west, apple_tv)
        if module_id not in enabled:
            continue
        processed.add(module_id)
        module = MODULE_BY_ID.get(module_id)
        if module:
            for rule in module["rules"]:
                push_module_rule(module, rule)
    for module in PROXY_GROUP_MODULES:
        if module["id"] in enabled and module["id"] not in processed and module["id"] != "final":
            for rule in module["rules"]:
                push_module_rule(module, rule)
    push_editable()

    if options.get("experimentalCnUseCnRuleSet") and "cn" in enabled:
        target = resolve_policy(resolve_module_name("cn", overrides))
        entries.append(
            _entry(
                "special:experimental-cn",
                f"RULE-SET,{EXPERIMENTAL_CN_RULE['id']},{target}",
                "special",
                "系统规则",
                EXPERIMENTAL_CN_RULE["name"],
                target,
                False,
                False,
            )
        )

    final_target = resolve_policy(
        resolve_module_name("final", overrides)
        if "final" in enabled
        else (fallback_target if fallback_target is not None else resolve_module_name("select", overrides))
    )
    match = _entry("special:match", f"MATCH,{final_target}", "special", "系统规则", "MATCH", final_target, False, False)
    return entries, match


def _editable_keys(entries: list[Json]) -> list[str]:
    return [entry["key"] for entry in entries if entry["kind"] in ("custom-rule", "custom-rule-set")]


def normalize_persisted_rule_order(options: Json) -> list[str]:
    entries, _ = _canonical_entries(options)
    all_keys = [entry["key"] for entry in entries]
    editable = _editable_keys(entries)
    cleaned = _normalize_order_input(options.get("ruleOrder"))
    if not cleaned:
        return []
    if _uses_full_order(cleaned, editable, all_keys):
        all_set = set(all_keys)
        return [key for key in cleaned if key in all_set or key in PRESET_MODULE_RULE_KEY_SET]
    return _normalize_editable_order(cleaned, editable)


def _module_rule_id(key: str) -> str | None:
    parts = key.split(":")
    if len(parts) != 3 or parts[0] != "module":
        return None
    return parts[2] or None


def resolve_applied_rule_order(options: Json) -> list[str]:
    entries, _ = _canonical_entries(options)
    all_keys = [entry["key"] for entry in entries]
    active = [entry["key"] for entry in entries if entry["enabled"] is not False]
    editable = _editable_keys(entries)
    persisted = normalize_persisted_rule_order(options)
    if not persisted:
        return active

    if _uses_full_order(persisted, editable, all_keys):
        active_set = set(active)
        result = [key for key in persisted if key in active_set or key in PRESET_MODULE_RULE_KEY_SET]
        seen = {key for key in result if key in active_set}
        editable_set = set(editable)
        missing = [key for key in editable if key not in seen]
        if missing:
            first_editable = next((i for i, key in enumerate(all_keys) if key in editable_set), -1)
            inserted = False
            for prev in range(first_editable - 1, -1, -1):
                if all_keys[prev] in result:
                    index = result.index(all_keys[prev])
                    result[index + 1 : index + 1] = missing
                    inserted = True
                    break
            if not inserted:
                for nxt in range(first_editable + len(missing), len(all_keys)):
                    if all_keys[nxt] in result:
                        index = result.index(all_keys[nxt])
                        result[index:index] = missing
                        inserted = True
                        break
            if not inserted:
                result.extend(missing)
            seen.update(missing)
        for key in all_keys:
            if key in seen:
                continue
            rule_id = _module_rule_id(key)
            anchor = -1
            if rule_id:
                anchor = next(
                    (
                        i
                        for i, candidate in enumerate(result)
                        if candidate not in active_set
                        and candidate in PRESET_MODULE_RULE_KEY_SET
                        and _module_rule_id(candidate) == rule_id
                    ),
                    -1,
                )
            if anchor >= 0:
                result.insert(anchor, key)
            else:
                result.append(key)
            seen.add(key)
        return [key for key in result if key in active_set]

    editable_order = _normalize_editable_order(persisted, editable)
    editable_set = set(editable)
    index = 0
    applied: list[str] = []
    for key in all_keys:
        if key in editable_set:
            applied.append(editable_order[index] if index < len(editable_order) else key)
            index += 1
        else:
            applied.append(key)
    return [key for key in applied if key in active]


def build_generated_rule_entries(options: Json) -> list[Json]:
    entries, match = _canonical_entries(options)
    by_key = {entry["key"]: entry for entry in entries}
    ordered = [by_key[key] for key in resolve_applied_rule_order(options) if key in by_key and by_key[key]["enabled"]]
    return [*ordered, match]


def generate_rules(options: Json) -> list[str]:
    return [entry["text"] for entry in build_generated_rule_entries(options)]


def get_modules_for_template(template: str) -> list[str]:
    if template == "minimal":
        return ["select", "auto", "ad", "private", "cn", "global", "final"]
    if template == "standard":
        return [
            "select",
            "auto",
            "ad",
            "private",
            "cn",
            "global",
            "ai",
            "youtube",
            "spotify",
            "google",
            "microsoft",
            "apple",
            "github",
            "telegram",
            "final",
        ]
    if template == "personal":
        return [
            "select",
            "auto",
            "ad",
            "private",
            "cn",
            "global",
            "ai",
            "gemini",
            "anthropic",
            "chatgpt",
            "grok",
            "youtube",
            "spotify",
            "google",
            "microsoft",
            "apple",
            "github",
            "cloud",
            "telegram",
            "twitter",
            "payment",
            "crypto",
            "final",
        ]
    return [
        m["id"]
        for m in PROXY_GROUP_MODULES
        if m["id"] not in ("adult", "gemini", "google-scholar", "anthropic", "chatgpt", "grok", "spotify")
    ]
