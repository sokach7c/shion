"""Hysteria v1：hysteria:// 或 hy://。"""

from __future__ import annotations

import re

from app.parsers.util import Json, NeutralUrl, ParseError, js_parse_int, parse_boolish, safe_decode_form


def parse_hysteria(uri: str) -> Json:
    if not uri.startswith(("hysteria://", "hy://")):
        raise ParseError("无效的 Hysteria 链接")
    url = NeutralUrl(re.sub(r"^hy://", "hysteria://", uri))
    params = url.search_params
    server = url.hostname
    port = js_parse_int(url.port or "443")
    if not server:
        raise ParseError("Hysteria 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    node: Json = {
        "name": safe_decode_form(url.hash[1:]) or f"Hysteria {server}:{port}",
        "type": "hysteria",
        "server": server,
        "port": port,
        "protocol": params.get("protocol") or "udp",
    }
    auth = params.get("auth") or params.get("auth_str") or params.get("auth-str") or params.get("password") or ""
    if auth.strip():
        node["auth-str"] = auth.strip()
    if sni := params.get("sni") or params.get("peer"):
        node["sni"] = sni
    insecure = parse_boolish(params.get("insecure"))
    insecure = insecure if insecure is not None else parse_boolish(params.get("allowInsecure"))
    if insecure is not None:
        node["skip-cert-verify"] = insecure
    if alpn := [s.strip() for s in (params.get("alpn") or "").split(",") if s.strip()]:
        node["alpn"] = alpn
    for target, keys in (
        ("up", ("upmbps", "up")),
        ("down", ("downmbps", "down")),
        ("ports", ("mport", "ports")),
        ("obfs", ("obfsParam", "obfs-param")),
    ):
        if value := next((params.get(k) for k in keys if params.get(k)), None):
            node[target] = value
    if params.get("obfs") is not None:
        node["_obfs"] = params.get("obfs")
    fast_raw = next((params.get(k) for k in ("fast-open", "fast_open", "fastOpen") if params.get(k) is not None), None)
    if (fast := parse_boolish(fast_raw)) is not None:
        node["fast-open"] = fast
    if (tfo := parse_boolish(params.get("tfo"))) is not None:
        node["tfo"] = tfo
    return node
