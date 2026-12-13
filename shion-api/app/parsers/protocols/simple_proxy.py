"""HTTP / HTTPS / SOCKS4 / SOCKS5 / SSH 以及 Telegram 代理链接。"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    SearchParams,
    decode_base64,
    has_binary_chars,
    js_parse_int,
    parse_boolish,
    parse_json_object,
    parse_json_string_map,
    safe_decode_form,
    safe_decode_uri_component,
)

DEFAULT_PORTS = {"http": 80, "https": 443, "socks4": 1080, "socks5": 1080, "ssh": 22}
SCHEME_MAP = {
    "http": "http",
    "https": "https",
    "socks": "socks5",
    "socks4": "socks4",
    "socks5": "socks5",
    "socks5+tls": "socks5",
    "ssh": "ssh",
}
_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*)://")


def _terminal_enclosed(text: str, open_char: str, close_char: str) -> tuple[str, str | None]:
    if not text.endswith(close_char) or open_char not in text:
        return text, None
    index = text.rindex(open_char)
    enclosed = text[index + 1 : -1]
    if close_char in enclosed:
        return text, None
    return text[:index], enclosed


def strip_meta_suffix(text: str) -> tuple[str, str | None]:
    remaining = text.strip()
    remaining, name = _terminal_enclosed(remaining, "{", "}")
    value, bracket = _terminal_enclosed(remaining, "[", "]")
    ipv6_host = (
        bracket is not None
        and ":" in bracket
        and (
            remaining.startswith("[")
            or bool(re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^/?#@]+@)?\[[^\]]+\]$", remaining))
        )
    )
    if bracket is not None and not ipv6_host:
        remaining = value
    return remaining, name


def _try_decode_token(value: str) -> str | None:
    text = value.strip()
    if not text or not re.fullmatch(r"[A-Za-z0-9+/=_-]+", text):
        return None
    try:
        decoded = decode_base64(text)
    except ParseError:
        return None
    return None if has_binary_chars(decoded) else decoded


def _user_pass(auth: str) -> tuple[str | None, str | None]:
    raw = auth.strip()
    if not raw:
        return None, None
    if ":" not in raw:
        return raw, None
    user, password = raw.split(":", 1)
    return user, password


def _headers_param(value: str) -> dict[str, str] | None:
    raw = value.strip()
    if not raw:
        return None
    if headers := parse_json_string_map(raw):
        return headers
    if parse_json_object(raw) is not None:
        return None
    out: dict[str, str] = {}
    for part in raw.split("|"):
        part = part.strip()
        if ":" not in part:
            continue
        key, item = part.split(":", 1)
        if key.strip():
            out[key.strip()] = item.strip()
    return out or None


def _apply_query(node: Json, params: SearchParams) -> None:
    sni = (params.get("sni") or params.get("peer") or params.get("tls-name") or params.get("tls_name") or "").strip()
    insecure = None
    for key in (
        "skip-cert-verify",
        "skip_cert_verify",
        "allowInsecure",
        "allow_insecure",
        "allow-insecure",
        "insecure",
    ):
        insecure = parse_boolish(params.get(key))
        if insecure is not None:
            break
    verification = parse_boolish(params.get("tls-verification"))
    node_type = node["type"]
    if node_type in ("http", "https", "socks4", "socks5"):
        for key in ("tls", "over-tls"):
            if params.has(key):
                tls = parse_boolish(params.get(key))
                if tls is None:
                    raise ParseError("TLS 布尔字段无效")
                node["tls"] = tls or node.get("tls") is True
        if sni:
            node["sni"] = sni
        if insecure is not None:
            node["skip-cert-verify"] = insecure
        if verification is not None:
            node["skip-cert-verify"] = not verification
    if node_type in ("http", "https"):
        if headers := _headers_param(params.get("headers") or params.get("header") or ""):
            node["headers"] = headers
    if node_type in ("socks4", "socks5"):
        udp = parse_boolish(params.get("udp") or params.get("udp-relay") or params.get("udp_relay"))
        if udp is not None:
            node["udp"] = udp
    if node_type == "ssh":
        if private_key := (
            params.get("private-key") or params.get("private_key") or params.get("privateKey") or ""
        ).strip():
            node["private-key"] = private_key
        host_key = (params.get("host-key") or params.get("host_key") or params.get("hostKey") or "").strip()
        if host_keys := [s.strip() for s in re.split(r"[|,;]+", host_key) if s.strip()] if host_key else []:
            node["host-key"] = host_keys
        if fingerprint := (params.get("server-fingerprint") or params.get("server_fingerprint") or "").strip():
            node["server-fingerprint"] = fingerprint
        idle = (params.get("idle-timeout") or params.get("idle_timeout") or "").strip()
        if idle.isdigit() and idle.isascii():
            node["idle-timeout"] = int(idle)
        algorithms = (params.get("host-key-algorithms") or params.get("host_key_algorithms") or "").strip()
        if algorithms:
            node["host-key-algorithms"] = [s.strip() for s in re.split(r"[|,;]+", algorithms) if s.strip()]
        if insecure is not None:
            node["skip-cert-verify"] = insecure


def _server_port(text: str) -> tuple[str, int | None]:
    if text.startswith("[") and "]" in text:
        end = text.index("]")
        after = text[end + 1 :]
        if after and not after.startswith(":"):
            raise ParseError("无效的端口号")
        return text[1:end], _check_port(js_parse_int(after[1:])) if after else None
    if ":" not in text:
        return text, None
    index = text.rindex(":")
    return text[:index], _check_port(js_parse_int(text[index + 1 :]))


def build_simple_node(
    node_type: str,
    name: str,
    server: str,
    port: int,
    username: str | None = None,
    password: str | None = None,
    tls: bool | None = None,
) -> Json:
    node: Json = {"name": name, "type": node_type, "server": server, "port": port}
    if node_type in ("socks4", "socks5"):
        node["udp"] = node_type == "socks5"
    elif node_type in ("http", "https"):
        node["tls"] = node_type == "https"
    if username:
        node["username"] = username
    if password:
        node["password"] = password
    if tls and node_type in ("socks4", "socks5"):
        node["tls"] = True
    return node


def _check_port(port: int | None) -> int:
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    return port


def _query_of(uri: str) -> SearchParams | None:
    if "?" not in uri:
        return None
    rest = uri[uri.index("?") + 1 :]
    return SearchParams(rest.split("#", 1)[0])


def _hash_name(uri: str) -> str:
    return safe_decode_form(uri[uri.index("#") + 1 :]) if "#" in uri else ""


def _parse_standard(uri: str, proxy_type: str, force_tls: bool) -> Json:
    normalized, raw_suffix = strip_meta_suffix(uri)
    suffix_name = safe_decode_form(raw_suffix) if raw_suffix else ""
    authority = re.split(r"[/?#]", _SCHEME_RE.sub("", normalized, count=1))[0]
    label = proxy_type.upper()

    # subconverter 风格：scheme://BASE64(user:pass@server:port)
    if not authority.startswith("[") and "@" not in authority and ":" not in authority:
        decoded = _try_decode_token(authority)
        if decoded:
            auth_part, _, server_part = decoded.rpartition("@")
            server, port = _server_port(server_part.strip())
            if server and port is not None:
                params = _query_of(normalized)
                query_name = safe_decode_form((params.get("remark") or params.get("remarks") or "") if params else "")
                name = suffix_name or _hash_name(normalized) or query_name or f"{label}-{server}:{port}"
                username, password = _user_pass(auth_part)
                node = build_simple_node(proxy_type, name, server, port, username, password, force_tls)
                if params:
                    _apply_query(node, params)
                return node

    # scheme://server:port:user:pass
    if not authority.startswith("[") and "@" not in authority:
        parts = authority.split(":")
        if len(parts) >= 4:
            server = parts[0]
            port = js_parse_int(parts[1])
            username = safe_decode_uri_component(parts[2]) if parts[2] else None
            joined = ":".join(parts[3:])
            password = safe_decode_uri_component(joined) if joined else None
            if not server:
                raise ParseError("缺少服务器地址")
            port = _check_port(port)
            name = suffix_name or _hash_name(normalized) or f"{label}-{server}:{port}"
            return build_simple_node(proxy_type, name, server, port, username, password, force_tls)

    url = NeutralUrl(normalized)
    server = url.hostname
    port = js_parse_int(url.port or str(443 if force_tls else DEFAULT_PORTS[proxy_type]))
    if not server:
        raise ParseError("缺少服务器地址")
    port = _check_port(port)
    name = suffix_name or safe_decode_form(url.hash[1:]) or f"{label}-{server}:{port}"
    username = safe_decode_uri_component(url.username) if url.username else None
    password = safe_decode_uri_component(url.password) if url.password else None
    if username and not password and proxy_type in ("socks4", "socks5"):
        decoded = _try_decode_token(username)
        if decoded and ":" in decoded and "@" not in decoded:
            username, password = _user_pass(decoded)
    node = build_simple_node(proxy_type, name, server, port, username, password, force_tls)
    _apply_query(node, url.search_params)
    return node


def _parse_naked(text: str, default_type: str) -> Json:
    remaining, raw_name = strip_meta_suffix(text)
    name = safe_decode_uri_component(raw_name) if raw_name else None
    username = password = None
    if "@" in remaining:
        auth, _, server_part = remaining.rpartition("@")
        username, _, pwd = auth.partition(":")
        password = pwd if ":" in auth else None
        server, port = _server_port(server_part)
        port = DEFAULT_PORTS[default_type] if port is None else port
    else:
        parts = remaining.split(":")
        if len(parts) >= 4:
            server, port, username, password = parts[0], js_parse_int(parts[1]), parts[2], ":".join(parts[3:])
        elif len(parts) >= 2:
            server, port = parts[0], js_parse_int(parts[1])
        else:
            raise ParseError("无效的代理格式")
    if not server:
        raise ParseError("缺少服务器地址")
    port = _check_port(port)
    return build_simple_node(
        default_type, name or f"{default_type.upper()}-{server}:{port}", server, port, username, password
    )


def parse_simple_proxy(text: str, default_type: str = "http") -> Json:
    trimmed = text.strip()
    match = _SCHEME_RE.match(trimmed)
    if match:
        scheme = match[1].lower()
        proxy_type = SCHEME_MAP.get(scheme)
        if not proxy_type:
            raise ParseError(f"不支持的协议: {scheme}")
        return _parse_standard(trimmed, proxy_type, scheme == "socks5+tls")
    return _parse_naked(trimmed, default_type)


def parse_socks(uri: str) -> Json:
    match = _SCHEME_RE.match(uri.strip())
    if not match or match[1].lower() not in ("socks5", "socks4", "socks", "socks5+tls"):
        raise ParseError("无效的 SOCKS 链接")
    node = parse_simple_proxy(uri.strip(), "socks5")
    if node["name"] == f"{node['type'].upper()}-{node['server']}:{node['port']}":
        return {**node, "name": f"SOCKS-{node['server']}:{node['port']}"}
    return node


def is_telegram_http_link(link: str) -> bool:
    try:
        parts = urlsplit(link)
    except ValueError:
        return False
    first = parts.path.lstrip("/").split("/")[0].lower()
    return (parts.hostname or "").lower() == "t.me" and first in ("socks", "http", "https")


def parse_telegram_proxy_link(uri: str) -> Json:
    try:
        parts = urlsplit(uri)
    except ValueError as error:
        raise ParseError("无效的 Telegram 代理链接") from error
    if parts.scheme.lower() == "tg":
        kind = (parts.hostname or parts.netloc).lower()
    elif (parts.hostname or "").lower() == "t.me":
        kind = parts.path.lstrip("/").split("/")[0].lower()
    else:
        kind = ""
    if kind not in ("socks", "http", "https"):
        raise ParseError("无效的 Telegram 代理链接")
    params = SearchParams(parts.query)
    server = (params.get("server") or "").strip()
    port = js_parse_int((params.get("port") or "").strip())
    if not server:
        raise ParseError("缺少服务器地址")
    port = _check_port(port)
    username = params.get("user") or None
    password = params.get("pass") or None
    name = params.get("remark") or params.get("remarks") or f"{kind.upper()}-{server}:{port}"
    return build_simple_node("socks5" if kind == "socks" else kind, name, server, port, username, password)
