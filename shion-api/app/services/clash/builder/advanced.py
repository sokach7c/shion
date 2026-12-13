"""分流组高级模式：按来源 / 地区 / 正则筛选成员，额外成员、排除与排序。"""

from __future__ import annotations

from typing import Any

from app.common.regex import compile_user_regex, regex_test
from app.common.urls import http_url
from app.parsers.util import Json, is_record, trimmed, unique_strings
from app.services.clash.builder.names import (
    DEFAULT_LOAD_BALANCE_STRATEGY,
    LOAD_BALANCE_STRATEGIES,
    PROXY_GROUP_GROUP_TYPES,
    get_node_source_ids,
    member_key,
)

REGION_PRESETS: list[Json] = [
    {
        "id": "us",
        "label": "美国",
        "emoji": "🇺🇸",
        "keywords": ["美国", "US", "USA", "United States", "洛杉矶", "纽约", "西雅图"],
    },
    {"id": "hk", "label": "香港", "emoji": "🇭🇰", "keywords": ["香港", "HK", "Hong Kong", "港"]},
    {"id": "jp", "label": "日本", "emoji": "🇯🇵", "keywords": ["日本", "JP", "Japan", "东京", "大阪"]},
    {"id": "sg", "label": "新加坡", "emoji": "🇸🇬", "keywords": ["新加坡", "SG", "Singapore", "狮城"]},
    {"id": "tw", "label": "台湾", "emoji": "🇹🇼", "keywords": ["台湾", "TW", "Taiwan", "台北"]},
    {"id": "kr", "label": "韩国", "emoji": "🇰🇷", "keywords": ["韩国", "KR", "Korea", "首尔"]},
    {"id": "uk", "label": "英国", "emoji": "🇬🇧", "keywords": ["英国", "UK", "United Kingdom", "London", "伦敦"]},
    {"id": "de", "label": "德国", "emoji": "🇩🇪", "keywords": ["德国", "DE", "Germany", "Frankfurt", "法兰克福"]},
    {"id": "fr", "label": "法国", "emoji": "🇫🇷", "keywords": ["法国", "FR", "France", "Paris", "巴黎"]},
    {"id": "ca", "label": "加拿大", "emoji": "🇨🇦", "keywords": ["加拿大", "CA", "Canada", "Toronto", "多伦多"]},
    {"id": "au", "label": "澳大利亚", "emoji": "🇦🇺", "keywords": ["澳大利亚", "AU", "Australia", "Sydney", "悉尼"]},
    {"id": "other", "label": "其他", "emoji": "🌐", "keywords": []},
]
_REGION_IDS = {preset["id"] for preset in REGION_PRESETS}


def _matches_preset(name: str, preset: Json) -> bool:
    return any(keyword.lower() in name for keyword in preset["keywords"])


def matches_region(node_name: str, regions: list[str]) -> bool:
    if not regions:
        return True
    name = node_name.lower()
    for region in regions:
        if region == "other":
            continue
        preset = next((p for p in REGION_PRESETS if p["id"] == region), None)
        if preset and _matches_preset(name, preset):
            return True
    if "other" in regions:
        return not any(_matches_preset(name, p) for p in REGION_PRESETS if p["id"] != "other")
    return False


