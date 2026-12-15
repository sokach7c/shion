"""SubBoost 模板配置（schema v1）校验与规范化；同时提供自定义规则值校验。"""

from __future__ import annotations

import re
from typing import Any

from app.common.errors import Invalid
from app.parsers.util import Json, is_int, is_record
from app.services.clash.builder.advanced import normalize_advanced_config, resolve_advanced_mode_enabled
from app.services.clash.builder.defaults import TEMPLATE_CONFIG_SCHEMA, TEMPLATE_TYPES, default_builtin_rule_edits
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    LOAD_BALANCE_STRATEGIES,
    MODULE_BY_ID,
    PROXY_GROUP_GROUP_TYPES,
    normalize_target_ref,
)
from app.services.clash.builder.rules import (
    CUSTOM_RULE_DEFINITIONS,
    PRESET_MODULE_RULE_KEY_SET,
    has_comma_payload,
    is_valid_format_behavior,
    is_valid_rule_set_path_or_url,
    normalize_persisted_rule_order,
    normalize_rule_model,
    normalize_rule_set_path,
    supports_no_resolve,
    validate_rule_ids_and_targets,
)

REMOVED_TEMPLATE_FIELDS = (
    "moduleRuleOverrides",
    "moduleRuleExclusions",
    "allRulesOrderEditingEnabled",
    "filteredProxyGroups",
)
LOGIC_RULE_TYPES = ("AND", "OR", "NOT")
_UNSUPPORTED_SUB_RULE_TYPES = ("MATCH", "SUB-RULE")


class TemplateConfigError(Invalid, ValueError):
    pass


# ---- 自定义规则值 ----


def _split_top_level(value: str) -> list[str] | None:
    parts: list[str] = []
    depth = 0
    current = ""
    for char in value:
        if char == "(":
            depth += 1
        if char == ")":
            depth -= 1
        if depth < 0:
            return None
        if char == "," and depth == 0:
            parts.append(current.strip())
            current = ""
            continue
        current += char
    if depth:
        return None
    parts.append(current.strip())
    return parts


def _unwrap_parens(value: str) -> str | None:
    text = value.strip()
    if not text.startswith("(") or not text.endswith(")"):
        return None
    inner = text[1:-1]
    return None if _split_top_level(inner) is None else inner


def _normalize_sub_rule(raw: str) -> str:
    inner = _unwrap_parens(raw)
    if inner is None:
        raise TemplateConfigError(f"子条件需用括号包裹：{raw}")
    if "," not in inner:
        raise TemplateConfigError(f"子条件缺少值：{raw}")
    rule_type, rest = (part.strip() for part in inner.split(",", 1))
    rule_type = rule_type.upper()
    if rule_type in _UNSUPPORTED_SUB_RULE_TYPES:
        raise TemplateConfigError(f"逻辑规则不支持子条件类型：{rule_type}")
    if rule_type not in CUSTOM_RULE_DEFINITIONS and rule_type != "RULE-SET":
        raise TemplateConfigError(f"子条件类型无效：{rule_type}")
    if rule_type in LOGIC_RULE_TYPES:
        return f"({rule_type},{normalize_logic_rule_payload(rule_type, rest)})"
    if has_comma_payload(rule_type):
        return f"({rule_type},{normalize_custom_rule_value(rule_type, rest)})"
    params = [part.strip() for part in rest.split(",")]
    if not params[0] or any(not part for part in params):
        raise TemplateConfigError(f"子条件值不能为空：{raw}")
    if any(not supports_no_resolve(rule_type) or param not in ("no-resolve", "src") for param in params[1:]):
        raise TemplateConfigError(f"子条件参数无效：{raw}")
    return f"({','.join([rule_type, *params])})"


def normalize_logic_rule_payload(rule_type: str, payload: str) -> str:
    inner = _unwrap_parens(payload)
    if inner is None:
        raise TemplateConfigError("逻辑规则内容需形如 ((类型,值),(类型,值))")
    parts = _split_top_level(inner)
    if not parts or any(not part for part in parts):
        raise TemplateConfigError("逻辑规则内容格式错误")
    if rule_type == "NOT" and len(parts) != 1:
        raise TemplateConfigError("NOT 规则只能包含 1 个子条件")
    return f"({','.join(_normalize_sub_rule(part) for part in parts)})"


