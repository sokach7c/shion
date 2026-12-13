"""Mihomo 节点字段清洗与可用性校验。"""

from __future__ import annotations

import base64
import binascii
import json
import re
from typing import Any
from urllib.parse import urlsplit

from app.parsers.util import Json, is_int, is_record, parse_boolish, pick_stable_port_from_ports

INVALID_NODE_FLAG = "_subboost-invalid-mihomo-node"

_WG_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{43}=$")
_SSH_FP_RE = re.compile(r"^SHA256:[A-Za-z0-9+/]{43}=?$")
_STD_B64_RE = re.compile(r"^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$")
_DNS_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
_REALITY_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
_VLESS_MLKEM_RE = re.compile(
    r"^mlkem768x25519plus\.(?:native|xorpub|random)\.(?:1rtt|0rtt)\.[A-Za-z0-9+/=_-]+(?:\.[A-Za-z0-9+/=_-]+)*$"
)
_PEM_KEY_RE = re.compile(r"^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")

BOOLEAN_PROXY_FIELDS = (
    "udp", "tls", "skip-cert-verify", "tfo", "fast-open", "mptcp", "reuse", "disable-sni", "reduce-rtt",
    "authenticated-length", "global-padding", "udp-over-tcp", "tls13", "remote-dns-resolve", "block-quic",
)  # fmt: skip
STRING_SCALAR_FIELDS = ("password", "username", "psk", "auth-str", "token", "private-key-passphrase", "obfs-password")
CLIENT_FINGERPRINT_TYPES = {"vmess", "vless", "trojan", "anytls", "trusttunnel"}
CLIENT_FINGERPRINT_ALIASES = {"chrome", "firefox", "safari", "ios", "android", "edge", "random", "none"}
REQUIRED_STRING_FIELDS = {
    "ss": ["cipher", "password"],
    "ssr": ["cipher", "password", "protocol", "obfs"],
    "vmess": ["uuid"],
    "vless": ["uuid"],
    "trojan": ["password"],
    "anytls": ["password"],
    "hysteria2": ["password"],
    "snell": ["psk"],
    "mieru": ["username", "password"],
    "trusttunnel": ["username", "password"],
    "sudoku": ["key"],
    "masque": ["username", "password"],
    "ssh": ["username"],
}
SUPPORTED_TYPES = {
    *REQUIRED_STRING_FIELDS,
    "hysteria",
    "wireguard",
    "tuic",
    "socks5",
    "http",
    "https",
    "direct",
    "dns",
    "reject",
}
MAX_SAFE_INT = 2**53 - 1


class NodeFieldError(ValueError):
    pass


def stable_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def normalize_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def string_scalar(value: Any) -> str | None:
    if isinstance(value, str):
        return value
    if is_int(value) and abs(value) <= MAX_SAFE_INT:
        return str(value)
    return None


# ---- 端点 ----