def _normalize_regions(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value:
        key = item.strip().lower() if isinstance(item, str) else ""
        if key in _REGION_IDS and key not in out:
            out.append(key)
    return out


def normalize_member_ref(value: Any) -> Json | None:
    if not is_record(value):
        return None
    kind = value.get("kind")
    if kind in ("direct", "reject"):
        return {"kind": kind}
    if kind == "node" and trimmed(value.get("name")):
        return {"kind": "node", "name": value["name"].strip()}
    if kind in ("module", "custom") and trimmed(value.get("id")):
        return {"kind": kind, "id": value["id"].strip()}
    return None


def _normalize_member_list(value: Any) -> list[Json]:
    if not isinstance(value, list):
        return []
    out: list[Json] = []
    seen: set[str] = set()
    for item in value:
        ref = normalize_member_ref(item)
        if ref is None or member_key(ref) in seen:
            continue
        seen.add(member_key(ref))
        out.append(ref)
    return out


def normalize_group_test_url(value: Any) -> str | None:
    text = trimmed(value)
    try:
        return http_url(text, allow_fragment=True) or None
    except ValueError:
        return None


def normalize_advanced_config(value: Any) -> Json:
    if not is_record(value):
        return {}
    group_type = value.get("groupType") if value.get("groupType") in PROXY_GROUP_GROUP_TYPES else None
    strategy = None
    if group_type == "load-balance":
        strategy = (
            value.get("strategy") if value.get("strategy") in LOAD_BALANCE_STRATEGIES else DEFAULT_LOAD_BALANCE_STRATEGY
        )
    result: Json = {}
    if test_url := normalize_group_test_url(value.get("testUrl")):
        result["testUrl"] = test_url
    if source_ids := unique_strings(value.get("sourceIds")):
        result["sourceIds"] = source_ids
    if regions := _normalize_regions(value.get("regions")):
        result["regions"] = regions
    if include := trimmed(value.get("includeRegex")):
        result["includeRegex"] = include
    if exclude := trimmed(value.get("excludeRegex")):
        result["excludeRegex"] = exclude
    if group_type:
        result["groupType"] = group_type
    if strategy:
        result["strategy"] = strategy
    for key in ("extraMembers", "excludedMembers", "memberOrder"):
        if members := _normalize_member_list(value.get(key)):
            result[key] = members
    return result


def _member(ref: Json, name: str) -> Json:
    return {"ref": ref, "key": member_key(ref), "name": name, "kind": ref["kind"]}


def resolve_proxy_group_members(
    default_names: list[str],
    nodes: list[Json],
    available_names: list[str] | None = None,
    module_names: dict[str, str] | None = None,
    custom_groups: list[Json] | None = None,
    advanced: Any = None,
    self_ref: Json | None = None,
) -> Json:
    """返回 {included, excluded, proxyNames}，与前端成员编辑器共用。"""
    config = normalize_advanced_config(advanced)
    module_names = module_names or {}
    node_by_name = {node.get("name"): node for node in nodes}
    module_name_to_id = {name.strip(): mid for mid, name in module_names.items() if mid and name.strip()}
    custom_name_to_id: dict[str, str] = {}
    custom_by_id: dict[str, Json] = {}
    for group in custom_groups or []:
        if group.get("enabled") is False:
            continue
        name = trimmed(group.get("name"))
        if group.get("id") and name:
            custom_name_to_id[name] = group["id"]
            custom_by_id[group["id"]] = group
    self_key = f"{self_ref['kind']}:{self_ref['id']}" if self_ref else None

    def from_name(raw: str) -> Json | None:
        name = raw.strip()
        if not name:
            return None
        if name == "DIRECT":
            return _member({"kind": "direct"}, name)
        if name == "REJECT":
            return _member({"kind": "reject"}, name)
        if name in node_by_name:
            return _member({"kind": "node", "name": name}, name)
        if name in module_name_to_id:
            return _member({"kind": "module", "id": module_name_to_id[name]}, name)
        if name in custom_name_to_id:
            return _member({"kind": "custom", "id": custom_name_to_id[name]}, name)
        return None

    def from_ref(ref: Json) -> Json | None:
        kind = ref["kind"]
        if kind == "direct":
            return _member(ref, "DIRECT")
        if kind == "reject":
            return _member(ref, "REJECT")
        if kind == "node":
            name = trimmed(ref["name"])
            return _member({"kind": "node", "name": name}, name) if name in node_by_name else None
        if kind == "module":
            name = trimmed(module_names.get(ref["id"]))
            return _member(ref, name) if name else None
        name = trimmed((custom_by_id.get(ref["id"]) or {}).get("name"))
        return _member(ref, name) if name else None

    def from_names(names: list[str]) -> list[Json]:
        out: list[Json] = []
        seen: set[str] = set()
        for raw in names or []:
            if not isinstance(raw, str):
                continue
            member = from_name(raw)
            if member is None or member["key"] in seen or member["key"] == self_key:
                continue
            seen.add(member["key"])
            out.append(member)
        return out

    defaults = from_names(default_names)
    available = from_names(available_names if available_names is not None else default_names)
    available_by_key = {member["key"]: member for member in available}
    candidates = {member["key"]: member for member in defaults}
    for ref in config.get("extraMembers", []):
        member = available_by_key.get(member_key(ref)) or from_ref(ref)
        if member is None or member["key"] == self_key:
            raise ValueError(f"分组「{(self_ref or {}).get('name')}」引用不存在或指向自身：{member_key(ref)}")
        if member["key"] in candidates:
            continue
        candidates[member["key"]] = member

    extra_keys = {member_key(ref) for ref in config.get("extraMembers", [])}
    excluded_keys = {member_key(ref) for ref in config.get("excludedMembers", [])}
    source_ids = set(config.get("sourceIds", []))
    regions = config.get("regions", [])
    include_re = compile_user_regex(config.get("includeRegex"))
    exclude_re = compile_user_regex(config.get("excludeRegex"))

    def passes(member: Json) -> bool:
        if member["kind"] != "node":
            return True
        name = member["ref"]["name"]
        node = node_by_name.get(name)
        if node is None:
            return False
        if source_ids and not any(sid in source_ids for sid in get_node_source_ids(node)):
            return False
        if not matches_region(name, regions):
            return False
        if include_re and not regex_test(include_re, name):
            return False
        return not (exclude_re and regex_test(exclude_re, name))

    included_base = [
        member
        for member in candidates.values()
        if member["key"] not in excluded_keys and (member["key"] in extra_keys or passes(member))
    ]
    by_key = {member["key"]: member for member in included_base}
    ordered: list[Json] = []
    used: set[str] = set()
    for ref in config.get("memberOrder", []):
        key = member_key(ref)
        if key in by_key and key not in used:
            used.add(key)
            ordered.append(by_key[key])
    for member in included_base:
        if member["key"] not in used:
            used.add(member["key"])
            ordered.append(member)

    included_keys = {member["key"] for member in ordered}
    excluded_source = available if available else list(candidates.values())
    return {
        "included": ordered,
        "excluded": [member for member in excluded_source if member["key"] not in included_keys],
        "proxyNames": [member["name"] for member in ordered],
    }


def resolve_advanced_mode_enabled(source: Json) -> bool:
    value = source.get("proxyGroupAdvancedModeEnabled")
    if isinstance(value, bool):
        return value
    return bool(source.get("customProxyGroups")) or bool(
        is_record(source.get("proxyGroupAdvanced")) and source["proxyGroupAdvanced"]
    )