def normalize_custom_rule_value(rule_type: str, value: str) -> str:
    text = value.strip()
    if not text:
        raise TemplateConfigError("规则值不能为空")
    if re.search(r"[\r\n\0]", text):
        raise TemplateConfigError("规则值不能包含换行或空字符")
    if not has_comma_payload(rule_type) and "," in text:
        raise TemplateConfigError("该类型的规则值不能包含逗号")
    return normalize_logic_rule_payload(rule_type, text) if rule_type in LOGIC_RULE_TYPES else text


def _slug(value: str) -> str:
    parts: list[str] = []
    pending = False
    for char in value.lower():
        if "a" <= char <= "z" or "0" <= char <= "9":
            if pending and parts:
                parts.append("-")
            parts.append(char)
            pending = False
        else:
            pending = True
    return "".join(parts) or "item"


def ensure_custom_rule_id(rule: Json, index: int = 0) -> Json:
    rid = rule["id"].strip() if isinstance(rule.get("id"), str) else ""
    if not rid:
        target = rule.get("target") or {}
        target_text = target if isinstance(target, str) else f"{target.get('kind')}:{target.get('id')}"
        rid = "-".join(
            ["custom-rule", _slug(rule["type"]), _slug(rule["value"])[:24], _slug(target_text)[:24], str(index + 1)]
        )
    return {**rule, "id": rid}


# ---- 字段解析 ----