def _valid_server(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def valid_port(value: Any) -> bool:
    return is_int(value) and 1 <= value <= 65535


def is_valid_mieru_port_range(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    match = re.fullmatch(r"(\d{1,5})-(\d{1,5})", value)
    return bool(match) and valid_port(int(match[1])) and valid_port(int(match[2])) and int(match[1]) <= int(match[2])


def node_endpoint_error(node: Json) -> str | None:
    node_type = node["type"].strip().lower() if isinstance(node.get("type"), str) else ""
    if node_type in ("direct", "dns", "reject", "relay"):
        return None
    if node_type == "wireguard" and node.get("peers") is not None:
        peers = node["peers"]
        if not isinstance(peers, list) or not peers:
            return "WireGuard peers 必须是非空数组"
        for index, peer in enumerate(peers, 1):
            if not is_record(peer):
                return f"WireGuard peer #{index} 必须是对象"
            if (
                not _valid_server(peer.get("server"))
                or not valid_port(peer.get("port"))
                or not _valid_server(peer.get("public-key"))
            ):
                return f"WireGuard peer #{index} 缺少有效 server、port 或 public-key"
        if node.get("server") is None and node.get("port") is None:
            return None
    if not _valid_server(node.get("server")):
        return "缺少有效服务器地址"
    if node_type == "mieru" and node.get("port-range") is not None:
        if node.get("port") is not None:
            return "Mieru port 与 port-range 不能同时设置"
        return (
            None if is_valid_mieru_port_range(node["port-range"]) else "Mieru port-range 必须是 1 到 65535 内的递增范围"
        )
    return None if valid_port(node.get("port")) else "端口必须是 1 到 65535 的整数"


# ---- 字段规范化 ----


def is_standard_base64(value: str) -> bool:
    text = value.strip()
    return bool(text) and len(text) % 4 == 0 and bool(_STD_B64_RE.match(text))


def is_ech_query_server_name(value: str) -> bool:
    text = value.strip()
    hostname = text[:-1] if text.endswith(".") else text
    if not hostname or len(hostname) > 253 or "." not in hostname or not re.search(r"[A-Za-z]", hostname):
        return False
    return all(len(label) <= 63 and _DNS_LABEL_RE.match(label) for label in hostname.split("."))


def _has_absolute_resolver_uri(value: str) -> bool:
    match = re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://([^/?#]*)", value)
    if not match or not match[1] or any(ord(ch) <= 32 or ord(ch) == 127 for ch in value):
        return False
    try:
        return bool(urlsplit(f"https://{match[1]}").hostname)
    except ValueError:
        return False


def ech_opts_from_share_value(value: Any) -> Json:
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        return {"enable": True}
    if is_standard_base64(text):
        return {"enable": True, "config": text}
    if is_ech_query_server_name(text):
        return {"enable": True, "query-server-name": text}
    if "+" in text and text.index("+") > 0:
        name, resolver = (part.strip() for part in text.split("+", 1))
        if is_ech_query_server_name(name) and _has_absolute_resolver_uri(resolver):
            return {"enable": True, "query-server-name": name}
    return {"enable": True}


def normalize_certificate_fingerprint(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = re.sub(r"^sha256\s+fingerprint\s*=\s*", "", value.strip(), flags=re.IGNORECASE)
    text = re.sub(r"^sha256[:=]\s*", "", text, flags=re.IGNORECASE)
    compact = text.replace(":", "").lower()
    return compact if re.fullmatch(r"[a-f0-9]{64}", compact) else None


def is_reality_public_key(value: Any) -> bool:
    return isinstance(value, str) and bool(_REALITY_KEY_RE.fullmatch(value))


def normalize_reality_short_id(value: Any) -> str | None:
    if isinstance(value, str):
        raw = value
    elif is_int(value):
        raw = str(value)
    else:
        raw = ""
    text = raw.strip()
    if text[:2].lower() == "0x":
        text = text[2:]
    text = re.sub(r"[\s:_-]", "", text)
    if not text or not re.fullmatch(r"[0-9a-fA-F]+", text):
        return None
    text = text.lower()
    if len(text) % 2:
        text = f"0{text}"
    return text if len(text) <= 16 else None


def split_ws_path_early_data(raw_path: str) -> tuple[str, int | None]:
    value = (raw_path or "/").strip() or "/"
    if "?" not in value:
        return value, None
    base, query = value.split("?", 1)
    base = base or "/"
    kept: list[str] = []
    early: int | None = None
    for segment in query.split("&"):
        if not segment:
            continue
        key, _, raw = segment.partition("=")
        if key == "ed" and early is None and raw.isdigit() and 0 < int(raw) <= MAX_SAFE_INT:
            early = int(raw)
            continue
        kept.append(segment)
    if early is None:
        return value, None
    return (f"{base}?{'&'.join(kept)}" if kept else base) or "/", early


def normalize_wireguard_reserved(value: Any) -> list[int] | None:
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9+/]{4}", value.strip()):
        try:
            return list(base64.b64decode(value.strip()))
        except (binascii.Error, ValueError):
            return None
    parts = value if isinstance(value, list) else value.split(",") if isinstance(value, str) else []
    if len(parts) != 3:
        return None
    numbers: list[int] = []
    for item in parts:
        if is_int(item):
            numbers.append(item)
        elif isinstance(item, str) and item.strip().isdigit():
            numbers.append(int(item.strip()))
        else:
            return None
    return numbers if all(0 <= n <= 255 for n in numbers) else None


def normalize_protocol_fields(node: Json) -> Json:
    out = dict(node)
    for key in BOOLEAN_PROXY_FIELDS:
        if key in out:
            parsed = parse_boolish(out[key])
            if parsed is None:
                raise NodeFieldError(f"{key} 必须是布尔值")
            out[key] = parsed
    for field, keys in (
        ("plugin-opts", ("tls", "mux")),
        ("ech-opts", ("enable",)),
        ("ws-opts", ("v2ray-http-upgrade", "v2ray-http-upgrade-fast-open")),
    ):
        if field not in out:
            continue
        if not is_record(out[field]):
            raise NodeFieldError(f"{field} 必须是对象")
        options = out[field] = dict(out[field])
        for key in keys:
            if key in options:
                parsed = parse_boolish(options[key])
                if parsed is None:
                    raise NodeFieldError(f"{field}.{key} 必须是布尔值")
                options[key] = parsed
    if out.get("type") == "https":
        out.update(type="http", tls=True)
    if out.get("type") in ("hysteria", "hysteria2") and "ports" in out:
        pick_stable_port_from_ports(str(out["ports"]))
    if "tls-pubkey-sha256" in out:
        raise NodeFieldError("无法等价转换服务器公钥固定")
    if "server-fingerprint" in out and out.get("type") != "ssh":
        raise NodeFieldError("主机指纹仅适用于 SSH")
    for key in ("tls-fingerprint", "tls-cert-sha256"):
        if key in out:
            out["fingerprint"] = out.pop(key)
    if (
        "fingerprint" in out
        and not normalize_certificate_fingerprint(out["fingerprint"])
        and str(out["fingerprint"]).lower() not in CLIENT_FINGERPRINT_ALIASES
    ):
        raise NodeFieldError("服务器证书指纹无效")
    if normalize_certificate_fingerprint(out.get("client-fingerprint")):
        raise NodeFieldError("客户端指纹不能使用证书摘要")
    if "reality-opts" in out and out.get("type") != "vless":
        raise NodeFieldError("该协议不支持 Reality")
    if "network" in out and not isinstance(out["network"], str):
        raise NodeFieldError("network 必须是字符串")
    for field in ("sni", "servername", "client-fingerprint"):
        if field in out and not isinstance(out[field], str):
            raise NodeFieldError(f"{field} 必须是字符串")
    if "alpn" in out and not (
        isinstance(out["alpn"], str)
        or (isinstance(out["alpn"], list) and all(isinstance(item, str) for item in out["alpn"]))
    ):
        raise NodeFieldError("alpn 必须是字符串或字符串数组")
    if out.get("type") == "wireguard":
        raw = next(
            (
                out[k]
                for k in ("persistent-keepalive", "keepalive", "persistent_keepalive", "persistentKeepalive")
                if out.get(k) is not None
            ),
            None,
        )
        if raw is not None:
            number = raw if is_int(raw) else int(raw.strip()) if isinstance(raw, str) and raw.strip().isdigit() else -1
            if not 0 <= number <= 65535:
                raise NodeFieldError("WireGuard persistent-keepalive 无效")
            out["persistent-keepalive"] = number
        for key in ("keepalive", "persistent_keepalive", "persistentKeepalive"):
            out.pop(key, None)
        if "reserved" in out:
            reserved = normalize_wireguard_reserved(out["reserved"])
            if reserved:
                out["reserved"] = reserved
            else:
                del out["reserved"]
        if isinstance(out.get("peers"), list):
            peers = []
            for peer in out["peers"]:
                if is_record(peer) and "reserved" in peer:
                    peer = dict(peer)
                    reserved = normalize_wireguard_reserved(peer["reserved"])
                    if reserved:
                        peer["reserved"] = reserved
                    else:
                        del peer["reserved"]
                peers.append(peer)
            out["peers"] = peers
    if out.get("type") == "snell":
        fields = {"shadow-tls-version": "version", "shadow-tls-sni": "host", "shadow-tls-password": "password"}
        existing = out.get("obfs-opts")
        if any(out.get(k) is not None for k in fields) and (
            existing is None or (is_record(existing) and existing.get("mode") == "shadow-tls")
        ):
            aliases = {target: out[key] for key, target in fields.items() if out.get(key) is not None}
            out["obfs-opts"] = {"mode": "shadow-tls", **aliases, **(existing or {})}
        for key in fields:
            out.pop(key, None)
    return out


# ---- XHTTP ----

XHTTP_RANGE_FIELDS = (
    "x-padding-bytes",
    "session-length",
    "uplink-chunk-size",
    "sc-max-each-post-bytes",
    "sc-min-posts-interval-ms",
)
XHTTP_REUSE_RANGE_FIELDS = (
    "max-concurrency",
    "max-connections",
    "c-max-reuse-times",
    "h-max-request-times",
    "h-max-reusable-secs",
)
_XHTTP_ENUMS = {
    "x-padding-placement": ("queryInHeader", "cookie", "header", "query"),
    "x-padding-method": ("repeat-x", "tokenish"),
    "session-placement": ("path", "query", "cookie", "header"),
    "seq-placement": ("path", "query", "cookie", "header"),
    "uplink-data-placement": ("auto", "body", "cookie", "header"),
}
_XHTTP_STRING_FIELDS = (
    "path", "host", "x-padding-key", "x-padding-header", "uplink-http-method", "session-key", "session-table",
    "seq-key", "uplink-data-key", *_XHTTP_ENUMS,
)  # fmt: skip


def normalize_xhttp_range(value: Any, field: str) -> str:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise NodeFieldError(f"XHTTP {field} 需要非负整数或范围")
    text = (str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)).strip()
    if text == "":
        return ""
    parts = [part.strip() for part in text.split("-")]
    if len(parts) > 2 or any(not re.fullmatch(r"\+?\d+", part) for part in parts):
        raise NodeFieldError(f"XHTTP {field} 需要非负整数或范围")
    low = int(parts[0])
    high = int(parts[1]) if len(parts) == 2 else low
    if high < low or high > 2147483647:
        raise NodeFieldError(f"XHTTP {field} 范围无效")
    return str(low) if low == high else f"{low}-{high}"


def normalize_xhttp_reuse(value: Any) -> Json:
    if not is_record(value):
        raise NodeFieldError("XHTTP reuse-settings 需要对象")
    out = dict(value)
    for field in XHTTP_REUSE_RANGE_FIELDS:
        if out.get(field) is not None:
            out[field] = normalize_xhttp_range(out[field], field)
    if out.get("h-keep-alive-period") is not None:
        raw = out["h-keep-alive-period"]
        if is_int(raw):
            out["h-keep-alive-period"] = raw
        elif isinstance(raw, str) and re.fullmatch(r"-?\d+", raw):
            out["h-keep-alive-period"] = int(raw)
        else:
            raise NodeFieldError("XHTTP h-keep-alive-period 需要整数")
    return out


def normalize_xhttp_fields(value: Json) -> Json:
    out = dict(value)
    if out.get("mode") is not None and str(out["mode"]) not in ("", "auto", "packet-up", "stream-up", "stream-one"):
        raise NodeFieldError("XHTTP mode 无效")
    for field in XHTTP_RANGE_FIELDS:
        if out.get(field) is None:
            continue
        normalized = normalize_xhttp_range(out[field], field)
        if normalized and field.startswith("sc-") and int(normalized.split("-")[-1]) == 0:
            raise NodeFieldError(f"XHTTP {field} 必须大于零")
        out[field] = (
            int(normalized)
            if normalized and field == "sc-max-each-post-bytes" and "-" not in normalized
            else normalized
        )
    for field in _XHTTP_STRING_FIELDS:
        raw = out.get(field)
        if raw is None:
            continue
        if not isinstance(raw, str) or (raw and field in _XHTTP_ENUMS and raw not in _XHTTP_ENUMS[field]):
            raise NodeFieldError(f"XHTTP {field} 无效")
    for field in ("no-grpc-header", "x-padding-obfs-mode"):
        if out.get(field) is None:
            continue
        parsed = parse_boolish(out[field])
        if parsed is None:
            raise NodeFieldError(f"XHTTP {field} 需要布尔值")
        out[field] = parsed
    if out.get("headers") is not None and (
        not is_record(out["headers"]) or any(not isinstance(v, str) for v in out["headers"].values())
    ):
        raise NodeFieldError("XHTTP headers 需要字符串映射")
    if out.get("reuse-settings") is not None:
        out["reuse-settings"] = normalize_xhttp_reuse(out["reuse-settings"])
    return out


# ---- 清洗 ----


def _normalize_wg_key(value: Any) -> str | None:
    text = normalize_string(value)
    return text if text and _WG_KEY_RE.match(text) else None


def _normalize_pem_key(value: Any) -> str | None:
    text = normalize_string(value)
    return text if text and _PEM_KEY_RE.match(text) else None


def _is_ssh_host_key(value: str) -> bool:
    parts = value.split(None, 2)
    if len(parts) < 2:
        return False
    key_type, key = parts[0], parts[1]
    supported = key_type in (
        "ssh-ed25519",
        "ssh-rsa",
        "ssh-dss",
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
    ) or (key_type.startswith("ssh-ecdsa-") and bool(re.fullmatch(r"[A-Za-z0-9-]+", key_type[len("ssh-ecdsa-") :])))
    return supported and bool(re.fullmatch(r"[A-Za-z0-9+/=]+", key))


def _normalize_ssh_host_keys(value: Any) -> list[str] | None:
    if not isinstance(value, list):
        return None
    keys = [item.strip() for item in value if isinstance(item, str) and _is_ssh_host_key(item.strip())]
    return keys or None


def _normalize_alpn(value: Any) -> list[str] | None:
    if isinstance(value, str):
        items = [item.strip() for item in re.split(r"[|,]", value)]
    elif isinstance(value, list):
        items = [item.strip() for item in value if isinstance(item, str)]
    else:
        return None
    items = [item for item in items if item]
    return items or None


def _sanitize_ech_opts(value: Any) -> Json | None:
    if not is_record(value):
        return None
    out: Json = {}
    explicit_name = normalize_string(value.get("query-server-name"))
    for key, raw in value.items():
        if key.startswith("_"):
            continue
        if key == "enable":
            parsed = parse_boolish(raw)
            if parsed is not None:
                out[key] = parsed
        elif key == "config":
            config = normalize_string(raw)
            if config and is_standard_base64(config):
                out[key] = config
            elif config and not explicit_name and is_ech_query_server_name(config):
                out["query-server-name"] = config
        elif key == "query-server-name":
            if explicit_name:
                out[key] = explicit_name
        else:
            out[key] = raw
    return out or None


def _sanitize_reality_support(out: Json) -> None:
    if "support-x25519mlkem768" not in out:
        return
    parsed = parse_boolish(out["support-x25519mlkem768"])
    if parsed is None:
        del out["support-x25519mlkem768"]
    else:
        out["support-x25519mlkem768"] = parsed


def _apply_short_id(out: Json) -> None:
    short_id = normalize_reality_short_id(out.get("short-id"))
    if short_id:
        out["short-id"] = short_id
    else:
        out.pop("short-id", None)


def _sanitize_reality_opts(value: Any) -> Json | None:
    if not is_record(value):
        return None
    out = dict(value)
    key = normalize_string(out.get("public-key"))
    if not key or not is_reality_public_key(key):
        return None
    out["public-key"] = key
    _sanitize_reality_support(out)
    _apply_short_id(out)
    return out


def _sanitize_download_reality(value: Any) -> tuple[Json | None, bool]:
    if not is_record(value):
        return None, True
    out = dict(value)
    key = normalize_string(out.get("public-key"))
    if not key:
        return ({"public-key": ""}, False) if out.get("public-key") == "" else (None, True)
    if not is_reality_public_key(key):
        return None, True
    out["public-key"] = key
    _sanitize_reality_support(out)
    _apply_short_id(out)
    return out, False


def _sanitize_ws_opts(value: Any) -> Json | None:
    if not is_record(value):
        return None
    out = dict(value)
    upgrade = parse_boolish(out.get("v2ray-http-upgrade")) is True
    if upgrade:
        out["v2ray-http-upgrade"] = True
        for key in ("early-data-header-name", "max-early-data", "_v2ray-http-upgrade-ed"):
            out.pop(key, None)
    path = normalize_string(out.get("path"))
    if path:
        ws_path, early = split_ws_path_early_data(path)
        out["path"] = ws_path
        if early is not None and not upgrade and "early-data-header-name" not in out and "max-early-data" not in out:
            out["early-data-header-name"] = "Sec-WebSocket-Protocol"
            out["max-early-data"] = early
    return out or None


def _xhttp_for_generation(value: Any) -> tuple[Json | None, bool]:
    if not is_record(value):
        return None, False
    try:
        out = normalize_xhttp_fields(value)
    except NodeFieldError:
        return None, True
    mode = (normalize_string(out.get("mode")) or "").lower()
    download = dict(out["download-settings"]) if is_record(out.get("download-settings")) else None
    if mode == "stream-one" and download:
        return None, True
    if "ech-opts" in out:
        ech = _sanitize_ech_opts(out["ech-opts"])
        if ech is None:
            del out["ech-opts"]
        else:
            out["ech-opts"] = ech
    if download is not None:
        if "ech-opts" in download:
            ech = _sanitize_ech_opts(download["ech-opts"])
            if ech is None:
                del download["ech-opts"]
            else:
                download["ech-opts"] = ech
        if "reality-opts" in download:
            reality, invalid = _sanitize_download_reality(download["reality-opts"])
            if invalid:
                return None, True
            download["reality-opts"] = reality
        out["download-settings"] = download
    return out, False


def _supported_ss_plugin(node: Json) -> bool:
    if node.get("type") != "ss":
        return True
    plugin = (normalize_string(node.get("plugin")) or "").lower()
    if plugin not in ("v2ray-plugin", "xray-plugin"):
        return True
    opts = node["plugin-opts"] if is_record(node.get("plugin-opts")) else {}
    mode = (normalize_string(opts.get("mode")) or "").lower()
    return not mode or mode in ("websocket", "ws")


def _sanitize_vless_encryption(value: Any) -> str | None:
    text = normalize_string(value)
    if not text or text == "none" or not text.startswith("mlkem768x25519plus"):
        return text
    return text if _VLESS_MLKEM_RE.match(text) else None


def normalize_vless_for_generation(node: Json) -> Json:
    if node.get("type") != "vless":
        return node
    copy = dict(node)
    # Mihomo's Vision already allows UDP/443; the suffix belongs to Xray clients.
    if copy.get("flow") == "xtls-rprx-vision-udp443":
        copy["flow"] = "xtls-rprx-vision"

    if copy.get("reality-opts") is not None:
        reality = _sanitize_reality_opts(copy["reality-opts"])
        if not reality:
            copy[INVALID_NODE_FLAG] = True
        else:
            copy["reality-opts"] = reality
            copy["tls"] = True
            if not normalize_string(copy.get("client-fingerprint")):
                copy["client-fingerprint"] = "chrome"
    if str(copy.get("network") or "") == "xhttp" and "xhttp-opts" in copy:
        xhttp, invalid = _xhttp_for_generation(copy["xhttp-opts"])
        if invalid:
            copy[INVALID_NODE_FLAG] = True
        elif xhttp is not None:
            copy["xhttp-opts"] = xhttp
        else:
            del copy["xhttp-opts"]
    return copy


def is_supported_node(node: Any) -> bool:
    if not is_record(node) or node.get(INVALID_NODE_FLAG):
        return False
    node_type = node.get("type") if isinstance(node.get("type"), str) else ""
    if node_type not in SUPPORTED_TYPES or node_endpoint_error(node):
        return False
    try:
        normalize_protocol_fields(node)
    except ValueError:
        return False
    if node_type == "vmess":
        alter = node.get("alterId", 0)
        if not re.fullmatch(r"[0-9]{1,5}", str(alter)) or int(alter) > 65535:
            return False
    if node_type == "tuic":
        token, uuid, password = (
            normalize_string(string_scalar(node.get(key))) for key in ("token", "uuid", "password")
        )
        if not ((token and not uuid and not password) or (not token and uuid and password)):
            return False
    for field in REQUIRED_STRING_FIELDS.get(node_type, []):
        if not normalize_string(string_scalar(node.get(field))):
            return False
    if node_type == "wireguard":
        if not _normalize_wg_key(node.get("private-key")):
            return False
        for key in ("public-key", "pre-shared-key"):
            if node.get(key) is not None and not _normalize_wg_key(node[key]):
                return False
        peers = node.get("peers")
        if not peers and not _normalize_wg_key(node.get("public-key")):
            return False
        if isinstance(peers, list) and any(
            not is_record(p)
            or not _normalize_wg_key(p.get("public-key"))
            or (p.get("pre-shared-key") is not None and not _normalize_wg_key(p["pre-shared-key"]))
            for p in peers
        ):
            return False
    if node_type == "ssh":
        if not normalize_string(string_scalar(node.get("password"))) and not _normalize_pem_key(
            node.get("private-key")
        ):
            return False
        host_key = node.get("host-key")
        if host_key is not None and host_key != [] and not _normalize_ssh_host_keys(host_key):
            return False
    if not _supported_ss_plugin(node):
        return False
    if node_type == "vless":
        if node.get("reality-opts") is not None and _sanitize_reality_opts(node["reality-opts"]) is None:
            return False
        if str(node.get("network") or "") == "xhttp" and _xhttp_for_generation(node.get("xhttp-opts"))[1]:
            return False
    return True


def sanitize_node(node: Any) -> Json:
    if not is_record(node):
        return node
    try:
        copy = normalize_protocol_fields(node)
    except ValueError:
        return {**node, INVALID_NODE_FLAG: True}
    for field in STRING_SCALAR_FIELDS:
        if copy.get(field) is None:
            continue
        value = string_scalar(copy[field])
        if value is None:
            copy[INVALID_NODE_FLAG] = True
        else:
            copy[field] = value
    if "alpn" in copy:
        alpn = _normalize_alpn(copy["alpn"])
        if alpn:
            copy["alpn"] = alpn
        else:
            del copy["alpn"]
    for key, sanitizer in (("ech-opts", _sanitize_ech_opts), ("ws-opts", _sanitize_ws_opts)):
        if key in copy:
            value = sanitizer(copy[key])
            if value is None:
                del copy[key]
            else:
                copy[key] = value
    node_type = copy.get("type") if isinstance(copy.get("type"), str) else ""
    if "fingerprint" in copy:
        alias = (normalize_string(copy["fingerprint"]) or "").lower()
        if alias in CLIENT_FINGERPRINT_ALIASES:
            if node_type in CLIENT_FINGERPRINT_TYPES and not copy.get("client-fingerprint"):
                copy["client-fingerprint"] = alias
            del copy["fingerprint"]
        else:
            fingerprint = normalize_certificate_fingerprint(copy["fingerprint"])
            if fingerprint:
                copy["fingerprint"] = fingerprint
            else:
                del copy["fingerprint"]
    if node_type == "vless":
        copy = normalize_vless_for_generation(copy)
        if "encryption" in copy:
            encryption = _sanitize_vless_encryption(copy["encryption"])
            if encryption is None:
                del copy["encryption"]
            else:
                copy["encryption"] = encryption
    if node_type == "wireguard":
        for key in ("private-key", "public-key", "pre-shared-key"):
            if key in copy:
                value = _normalize_wg_key(copy[key])
                if value:
                    copy[key] = value
                else:
                    del copy[key]
    if node_type == "ssh":
        if "private-key" in copy:
            key = _normalize_pem_key(copy["private-key"])
            if key:
                copy["private-key"] = key
            else:
                copy.pop("private-key", None)
                copy.pop("private-key-passphrase", None)
        if copy.get("host-key") is not None:
            host_keys = _normalize_ssh_host_keys(copy["host-key"])
            if host_keys:
                copy["host-key"] = host_keys
            elif copy["host-key"] != []:
                copy[INVALID_NODE_FLAG] = True
                del copy["host-key"]
        if "server-fingerprint" in copy:
            fingerprint = normalize_string(copy["server-fingerprint"])
            if fingerprint and _SSH_FP_RE.match(fingerprint):
                copy["server-fingerprint"] = fingerprint
            else:
                del copy["server-fingerprint"]
    return copy
