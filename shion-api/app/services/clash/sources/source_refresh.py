"""订阅源刷新：节点名模板、新旧节点合并（保留用户改名/删除）、改名后的引用修正。"""

from __future__ import annotations

from typing import Any

from app.parsers.canonical import node_content_key
from app.parsers.util import Json, is_record, trimmed
from app.services.clash.builder.defaults import default_user_config, normalize_template_type
from app.services.clash.builder.generator import valid_dialer_relay_group_names
from app.services.clash.builder.names import (
    ORIGIN_NAME_KEY,
    SOURCE_IDS_KEY,
    get_node_origin_name,
    get_node_source_ids,
    make_unique_name,
)
from app.services.clash.builder.subscription_config import IMPORTED_NODE_CONTROL_FIELDS

DEFAULT_NODE_NAME_TEMPLATE = "[{tag}]{name}"

_KEY_LEVELS: tuple[tuple[str, ...], ...] = (
    (),
    ("server",),
    ("server", "port"),
    ("server", "port", "sni", "servername"),
)


def format_node_name(origin_name: str, tag: Any = None, template: Any = None) -> str:
    origin = origin_name.strip()
    if not origin:
        return ""
    tag_text = tag.strip() if isinstance(tag, str) else ""
    if not tag_text:
        return origin
    pattern = (template.strip() if isinstance(template, str) else "") or DEFAULT_NODE_NAME_TEMPLATE
    return pattern.replace("{tag}", tag_text).replace("{name}", origin).strip() or origin


