"""节点字段别名规范化、去重与占位节点过滤。"""

from __future__ import annotations

from typing import Any

from app.parsers.mihomo import CLIENT_FINGERPRINT_ALIASES, normalize_protocol_fields, stable_json
from app.parsers.nodes import is_subscription_info_node_name
from app.parsers.util import Json, is_record, validate_tree

FieldPath = tuple[str, ...]

_CLIENT_FP = ("vmess", "vless", "trojan", "anytls", "trusttunnel")
ALIAS_RULES: list[tuple[tuple[str, ...] | None, FieldPath, list[FieldPath]]] = [
    (
        ("vless",),
        ("reality-opts", "public-key"),
        [
            ("reality-opts", "pbk"),
            ("reality-opts", "publicKey"),
            ("reality-opts", "public_key"),
            ("pbk",),
            ("public-key",),
            ("publicKey",),
            ("public_key",),
        ],
    ),
    (
        ("vless",),
        ("reality-opts", "short-id"),
        [
            ("reality-opts", "sid"),
            ("reality-opts", "shortId"),
            ("reality-opts", "short_id"),
            ("sid",),
            ("short-id",),
            ("shortId",),
            ("short_id",),
            ("shortid",),
        ],
    ),
    (
        ("vless",),
        ("reality-opts", "support-x25519mlkem768"),
        [("reality-opts", "supportX25519MLKEM768"), ("reality-opts", "support_x25519mlkem768")],
    ),
    (_CLIENT_FP, ("client-fingerprint",), [("fp",), ("fingerprint",), ("clientFingerprint",)]),
    (("vmess", "vless"), ("packet-encoding",), [("packetEncoding",), ("packet_encoding",), ("packetencoding",)]),
    (
        ("vmess", "vless", "trojan"),
        ("grpc-opts", "grpc-service-name"),
        [
            ("grpc-opts", "serviceName"),
            ("grpc-opts", "service_name"),
            ("grpc-opts", "service-name"),
            ("serviceName",),
            ("service_name",),
            ("service-name",),
            ("servicename",),
            ("grpc-service-name",),
        ],
    ),
    (("wireguard",), ("private-key",), [("privatekey",), ("privateKey",), ("private_key",)]),
    (
        ("wireguard",),
        ("public-key",),
        [("publickey",), ("publicKey",), ("public_key",), ("peer-public-key",), ("peerPublicKey",)],
    ),
    (
        ("wireguard",),
        ("pre-shared-key",),
        [("presharedkey",), ("preshared-key",), ("preSharedKey",), ("pre_shared_key",), ("psk",)],
    ),
]
_INSECURE_KEYS = ("allowInsecure", "allow_insecure", "allow-insecure", "allowinsecure", "insecure")


def _has_value(value: Any) -> bool:
    return value is not None and (not isinstance(value, str) or bool(value.strip()))


def _get(record: Json, path: FieldPath) -> Any:
    current: Any = record
    for key in path:
        if not is_record(current):
            return None
        current = current.get(key)
    return current


def _set(record: Json, path: FieldPath, value: Any) -> None:
    current = record
    for key in path[:-1]:
        current[key] = dict(current[key]) if is_record(current.get(key)) else {}
        current = current[key]
    current[path[-1]] = value


def _delete(record: Json, path: FieldPath) -> None:
    current: Any = record
    for key in path[:-1]:
        if not is_record(current):
            return
        current = current.get(key)
    if is_record(current):
        current.pop(path[-1], None)


def pick_alias(record: Json, aliases: list[FieldPath]) -> Any:
    for path in aliases:
        value = _get(record, path)
        if _has_value(value):
            return value
    return None


def _tls_verification(value: Any) -> bool | None:
    if isinstance(value, bool):
        return not value
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("0", "false", "no", "off"):
            return True
        if text in ("1", "true", "yes", "on"):
            return False
    return None