def _required_string(value: Any, field: str, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise TemplateConfigError(f"{field} 必须是字符串")
    if not allow_empty and not value.strip():
        raise TemplateConfigError(f"{field} 不能为空")
    return value if allow_empty else value.strip()


def _rule_target(value: Any, field: str) -> Any:
    ref = normalize_target_ref(value)
    if ref:
        return ref
    if isinstance(value, str):
        return _required_string(value, field)
    raise TemplateConfigError(f"{field} 必须是字符串或有效代理组引用")


def _boolean(value: Any, field: str) -> bool:
    if not isinstance(value, bool):
        raise TemplateConfigError(f"{field} 必须是布尔值")
    return value


def _optional_boolean(value: Any, field: str) -> bool | None:
    return None if value is None else _boolean(value, field)


def _positive_int(value: Any, field: str) -> int:
    if not is_int(value) or value <= 0:
        raise TemplateConfigError(f"{field} 必须是正整数")
    return value


def _port(value: Any, field: str) -> int:
    port = _positive_int(value, field)
    if port > 65535:
        raise TemplateConfigError(f"{field} 必须在 1 到 65535 之间")
    return port


def _http_url(value: Any, field: str) -> str:
    text = _required_string(value, field)
    if not re.match(r"^https?://", text, re.IGNORECASE):
        raise TemplateConfigError(f"{field} 必须是 http(s) URL")
    return text


def _string_array(value: Any, field: str) -> list[str]:
    if not isinstance(value, list):
        raise TemplateConfigError(f"{field} 必须是数组")
    out: list[str] = []
    for item in value:
        if not isinstance(item, str):
            raise TemplateConfigError(f"{field} 只能包含字符串")
        text = item.strip()
        if text and text not in out:
            out.append(text)
    return out


def _module_ids(value: Any, field: str, required: bool) -> list[str]:
    if value is None and not required:
        return []
    ids = _string_array(value, field)
    if any(mid not in MODULE_BY_ID for mid in ids):
        raise TemplateConfigError(f"{field} 包含未知代理组")
    return ids


def _string_record(value: Any, field: str) -> dict[str, str]:
    if value is None:
        return {}
    if not is_record(value):
        raise TemplateConfigError(f"{field} 必须是对象")
    out: dict[str, str] = {}
    for key, raw in value.items():
        if not isinstance(raw, str):
            raise TemplateConfigError(f"{field} 的值必须是字符串")
        if str(key).strip() and raw.strip():
            out[str(key).strip()] = raw.strip()
    return out


def _group_type(value: Any, field: str) -> str:
    if value not in PROXY_GROUP_GROUP_TYPES:
        raise TemplateConfigError(f"{field} 无效")
    return value


def _strategy(value: Any, field: str) -> str | None:
    if value is None:
        return None
    if value not in LOAD_BALANCE_STRATEGIES:
        raise TemplateConfigError(f"{field} 无效")
    return value


def parse_custom_rules(value: Any) -> list[Json]:
    if not isinstance(value, list):
        raise TemplateConfigError("customRules 必须是数组")
    out: list[Json] = []
    for index, item in enumerate(value):
        if not is_record(item):
            raise TemplateConfigError("customRules 只能包含对象")
        rule_type = item.get("type")
        if not isinstance(rule_type, str) or rule_type not in CUSTOM_RULE_DEFINITIONS:
            raise TemplateConfigError("customRules 包含无效类型")
        raw_value = _required_string(item.get("value"), "customRules.value")
        try:
            rule_value = normalize_custom_rule_value(rule_type, raw_value)
        except TemplateConfigError as error:
            raise TemplateConfigError(f"customRules.value 无效：{error}") from error
        rule: Json = {
            "id": item.get("id") if isinstance(item.get("id"), str) else None,
            "type": rule_type,
            "value": rule_value,
        }
        rule["target"] = _rule_target(item.get("target"), "customRules.target")
        no_resolve = _optional_boolean(item.get("noResolve"), "customRules.noResolve")
        if no_resolve is not None:
            rule["noResolve"] = no_resolve and supports_no_resolve(rule_type)
        out.append(ensure_custom_rule_id(rule, index))
    validate_rule_ids_and_targets(out, [])
    return out


def _custom_groups(value: Any) -> list[Json]:
    if not isinstance(value, list):
        raise TemplateConfigError("customProxyGroups 必须是数组")
    out: list[Json] = []
    for item in value:
        if not is_record(item):
            raise TemplateConfigError("customProxyGroups 只能包含对象")
        group: Json = {
            "id": _required_string(item.get("id"), "customProxyGroups.id"),
            "name": _required_string(item.get("name"), "customProxyGroups.name"),
            "emoji": _required_string(item.get("emoji"), "customProxyGroups.emoji", allow_empty=True),
        }
        group_type = _group_type(item.get("groupType"), "customProxyGroups.groupType")
        strategy = _strategy(item.get("strategy"), "customProxyGroups.strategy")
        enabled = _optional_boolean(item.get("enabled"), "customProxyGroups.enabled")
        if item.get("memberSource") is not None and item["memberSource"] != "filtered-nodes":
            raise TemplateConfigError("customProxyGroups.memberSource 无效")
        if item.get("includeInGroupMembers") is not None and not isinstance(item["includeInGroupMembers"], bool):
            raise TemplateConfigError("customProxyGroups.includeInGroupMembers 必须是布尔值")
        if enabled is not None:
            group["enabled"] = enabled
        if isinstance(item.get("description"), str) and item["description"].strip():
            group["description"] = item["description"].strip()
        if item.get("memberSource") == "filtered-nodes":
            group["memberSource"] = "filtered-nodes"
        if isinstance(item.get("includeInGroupMembers"), bool):
            group["includeInGroupMembers"] = item["includeInGroupMembers"]
        group["groupType"] = group_type
        if group_type == "load-balance":
            group["strategy"] = strategy or DEFAULT_LOAD_BALANCE_STRATEGY
        group["advanced"] = normalize_advanced_config(item.get("advanced"))
        out.append(group)
    return out


def _proxy_group_advanced(value: Any) -> Json:
    if value is None:
        return {}
    if not is_record(value):
        raise TemplateConfigError("proxyGroupAdvanced 必须是对象")
    out: Json = {}
    for module_id, raw in value.items():
        mid = str(module_id).strip()
        if mid not in MODULE_BY_ID:
            raise TemplateConfigError("proxyGroupAdvanced 包含未知代理组")
        out[mid] = normalize_advanced_config(raw)
    return out


def _check_custom_rule_sets(value: Any) -> None:
    if value is None:
        return
    if not isinstance(value, list):
        raise TemplateConfigError("customRuleSets 必须是数组")
    for item in value:
        if not is_record(item):
            raise TemplateConfigError("customRuleSets 只能包含对象")
        _required_string(item.get("id"), "customRuleSets.id")
        _required_string(item.get("name"), "customRuleSets.name")
        if not is_valid_format_behavior(item.get("format"), item.get("behavior")):
            raise TemplateConfigError("customRuleSets.format 或 behavior 无效")
        path = normalize_rule_set_path(_required_string(item.get("path"), "customRuleSets.path"))
        if not is_valid_rule_set_path_or_url(path):
            raise TemplateConfigError("customRuleSets.path 无效")
        _rule_target(item.get("target"), "customRuleSets.target")
        _optional_boolean(item.get("noResolve"), "customRuleSets.noResolve")


def _check_builtin_rule_edits(value: Any) -> None:
    if value is None:
        return
    if not is_record(value):
        raise TemplateConfigError("builtinRuleEdits 必须是对象")
    for raw_key, edit in value.items():
        if str(raw_key).strip() not in PRESET_MODULE_RULE_KEY_SET:
            raise TemplateConfigError("builtinRuleEdits 包含未知内置规则")
        if not is_record(edit):
            raise TemplateConfigError("builtinRuleEdits 的值必须是对象")
        if "target" in edit:
            _rule_target(edit["target"], "builtinRuleEdits.target")
        if "enabled" in edit and edit["enabled"] is not False:
            raise TemplateConfigError("builtinRuleEdits.enabled 只能是 false")


def parse_dialer_groups(value: Any) -> list[Json]:
    if not isinstance(value, list):
        raise TemplateConfigError("dialerProxyGroups 必须是数组")
    out: list[Json] = []
    for item in value:
        if not is_record(item):
            raise TemplateConfigError("dialerProxyGroups 只能包含对象")
        group: Json = {
            "id": _required_string(item.get("id"), "dialerProxyGroups.id"),
            "name": _required_string(item.get("name"), "dialerProxyGroups.name"),
        }
        group_type = _group_type(item.get("type"), "dialerProxyGroups.type")
        strategy = _strategy(item.get("strategy"), "dialerProxyGroups.strategy")
        group["type"] = group_type
        if group_type == "load-balance":
            group["strategy"] = strategy or DEFAULT_LOAD_BALANCE_STRATEGY
        group["relayNodes"] = _string_array(item.get("relayNodes"), "dialerProxyGroups.relayNodes")
        group["targetNodes"] = _string_array(item.get("targetNodes"), "dialerProxyGroups.targetNodes")
        if item.get("testUrl") is not None:
            group["testUrl"] = _http_url(item["testUrl"], "dialerProxyGroups.testUrl")
        enabled = _optional_boolean(item.get("enabled"), "dialerProxyGroups.enabled")
        if enabled is not None:
            group["enabled"] = enabled
        out.append(group)
    return out


def validate_template_config(value: Any) -> Json:
    """校验并返回规范化后的模板配置；失败抛出 TemplateConfigError。"""
    if not is_record(value):
        raise TemplateConfigError("模板配置必须是对象")
    if value.get("schema") != TEMPLATE_CONFIG_SCHEMA:
        raise TemplateConfigError("模板配置 schema 无效")
    for field in REMOVED_TEMPLATE_FIELDS:
        if field in value:
            raise TemplateConfigError(f"模板配置包含已移除字段: {field}")
    if isinstance(value.get("customProxyGroups"), list):
        for index, group in enumerate(value["customProxyGroups"]):
            if is_record(group) and "rules" in group:
                raise TemplateConfigError(f"模板配置包含已移除字段: customProxyGroups[{index}].rules")
    template = value.get("template")
    if template not in TEMPLATE_TYPES:
        raise TemplateConfigError("模板类型无效")

    enabled = _module_ids(value.get("enabledProxyGroups"), "enabledProxyGroups", required=True)
    if not enabled:
        raise TemplateConfigError("至少需要一个代理组")
    hidden = _module_ids(value.get("hiddenProxyGroups"), "hiddenProxyGroups", required=False)
    hidden_set = set(hidden)
    if all(mid in hidden_set for mid in enabled):
        raise TemplateConfigError("至少需要一个可见代理组")

    custom_groups = _custom_groups(value.get("customProxyGroups"))
    advanced = _proxy_group_advanced(value.get("proxyGroupAdvanced"))
    advanced_mode = _optional_boolean(value.get("proxyGroupAdvancedModeEnabled"), "proxyGroupAdvancedModeEnabled")
    _check_custom_rule_sets(value.get("customRuleSets"))
    _check_builtin_rule_edits(value.get("builtinRuleEdits"))
    rule_model = normalize_rule_model(value)
    visible = [mid for mid in enabled if mid not in hidden_set]
    if value.get("builtinRuleEdits") is None:
        rule_model["builtinRuleEdits"] = default_builtin_rule_edits(template, visible)
    custom_rules = parse_custom_rules(value.get("customRules"))
    dialer_groups = parse_dialer_groups(value.get("dialerProxyGroups"))
    overrides = _string_record(value.get("proxyGroupNameOverrides"), "proxyGroupNameOverrides")
    rule_order = None if value.get("ruleOrder") is None else _string_array(value["ruleOrder"], "ruleOrder")
    dns_yaml = _required_string(value.get("dnsYaml"), "dnsYaml", allow_empty=True)
    mixed_port = _port(value.get("mixedPort"), "mixedPort")
    allow_lan = _boolean(value.get("allowLan"), "allowLan")
    test_url = _http_url(value.get("testUrl"), "testUrl")
    test_interval = _positive_int(value.get("testInterval"), "testInterval")
    shared = _optional_boolean(value.get("sharedHealthChecks"), "sharedHealthChecks")
    base_url = _http_url(value.get("ruleProviderBaseUrl"), "ruleProviderBaseUrl")
    cn_ip_no_resolve = _optional_boolean(value.get("cnIpNoResolve"), "cnIpNoResolve")
    experimental_cn = _optional_boolean(value.get("experimentalCnUseCnRuleSet"), "experimentalCnUseCnRuleSet")

    normalized_order = normalize_persisted_rule_order(
        {
            "enabledModules": visible,
            "customRules": custom_rules,
            "customProxyGroups": custom_groups,
            "customRuleSets": rule_model["customRuleSets"],
            "builtinRuleEdits": rule_model["builtinRuleEdits"],
            "proxyGroupNameOverrides": overrides,
            "experimentalCnUseCnRuleSet": experimental_cn,
            "cnIpNoResolve": cn_ip_no_resolve,
            "ruleOrder": rule_order,
        }
    )
    config: Json = {
        "schema": TEMPLATE_CONFIG_SCHEMA,
        "template": template,
        "enabledProxyGroups": enabled,
        "hiddenProxyGroups": hidden,
        "customProxyGroups": custom_groups,
        "proxyGroupAdvanced": advanced,
        "proxyGroupAdvancedModeEnabled": resolve_advanced_mode_enabled(
            {
                "proxyGroupAdvancedModeEnabled": advanced_mode,
                "customProxyGroups": custom_groups,
                "proxyGroupAdvanced": advanced,
            }
        ),
        "customRuleSets": rule_model["customRuleSets"],
        "builtinRuleEdits": rule_model["builtinRuleEdits"],
        "customRules": custom_rules,
        "ruleOrder": normalized_order,
    }
    if cn_ip_no_resolve is not None:
        config["cnIpNoResolve"] = cn_ip_no_resolve
    if experimental_cn is not None:
        config["experimentalCnUseCnRuleSet"] = experimental_cn
    config.update(
        {
            "dialerProxyGroups": dialer_groups,
            "proxyGroupNameOverrides": overrides,
            "dnsYaml": dns_yaml,
            "mixedPort": mixed_port,
            "allowLan": allow_lan,
            "testUrl": test_url,
            "testInterval": test_interval,
            "sharedHealthChecks": bool(shared),
            "ruleProviderBaseUrl": base_url,
        }
    )
    return config
