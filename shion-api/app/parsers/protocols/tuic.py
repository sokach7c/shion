"""TUIC：tuic://uuid:password@server:port 或 tuic://token@server:port。"""

from __future__ import annotations

import re

from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    SearchParams,
    js_parse_int,
    parse_boolish,
    safe_decode_form,
    safe_decode_uri_component,
)

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.IGNORECASE)


def _flag(params: SearchParams, keys: tuple[str, ...]) -> bool:
    return any(params.get(k) in ("1", "true") for k in keys)


def _optional_bool(params: SearchParams, keys: tuple[str, ...]) -> bool | None:
    for key in keys:
        if (value := parse_boolish(params.get(key))) is not None:
            return value
    return None


def _int(params: SearchParams, keys: tuple[str, ...]) -> int | None:
    for key in keys:
        raw = params.get(key)
        if raw and (value := js_parse_int(raw)) is not None:
            return value
    return None


def _pick(params: SearchParams, keys: tuple[str, ...]) -> str | None:
    return next((value.strip() for k in keys if (value := params.get(k)) and value.strip()), None)


def parse_tuic(uri: str) -> Json:
    if not uri.startswith("tuic://"):
        raise ParseError("无效的 TUIC 链接")
    url = NeutralUrl(uri)
    params = url.search_params
    raw_user, raw_pass = safe_decode_uri_component(url.username), safe_decode_uri_component(url.password)
    server = url.hostname
    port = js_parse_int(url.port or "443")
    uuid = (
        raw_user
        if raw_pass
        else raw_user
        if _UUID_RE.match(raw_user.strip())
        else _pick(params, ("uuid", "user", "username"))
    )
    password = raw_pass or _pick(params, ("password", "passwd"))
    token = _pick(params, ("token", "auth", "auth_str", "auth-str")) or (
        raw_user if not raw_pass and not password and raw_user else None
    )
    if not server or (not token and (not uuid or not password)):
        raise ParseError("TUIC 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    node: Json = {
        "name": safe_decode_form(url.hash[1:]) or f"TUIC-{server}:{port}",
        "type": "tuic",
        "server": server,
        "port": port,
    }
    if token:
        node["token"] = token
    else:
        node.update(uuid=uuid, password=password)
    if sni := params.get("sni") or params.get("peer"):
        node["sni"] = sni
    if alpn := [s.strip() for s in (params.get("alpn") or "").split(",") if s.strip()]:
        node["alpn"] = alpn
    if value := _pick(params, ("congestion_control", "congestion-control", "congestionControl")):
        node["congestion-controller"] = value
    if value := _pick(params, ("udp_relay_mode", "udp-relay-mode", "udpRelayMode")):
        node["udp-relay-mode"] = value
    for target in ("request-timeout", "heartbeat-interval", "max-open-streams", "max-idle-time"):
        snake = target.replace("-", "_")
        camel = re.sub(r"-(\w)", lambda m: m[1].upper(), target)
        if (value := _int(params, (target, snake, camel))) is not None:
            node[target] = value
    if _flag(params, ("reduce_rtt", "reduce-rtt", "reduceRtt")):
        node["reduce-rtt"] = True
    if (fast := _optional_bool(params, ("fast-open", "fast_open", "fastOpen", "tfo"))) is not None:
        node["fast-open"] = fast
    if (tfo := _optional_bool(params, ("tfo",))) is not None:
        node["tfo"] = tfo
    if _flag(params, ("allow_insecure", "allowInsecure", "allow-insecure", "insecure")):
        node["skip-cert-verify"] = True
    if _flag(params, ("disable_sni", "disable-sni", "disableSni")):
        node["disable-sni"] = True
    return node