def _optional(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def normalize_origin(node: Json) -> Json:
    origin = get_node_origin_name(node)
    return node if node.get(ORIGIN_NAME_KEY) == origin else {**node, ORIGIN_NAME_KEY: origin}


def without_source_ids(node: Json, removed: set[str]) -> Json | None:
    ids = get_node_source_ids(node)
    if not ids:
        return node
    kept = [sid for sid in ids if sid not in removed]
    if len(kept) == len(ids):
        return node
    return {**node, SOURCE_IDS_KEY: kept} if kept else None


def scoped_identity_key(scope: str, node: Json) -> str:
    return f"{scope.strip()}\0{node_content_key(node)}"


def prepare_source_nodes(nodes: list[Json], tag: Any = None, template: Any = None) -> list[Json]:
    """去掉导入节点的控制字段，记录原始名并按模板生成显示名。"""
    out = []
    for node in nodes:
        clean = {k: v for k, v in node.items() if k not in IMPORTED_NODE_CONTROL_FIELDS}
        origin = get_node_origin_name(clean).strip()
        out.append(
            {
                **clean,
                "name": format_node_name(origin, _optional(tag), _optional(template)) or origin,
                ORIGIN_NAME_KEY: origin,
            }
        )
    return out


def detach_source_nodes(state_nodes: list[Json], source_id: str) -> list[Json]:
    removed = {source_id}
    return [node for node in (without_source_ids(raw, removed) for raw in state_nodes) if node]


def merge_source_nodes(
    state_nodes: list[Json],
    parsed_nodes: list[Json],
    deleted_node_names: list[str],
    *,
    source_id: str,
    last_tag: Any = None,
    last_template: Any = None,
    treat_as_new_source: bool = False,
    smart_matching: bool = True,
    deleted_nodes: list[Json] | None = None,
) -> tuple[list[Json], dict[str, str]]:
    """把某个源刷新出的节点合并进已保存节点，返回 (nodes, rename_map)。"""
    last_tag = _optional(last_tag)
    last_template = _optional(last_template)

    def origin_of(node: Json) -> str:
        return get_node_origin_name(node).strip() or node.get("name", "")

    def key_of(node: Json) -> str:
        return scoped_identity_key(origin_of(node), node)

    deleted = {name.strip() for name in deleted_node_names if isinstance(name, str) and name.strip()}
    deleted_keys: set[str] = set()
    for item in deleted_nodes or []:
        if not is_record(item) or not is_record(item.get("node")):
            continue
        node = normalize_origin(item["node"])
        origin = _optional(item.get("originName")) or get_node_origin_name(node).strip() or node.get("name")
        if origin:
            deleted_keys.add(scoped_identity_key(origin, node))

    fresh_counts: dict[str, int] = {}
    normalized_parsed = [normalize_origin(raw) for raw in parsed_nodes]
    for node in normalized_parsed:
        origin = origin_of(node)
        if origin:
            fresh_counts[origin] = fresh_counts.get(origin, 0) + 1

    def is_deleted(node: Json, origin: str, display: Any) -> bool:
        origin = (origin or "").strip()
        if not origin:
            return False
        if scoped_identity_key(origin, node) in deleted_keys:
            return True
        # 旧的按名删除标记只是粗粒度的；同名节点有多个时不能一次全部隐藏
        if fresh_counts.get(origin, 0) > 1:
            return False
        if origin in deleted:
            return True
        display_name = display.strip() if isinstance(display, str) else ""
        if display_name and display_name in deleted:
            return True
        previous = format_node_name(origin, last_tag, last_template)
        return bool(previous and previous in deleted)

    fresh_ordered: list[Json] = []
    fresh_seen: set[str] = set()
    fresh_by_origin: dict[str, list[Json]] = {}
    level_maps: list[dict[str, str | None]] = [{} for _ in _KEY_LEVELS]

    def merge_unique(mapping: dict[str, str | None], key: str, value: str) -> None:
        if key not in mapping:
            mapping[key] = value
        elif mapping[key] not in (value, None):
            mapping[key] = None

    for node in normalized_parsed:
        origin = origin_of(node)
        if not origin or is_deleted(node, origin, node.get("name")):
            continue
        key = key_of(node)
        if key in fresh_seen:
            continue
        fresh_seen.add(key)
        fresh_ordered.append(node)
        fresh_by_origin.setdefault(origin, []).append(node)
        for mapping, ignore in zip(level_maps, _KEY_LEVELS, strict=True):
            merge_unique(mapping, node_content_key(node, ignore), origin)

    def infer_origin(node: Json) -> str | None:
        if not smart_matching:
            return None
        for mapping, ignore in zip(level_maps, _KEY_LEVELS, strict=True):
            value = mapping.get(node_content_key(node, ignore))
            if isinstance(value, str) and value.strip():
                inferred = value.strip()
                return inferred if inferred in fresh_by_origin else None
        return None

    def is_user_renamed(name: str, origin: str) -> bool:
        return False if treat_as_new_source else name != format_node_name(origin, last_tag, last_template)

    def explicit_origin(node: Json) -> str:
        raw = node.get(ORIGIN_NAME_KEY)
        return raw.strip() if isinstance(raw, str) else ""

    def resolve_origin(node: Json, allow_display_fallback: bool) -> str | None:
        origin_raw = explicit_origin(node)
        inferred = infer_origin(node)
        if origin_raw and origin_raw in fresh_by_origin:
            return origin_raw
        if inferred:
            return inferred
        candidate = (node.get("name") or "").strip()
        if allow_display_fallback and candidate in fresh_by_origin:
            if any(origin_of(item) == candidate and item.get("type") == node.get("type") for item in fresh_ordered):
                return candidate
        return origin_raw or None

    def next_source_ids(existing: list[str]) -> list[str]:
        out: list[str] = []
        for raw in [*existing, source_id]:
            sid = (raw or "").strip()
            if sid and sid not in out:
                out.append(sid)
        return out

    def merge_with_fresh(stored: Json, fresh: Json, origin: str, desired: str, extra_ids: list[str]) -> Json:
        preserved = {
            k: v for k, v in stored.items() if k.startswith("_") and k not in (ORIGIN_NAME_KEY, SOURCE_IDS_KEY)
        }
        return {
            **fresh,
            **preserved,
            "name": desired,
            ORIGIN_NAME_KEY: origin,
            SOURCE_IDS_KEY: next_source_ids(extra_ids),
        }

    consumed: set[str] = set()
    origin_consumed: dict[str, int] = {}

    def take_fresh(origin: str) -> Json | None:
        items = fresh_by_origin.get(origin) or []
        index = origin_consumed.get(origin, 0)
        if index >= len(items):
            return None
        origin_consumed[origin] = index + 1
        consumed.add(key_of(items[index]))
        return items[index]

    removed = {source_id}
    planned: list[tuple[Json, str | None, bool]] = []
    had_existing = False

    for raw in state_nodes:
        if not get_node_source_ids(raw):
            planned.append((raw, raw.get("name"), True))
            continue
        has_explicit = bool(explicit_origin(raw))
        node = normalize_origin(raw)
        ids = get_node_source_ids(node)
        allow_fallback = smart_matching or not has_explicit

        if source_id in ids:
            had_existing = True
            previous_origin = origin_of(node)
            origin = resolve_origin(node, allow_fallback) or previous_origin
            fresh = take_fresh(origin) if origin else None
            base = without_source_ids(node, removed)
            if not fresh:
                if base:
                    planned.append((base, base.get("name"), True))
                continue
            if base and key_of(node) != key_of(fresh):
                planned.append((base, base.get("name"), True))
                consumed.discard(key_of(fresh))
                continue
            keep_name = is_user_renamed(node.get("name", ""), previous_origin) if previous_origin else False
            extra = get_node_source_ids(base) if base else [sid for sid in ids if sid != source_id]
            merged = merge_with_fresh(
                node, fresh, origin or origin_of(fresh), node["name"] if keep_name else fresh["name"], extra
            )
            planned.append((merged, node.get("name"), keep_name))
            continue

        planned.append((node, node.get("name"), True))

    base_index = {key_of(node): idx for idx, (node, _, _) in enumerate(planned) if get_node_source_ids(node)}
    new_nodes: list[Json] = []
    for node in fresh_ordered:
        key = key_of(node)
        if key in consumed:
            continue
        existing_index = base_index.get(key) if smart_matching else None
        if existing_index is not None:
            existing, old_name, fixed = planned[existing_index]
            merged = merge_with_fresh(
                existing, node, origin_of(node), existing.get("name", ""), get_node_source_ids(existing)
            )
            planned[existing_index] = (merged, old_name, fixed)
            continue
        new_nodes.append({**node, ORIGIN_NAME_KEY: origin_of(node), SOURCE_IDS_KEY: [source_id]})

    insertion = len(planned)
    if had_existing:
        for idx in range(len(planned) - 1, -1, -1):
            if source_id in get_node_source_ids(planned[idx][0]):
                insertion = idx + 1
                break
    combined = [*planned[:insertion], *((node, None, False) for node in new_nodes), *planned[insertion:]]

    rename_map: dict[str, str] = {}
    if smart_matching:
        by_identity: dict[str, Json] = {}
        distinct = []
        for node, old_name, fixed in combined:
            ids = get_node_source_ids(node)
            if ids:
                key = key_of(node)
                if existing := by_identity.get(key):
                    existing[SOURCE_IDS_KEY] = list(dict.fromkeys([*get_node_source_ids(existing), *ids]))
                    if old_name and old_name != existing["name"]:
                        rename_map[old_name] = existing["name"]
                    continue
                node = dict(node)
                by_identity[key] = node
            distinct.append((node, old_name, fixed))
        combined = distinct
    used = {node["name"] for node, _, _ in combined if not get_node_source_ids(node)}
    result = [node for node, _, _ in combined]
    # 先给固定名（用户改名/未变化）占位，再给自动名分配唯一名
    for fixed_pass in (True, False):
        for idx, (node, old_name, fixed) in enumerate(combined):
            if fixed != fixed_pass or not get_node_source_ids(node):
                continue
            final = make_unique_name(node.get("name") or "", used)
            used.add(final)
            if node.get("name") != final:
                result[idx] = {**node, "name": final}
            if old_name and final != old_name:
                rename_map[old_name] = final
    return result, rename_map


# ---- 改名后的引用修正 ----


def _rename_map(value: Any) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw_from, raw_to in (value or {}).items():
        source, target = str(raw_from).strip(), str(raw_to).strip()
        if source and target and source != target:
            out[source] = target
    return out


def _resolve_rename(name: str, mapping: dict[str, str]) -> str:
    current, visited = name, set()
    while current not in visited:
        visited.add(current)
        nxt = mapping.get(current)
        if not nxt:
            break
        current = nxt
    return current


def compose_rename_maps(existing: Any, nxt: Any) -> dict[str, str]:
    existing_map, next_map = _rename_map(existing), _rename_map(nxt)
    out: dict[str, str] = {}
    for source, target in existing_map.items():
        resolved = _resolve_rename(_resolve_rename(target, existing_map), next_map)
        if source != resolved:
            out[source] = resolved
    for source, target in next_map.items():
        out.setdefault(source, _resolve_rename(target, next_map))
    return out


def _remap_names(
    value: Any,
    mapping: dict[str, str],
    available: set[str],
    keep_direct: bool = False,
    preserved: set[str] | None = None,
) -> Any:
    if not isinstance(value, list):
        return value
    out: list[Any] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            out.append(item)
            continue
        name = item.strip()
        if not name:
            continue
        if (keep_direct and name == "DIRECT") or (preserved and name in preserved):
            if name not in seen:
                out.append(name)
            seen.add(name)
            continue
        renamed = _resolve_rename(name, mapping)
        if renamed in available and renamed not in seen:
            seen.add(renamed)
            out.append(renamed)
    return out


def _remap_members(value: Any, mapping: dict[str, str], available: set[str]) -> Any:
    if not isinstance(value, list):
        return value
    out: list[Any] = []
    seen: set[str] = set()
    for item in value:
        if not is_record(item) or item.get("kind") != "node" or not isinstance(item.get("name"), str):
            out.append(item)
            continue
        renamed = _resolve_rename(item["name"].strip(), mapping)
        if not renamed or renamed not in available or renamed in seen:
            continue
        seen.add(renamed)
        out.append(item if renamed == item["name"] else {**item, "name": renamed})
    return out


def reconcile_node_name_references(config: Json, nodes: list[Json], rename_map: Any = None) -> Json:
    """节点改名/删除后同步 listenerPorts、dialerProxyGroups 和 proxyGroupAdvanced 中的引用。"""
    mapping = _rename_map(rename_map)
    available = {trimmed(node.get("name")) for node in nodes} - {""}
    template = normalize_template_type(config.get("template"))
    relay_groups = valid_dialer_relay_group_names(
        config.get("customProxyGroups"),
        config.get("enabledGroups"),
        config.get("proxyGroupNameOverrides"),
        default_user_config(template)["enabledGroups"],
    )
    out = dict(config)

    def remap_advanced(raw: Any) -> Any:
        if not is_record(raw):
            return raw
        return {
            key: _remap_members(value, mapping, available)
            if key in ("extraMembers", "excludedMembers", "memberOrder")
            else value
            for key, value in raw.items()
        }

    if isinstance(config.get("customProxyGroups"), list):
        out["customProxyGroups"] = [
            {**group, "advanced": remap_advanced(group["advanced"])}
            if is_record(group) and "advanced" in group
            else group
            for group in config["customProxyGroups"]
        ]
    if isinstance(config.get("customRules"), list):
        out["customRules"] = [
            {**rule, "target": _resolve_rename(rule["target"], mapping)}
            if is_record(rule) and isinstance(rule.get("target"), str) and rule["target"] in mapping
            else rule
            for rule in config["customRules"]
        ]
    if "listenerPorts" in config and is_record(config["listenerPorts"]):
        out["listenerPorts"] = {
            _resolve_rename(name, mapping): port
            for name, port in config["listenerPorts"].items()
            if _resolve_rename(name, mapping) in available
            and isinstance(port, int)
            and not isinstance(port, bool)
            and 1 <= port <= 65535
        }
    if "dialerProxyGroups" in config and isinstance(config["dialerProxyGroups"], list):
        out["dialerProxyGroups"] = [
            {
                **group,
                "relayNodes": _remap_names(
                    group.get("relayNodes"), mapping, available, keep_direct=True, preserved=relay_groups
                ),
                "targetNodes": _remap_names(group.get("targetNodes"), mapping, available),
            }
            if is_record(group)
            else group
            for group in config["dialerProxyGroups"]
        ]
    if "proxyGroupAdvanced" in config and is_record(config["proxyGroupAdvanced"]):
        out["proxyGroupAdvanced"] = {
            group_id: remap_advanced(raw) for group_id, raw in config["proxyGroupAdvanced"].items()
        }
    return out
