"""WireGuard：wireguard:// 或 wg://。"""

from __future__ import annotations

import re

from app.parsers.mihomo import normalize_protocol_fields, normalize_wireguard_reserved
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    js_parse_int,
    parse_boolish,
    safe_decode_form,
    safe_decode_uri_component,
)


def _assign_address(node: Json, raw: str) -> None:
    for item in raw.split(","):
        value = re.sub(r"\]$", "", re.sub(r"^\[", "", re.sub(r"/\d+$", "", item.strip())))
        if value:
            node["ipv6" if ":" in value else "ip"] = value


def parse_wireguard(uri: str) -> Json:
    if not uri.startswith(("wireguard://", "wg://")):
        raise ParseError("无效的 WireGuard 链接")
    url = NeutralUrl(re.sub(r"^wg://", "wireguard://", uri))
    params = url.search_params
    server = url.hostname
    port = js_parse_int(url.port or "51820")
    private_key = (
        safe_decode_uri_component(url.username)
        or params.get("private-key")
        or params.get("private_key")
        or params.get("privateKey")
        or ""
    )
    if not server or not private_key:
        raise ParseError("WireGuard 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    node: Json = {
        "name": safe_decode_form(url.hash[1:]) or f"WireGuard {server}:{port}",
        "type": "wireguard",
        "server": server,
        "port": port,
        "private-key": private_key,
        "udp": True,
    }
    for raw_key, raw_value in params:
        key = raw_key.replace("_", "-").strip()
        value = safe_decode_uri_component(raw_value)
        if not key or not value:
            continue
        if key == "reserved":
            if reserved := normalize_wireguard_reserved(value):
                node["reserved"] = reserved
        elif key in ("address", "ip"):
            _assign_address(node, value)
        elif key == "mtu":
            if (mtu := js_parse_int(value)) is not None:
                node["mtu"] = mtu
        elif re.search("publickey", key, re.IGNORECASE) or key == "peer-public-key":
            node["public-key"] = value
        elif key in ("pre-shared-key", "preshared-key", "presharedkey"):
            node["pre-shared-key"] = value
        elif re.search("privatekey", key, re.IGNORECASE):
            node["private-key"] = value
        elif key == "udp":
            if (udp := parse_boolish(value)) is not None:
                node["udp"] = udp
        elif key != "flag" and key not in node:
            node[key] = value
    return normalize_protocol_fields(node)
