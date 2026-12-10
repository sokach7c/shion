"""AnyTLS：anytls://password@server:port?params#name（含 base64 userinfo 变体）。"""

from __future__ import annotations

import re

from app.parsers.mihomo import ech_opts_from_share_value
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    SearchParams,
    decode_base64,
    js_parse_int,
    safe_decode_form,
    safe_decode_uri_component,
)

_REALITY_PARAMS = ("pbk", "sid", "spx", "public-key", "public_key", "publicKey", "short-id", "short_id", "shortId")
_TRANSPORT_PARAMS = ("serviceName", "service_name", "service-name", "authority", "host", "path", "seed", "mode")


def _normalize_encoded_userinfo(uri: str) -> tuple[str, bool]:
    raw = uri[len("anytls://") :].strip()
    if "@" in raw.split("#", 1)[0].split("?", 1)[0].removesuffix("/") or "?" not in raw:
        return uri, False
    index = raw.index("?")
    token = raw[:index].strip()
    if not re.fullmatch(r"[A-Za-z0-9+/=_-]+", token):
        return uri, False
    return f"anytls://{decode_base64(token)}{raw[index:]}", True


def _int_param(params: SearchParams, keys: tuple[str, ...]) -> int | None:
    for key in keys:
        raw = params.get(key)
        if raw and (value := js_parse_int(raw)) is not None:
            return value
    return None


def _check_unsupported(params: SearchParams) -> None:
    security = (params.get("security") or "").strip().lower()
    if security == "reality":
        raise ParseError("AnyTLS 不支持 security=reality / reality-opts（Mihomo 不支持）")
    if security not in ("", "tls", "none"):
        raise ParseError(f"AnyTLS 不支持 security={params.get('security')}")
    type_raw = (params.get("type") or params.get("network") or params.get("transport") or "").strip()
    if type_raw.lower() not in ("", "tcp", "none"):
        raise ParseError(f"AnyTLS 不支持 type={type_raw}（Mihomo 仅支持纯 TCP）")
    header = (params.get("headerType") or params.get("header_type") or params.get("header-type") or "").strip().lower()
    if header and header != "none":
        raise ParseError(f"AnyTLS 不支持 headerType={header}（仅支持纯 TCP）")
    if found := [k for k in _REALITY_PARAMS if params.has(k)]:
        raise ParseError(f"AnyTLS 不支持 Reality 参数: {', '.join(found)}")
    if found := [k for k in _TRANSPORT_PARAMS if params.has(k)]:
        raise ParseError(f"AnyTLS 不支持传输层参数: {', '.join(found)}（Mihomo 仅支持纯 TCP）")


def parse_anytls(uri: str) -> Json:
    if not uri.startswith("anytls://"):
        raise ParseError("无效的 AnyTLS 链接")
    normalized, encoded = _normalize_encoded_userinfo(uri)
    url = NeutralUrl(normalized)
    params = url.search_params
    user, pwd = safe_decode_uri_component(url.username), safe_decode_uri_component(url.password)
    if user or pwd:
        merged = f"{user}:{pwd}" if pwd else user
        password = merged.rsplit(":", 1)[-1] if encoded else merged
    else:
        password = (
            params.get("password") or params.get("auth") or params.get("auth_str") or params.get("auth-str") or ""
        ).strip()
    server = url.hostname
    port = js_parse_int(url.port or "443")
    name = (
        safe_decode_form(url.hash[1:])
        or safe_decode_form(params.get("remarks") or params.get("remark") or "")
        or f"AnyTLS-{server}:{port}"
    )
    if not password or not server:
        raise ParseError("AnyTLS 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    _check_unsupported(params)
    udp_raw = (params.get("udp") or "").strip().lower()
    node: Json = {
        "name": name,
        "type": "anytls",
        "server": server,
        "port": port,
        "password": password,
        "udp": udp_raw not in ("0", "false"),
    }
    if params.has("ech"):
        node["ech-opts"] = ech_opts_from_share_value((params.get("ech") or "").strip())
    if sni := params.get("sni") or params.get("peer") or params.get("serverName") or params.get("servername") or server:
        node["sni"] = sni
    if any(params.get(k) in ("1", "true") for k in ("allowInsecure", "allow_insecure", "insecure")):
        node["skip-cert-verify"] = True
    if fp := (
        params.get("fp")
        or params.get("fingerprint")
        or params.get("client-fingerprint")
        or params.get("clientFingerprint")
        or ""
    ).strip():
        node["client-fingerprint"] = fp
    if alpn := [s.strip() for s in (params.get("alpn") or "").split(",") if s.strip()]:
        node["alpn"] = alpn
    for key in ("pcs", "pqv"):
        if params.get(key):
            node[key] = params.get(key)
    for target, keys in (
        ("idle-session-check-interval", ("idle-session-check-interval", "idleSessionCheckInterval")),
        ("idle-session-timeout", ("idle-session-timeout", "idleSessionTimeout")),
        ("min-idle-session", ("min-idle-session", "minIdleSession")),
    ):
        value = _int_param(params, keys)
        if value is not None:
            node[target] = value
    if scheme := (
        params.get("padding-scheme") or params.get("paddingScheme") or params.get("padding_scheme") or ""
    ).strip():
        node["padding-scheme"] = scheme
    return node
