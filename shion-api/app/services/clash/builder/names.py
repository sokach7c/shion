"""分流代理组模块定义、名称解析与目标引用。"""

from __future__ import annotations

import re
from typing import Any

from app.parsers.util import Json, is_record, trimmed
from app.services.clash.common import load_data

PROXY_GROUP_MODULES: list[Json] = load_data("proxy_group_modules.json")
MODULE_BY_ID: dict[str, Json] = {module["id"]: module for module in PROXY_GROUP_MODULES}

CATEGORY_INFO: dict[str, Json] = {
    "core": {"name": "核心组", "order": 0},
    "service": {"name": "常用服务", "order": 1},
    "social": {"name": "社交通讯", "order": 2},
    "media": {"name": "流媒体", "order": 3},
    "game": {"name": "游戏平台", "order": 4},
    "tech": {"name": "技术服务", "order": 5},
    "finance": {"name": "金融服务", "order": 6},
    "other": {"name": "其他", "order": 7},
    "custom": {"name": "自定义分组", "order": 8},
}

PROXY_GROUP_GROUP_TYPES = ("select", "url-test", "fallback", "load-balance", "direct-first", "reject-first")
LOAD_BALANCE_STRATEGIES = ("consistent-hashing", "round-robin", "sticky-sessions")
DEFAULT_LOAD_BALANCE_STRATEGY = "consistent-hashing"

# ---- 名称 ----

_EMOJI_PREFIX_TEXT_RE = re.compile(r"[A-Za-z0-9一-鿿]")


def split_leading_emoji(raw: Any) -> Json:
    name = raw.strip() if isinstance(raw, str) else ""
    separator = next((i for i, char in enumerate(name) if not char.strip()), -1)
    if separator <= 0:
        return {"emoji": "", "label": name, "hasEmojiPrefix": False}
    first, rest = name[:separator], name[separator:].strip()
    if not rest or _EMOJI_PREFIX_TEXT_RE.search(first):
        return {"emoji": "", "label": name, "hasEmojiPrefix": False}
    return {"emoji": first, "label": rest, "hasEmojiPrefix": True}


def resolve_module_display_name(module: Json, override: Any = None) -> str:
    raw = trimmed(override)
    if not raw:
        return module["name"]
    if split_leading_emoji(raw)["hasEmojiPrefix"]:
        return raw
    return f"{module['emoji']} {raw}".strip()


def resolve_module_name(module_id: str, overrides: dict[str, str] | None = None) -> str:
    module = MODULE_BY_ID.get(module_id)
    if module is None:
        return module_id
    return resolve_module_display_name(module, (overrides or {}).get(module_id))


def build_module_name_map(overrides: dict[str, str] | None = None) -> dict[str, str]:
    return {module["id"]: resolve_module_name(module["id"], overrides) for module in PROXY_GROUP_MODULES}


# ---- 目标引用 {kind: module|custom, id} ----


def is_target_ref(value: Any) -> bool:
    return is_record(value) and value.get("kind") in ("module", "custom") and bool(trimmed(value.get("id")))


def normalize_target_ref(value: Any) -> Json | None:
    if not is_target_ref(value):
        return None
    return {"kind": value["kind"], "id": value["id"].strip()}


def parse_target_value(value: str) -> Json | None:
    text = value.strip()
    for kind in ("module", "custom"):
        prefix = f"{kind}:"
        if text.startswith(prefix):
            target_id = text[len(prefix) :].strip()
            return {"kind": kind, "id": target_id} if target_id else None
    return None


def normalize_rule_target(
    target: Any,
    module_names: dict[str, str],
    custom_groups: list[Json] | None = None,
    literal_names: list[str] | None = None,
) -> str | Json | None:
    if not isinstance(target, str):
        return normalize_target_ref(target)
    name = target.strip()
    if not name:
        return None
    ref = parse_target_value(name)
    if ref is None:
        return name
    # 已存在的同名组优先于 "module:xx" 这种引用写法
    if (
        any(value.strip() == name for value in module_names.values())
        or any(trimmed(group.get("name")) == name for group in custom_groups or [])
        or any(value.strip() == name for value in literal_names or [])
    ):
        return name
    return ref


def is_disabled_custom_group_target(target: Any, module_names: dict[str, str], custom_groups: list[Json]) -> bool:
    disabled = [group for group in custom_groups or [] if group.get("enabled") is False]
    if not disabled:
        return False
    normalized = normalize_rule_target(target, module_names, custom_groups)
    if isinstance(normalized, str):
        return any(trimmed(group.get("name")) == normalized for group in disabled)
    return bool(
        normalized and normalized["kind"] == "custom" and any(group.get("id") == normalized["id"] for group in disabled)
    )


def target_key(target: Json) -> str:
    return f"{target['kind']}:{target['id']}"


def member_key(member: Json) -> str:
    kind = member["kind"]
    if kind == "node":
        return f"node:{member['name']}"
    if kind in ("module", "custom"):
        return f"{kind}:{member['id']}"
    return "direct:DIRECT" if kind == "direct" else "reject:REJECT"


def resolve_target_name(
    target: Any,
    module_names: dict[str, str],
    custom_groups: list[Json] | None = None,
    literal_names: list[str] | None = None,
    fallback: str = "",
) -> str:
    normalized = normalize_rule_target(target, module_names, custom_groups, literal_names)
    if not normalized:
        return fallback
    if isinstance(normalized, str):
        return normalized
    if normalized["kind"] == "module":
        return trimmed(module_names.get(normalized["id"])) or fallback
    custom = next((group for group in custom_groups or [] if group.get("id") == normalized["id"]), None)
    return trimmed(custom.get("name") if custom else None) or fallback


# ---- 节点来源标记 ----

ORIGIN_NAME_KEY = "_originName"
SOURCE_IDS_KEY = "_sourceIds"


def make_unique_name(base_name: str, used: set[str]) -> str:
    base = base_name.strip() or "未命名节点"
    if base not in used:
        return base
    index = 2
    while f"{base} ({index})" in used:
        index += 1
    return f"{base} ({index})"


def get_node_origin_name(node: Json) -> str:
    origin = node.get(ORIGIN_NAME_KEY)
    return origin if isinstance(origin, str) and origin.strip() else node.get("name", "")


def get_node_source_ids(node: Json) -> list[str]:
    raw = node.get(SOURCE_IDS_KEY)
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        if isinstance(item, str) and item.strip() and item.strip() not in out:
            out.append(item.strip())
    return out


def keep_only_valid_node_source_ids(node: Json, valid: set[str]) -> Json | None:
    ids = get_node_source_ids(node)
    if not ids:
        return node
    kept = [sid for sid in ids if sid in valid]
    if not kept:
        return None
    return node if len(kept) == len(ids) else {**node, SOURCE_IDS_KEY: kept}
