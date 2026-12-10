"""Snell：snell://psk@server:port?version=&obfs=#name。"""

from __future__ import annotations

from app.parsers.mihomo import normalize_protocol_fields
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    js_parse_int,
    parse_boolish,
    safe_decode_form,
    safe_decode_uri_component,
)


def parse_snell(uri: str) -> Json:
    if not uri.startswith("snell://"):
        raise ParseError("无效的 Snell 链接")
    url = NeutralUrl(uri)
    params = url.search_params
    user, password = safe_decode_uri_component(url.username), safe_decode_uri_component(url.password)
    if user or password:
        psk = f"{user}:{password}" if password else user
    else:
        psk = (
            params.get("psk")
            or params.get("password")
            or params.get("auth")
            or params.get("auth_str")
            or params.get("auth-str")
            or ""
        ).strip()
    server = url.hostname
    port = js_parse_int(url.port or "443")
    if not psk or not server:
        raise ParseError("Snell 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    node: Json = {
        "name": safe_decode_form(url.hash[1:]) or f"Snell {server}:{port}",
        "type": "snell",
        "server": server,
        "port": port,
        "psk": psk,
    }
    version = js_parse_int(params.get("version") or "")
    if version is not None:
        node["version"] = version
    obfs = (params.get("obfs") or "").strip().lower()
    if obfs in ("http", "tls"):
        opts: Json = {"mode": obfs}
        if params.get("obfs-host"):
            opts["host"] = params.get("obfs-host")
        if params.get("obfs-uri"):
            opts["path"] = params.get("obfs-uri")
        node["obfs-opts"] = opts
    for key, source in (("udp", "udp-relay"), ("reuse", "reuse")):
        value = parse_boolish(params.get(source))
        if value is not None:
            node[key] = value
    tfo = parse_boolish(params.get("fast-open"))
    tfo = tfo if tfo is not None else parse_boolish(params.get("tfo"))
    if tfo is not None:
        node["tfo"] = tfo
    shadow_version = js_parse_int(params.get("shadow-tls-version") or "")
    if shadow_version is not None:
        node["shadow-tls-version"] = shadow_version
    for key in ("shadow-tls-sni", "shadow-tls-password"):
        if params.get(key):
            node[key] = params.get(key)
    return normalize_protocol_fields(node)