def canonicalize_node(node: Any) -> Any:
    if not is_record(node):
        return node
    node_type = node["type"].strip().lower() if isinstance(node.get("type"), str) else ""
    out = dict(node)
    has_cert_fp = str(out.get("fingerprint")).lower() not in CLIENT_FINGERPRINT_ALIASES
    for types, canonical, aliases in ALIAS_RULES:
        if types and node_type not in types:
            continue
        active = [a for a in aliases if a != ("fingerprint",)] if has_cert_fp else aliases
        value = pick_alias(out, [canonical, *active])
        if not _has_value(value):
            continue
        _set(out, canonical, value)
        for alias in active:
            if alias != canonical:
                _delete(out, alias)
    if not _has_value(out.get("skip-cert-verify")):
        direct = pick_alias(out, [(k,) for k in _INSECURE_KEYS])
        if _has_value(direct):
            out["skip-cert-verify"] = direct
            for key in _INSECURE_KEYS:
                out.pop(key, None)
        else:
            verification = _tls_verification(out.get("tls-verification"))
            if verification is not None:
                out["skip-cert-verify"] = verification
                out.pop("tls-verification", None)
    return normalize_protocol_fields(out)


def node_content_key(node: Json, ignore: tuple[str, ...] = ()) -> str:
    def strip(value: Any) -> Any:
        if is_record(value):
            return {k: strip(v) for k, v in value.items() if not k.startswith("_")}
        if isinstance(value, list):
            return [strip(v) for v in value]
        return value

    filtered = {k: v for k, v in node.items() if k not in ("name", "_meta", *ignore) and not k.startswith("_")}
    return stable_json(strip(filtered))


CLIENT_UPDATE_PLACEHOLDER_ERROR = "检测到客户端更新提示占位节点，已自动忽略"


def is_client_update_placeholder(node: Any) -> bool:
    if not is_record(node):
        return False
    import re

    name = node["name"].strip() if isinstance(node.get("name"), str) else ""
    server = node["server"].strip().lower().removesuffix(".") if isinstance(node.get("server"), str) else ""
    port = node.get("port")
    try:
        port_value = float(port) if port is not None else float("nan")
    except (TypeError, ValueError, OverflowError):
        port_value = float("nan")
    loopback = server in ("127.0.0.1", "localhost", "0.0.0.0", "::1", "[::1]")
    return (
        loopback
        and port_value <= 1
        and bool(re.search(r"v2rayn|clash|版本|太旧|过旧|更新|upgrade|update", name, re.IGNORECASE))
    )


def dedupe_nodes(nodes: list[Json]) -> list[Json]:
    seen: set[str] = set()
    out: list[Json] = []
    for node in nodes:
        name = node["name"] if isinstance(node.get("name"), str) else ""
        key = (
            f"{name.strip()}\0{node_content_key(node)}"
            if is_subscription_info_node_name(name)
            else node_content_key(node)
        )
        if key not in seen:
            seen.add(key)
            out.append(node)
    return out


def merge_unique_errors(*parts: list[str]) -> list[str]:
    return list(dict.fromkeys(e.strip() for items in parts for e in items if isinstance(e, str) and e.strip()))


def normalize_parse_result(
    nodes: list[Json], errors: list[str], prior: list[str] | None = None, *, deduplicate: bool = True
) -> Json:
    canonical = []
    errors = list(errors)
    for index, node in enumerate(nodes, 1):
        try:
            validate_tree(node)
            canonical.append(canonicalize_node(node))
        except (ValueError, TypeError, OverflowError):
            errors.append(f"第 {index} 个节点字段无效")
    kept = [n for n in canonical if not is_client_update_placeholder(n)]
    deduped = dedupe_nodes(kept) if deduplicate else kept
    merged = merge_unique_errors(
        prior or [], errors, [CLIENT_UPDATE_PLACEHOLDER_ERROR] if len(kept) < len(canonical) else []
    )
    return {"nodes": deduped, "errors": merged, "totalParsed": len(deduped), "totalFailed": len(merged)}
