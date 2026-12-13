"""VMess：base64(json)、URI、Quantumult、Shadowrocket、标准 VMess、Kitsunebi 格式。"""

from __future__ import annotations

import json
import re
from typing import Any

from app.parsers.mihomo import ech_opts_from_share_value, split_ws_path_early_data
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    SearchParams,
    UnsupportedTransport,
    decode_base64,
    is_record,
    js_number_text,
    js_parse_int,
    parse_boolish,
    safe_decode_form,
    safe_decode_uri_component,
)

DINGTALK_USER_AGENT = "DingTalk/50636215 CFNetwork/3826.600.41 Darwin/24.6.0"


def has_dingtalk_host(hosts: list[str] | None) -> bool:
    return bool(hosts) and any(re.search(r"(^|\.)dingtalk\.com$", h.strip(), re.IGNORECASE) for h in hosts)


def normalize_http_method(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        return "GET"
    upper = value.strip().upper()
    return upper if re.fullmatch(r"[A-Z][A-Z0-9-]*", upper) else "GET"


def normalize_header_key(key: str) -> str:
    text = key.strip()
    return {"host": "Host", "user-agent": "User-Agent", "connection": "Connection"}.get(text.lower(), text)


def parse_header_record(value: Any) -> dict[str, list[str]] | None:
    if not is_record(value):
        return None
    out: dict[str, list[str]] = {}
    for raw_key, raw in value.items():
        key = normalize_header_key(str(raw_key))
        if not key:
            continue
        if isinstance(raw, list):
            values = [v.strip() for v in raw if isinstance(v, str) and v.strip()]
        elif isinstance(raw, str):
            values = [raw.strip()] if raw.strip() else []
        elif isinstance(raw, bool):
            values = ["true" if raw else "false"]
        elif isinstance(raw, (int, float)):
            values = [js_number_text(raw)]
        else:
            values = []
        if values:
            out[key] = values
    return out or None


def split_list(value: Any) -> list[str] | None:
    text = _text(value).strip()
    items = [item.strip() for item in text.split(",") if item.strip()] if text else []
    return items or None


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return js_number_text(value)
    return value if isinstance(value, str) else ""


def pick_string(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def strip_outer_quotes(value: str) -> str:
    return re.sub(r"^['\"]|['\"]$", "", value.strip())


def pick_query(params: SearchParams, *keys: str) -> str | None:
    for key in keys:
        value = params.get(key)
        if value:
            return value
    return None


def parse_obfs_header_host(raw: str | None) -> str | None:
    if not raw:
        return None
    decoded = safe_decode_form(strip_outer_quotes(raw))
    match = re.search(r"Host:\s*([^,;\s]+)", decoded, re.IGNORECASE)
    return (match[1].strip() if match else "") or decoded or None


def _boolish(value: Any) -> bool | None:
    return None if isinstance(value, str) and not value.strip() else parse_boolish(value)


def _split_hash(raw: str) -> tuple[str, str]:
    if "#" not in raw:
        return raw, ""
    index = raw.index("#")
    return raw[:index], safe_decode_form(raw[index + 1 :])


_SHADOWROCKET_RE = re.compile(r"(^[^:]+?):([^:]+?)@(.+):(\d+)$")


def _looks_shadowrocket(content: str) -> bool:
    index = content.find("?")
    if index <= 0:
        return False
    base = content[:index].removesuffix("/")
    if not base or "@" in base:
        return False
    try:
        return bool(_SHADOWROCKET_RE.search(decode_base64(base)))
    except ParseError:
        return False


def _shadowrocket(uri: str) -> Json:
    raw, remarks = _split_hash(uri[8:].strip())
    if "?" not in raw:
        raise ParseError("无效的 Shadowrocket VMess 链接")
    index = raw.index("?")
    match = _SHADOWROCKET_RE.search(decode_base64(raw[:index].removesuffix("/")))
    if not match:
        raise ParseError("无效的 Shadowrocket VMess 基础信息")
    cipher, uuid, server, port = match.groups()
    server = server.removeprefix("[").removesuffix("]")
    params = SearchParams(raw[index + 1 :])
    obfs = (pick_query(params, "obfs") or "").lower()
    network = "ws" if obfs == "websocket" else pick_query(params, "network", "type", "net") or "tcp"
    tls = obfs == "wss" or _boolish(pick_query(params, "tls")) is True or pick_query(params, "security") == "tls"
    config: Json = {
        "ps": remarks or safe_decode_form(pick_query(params, "remarks", "remark") or "") or f"VMess {server}:{port}",
        "add": server,
        "port": port,
        "id": uuid,
        "aid": pick_query(params, "aid", "alterId", "alter_id") or "0",
        "scy": cipher,
        "net": network,
        "host": pick_query(params, "host") or pick_query(params, "obfsParam"),
        "path": pick_query(params, "path", "wspath") or ("/" if network == "ws" else None),
        "tls": "tls" if tls else None,
        "sni": pick_query(params, "sni", "peer"),
        "alpn": pick_query(params, "alpn"),
        "fp": pick_query(params, "fp", "fingerprint", "client-fingerprint", "clientFingerprint"),
        "allowInsecure": pick_query(params, "allowInsecure", "allow_insecure", "allow-insecure", "insecure"),
    }
    if params.has("ech"):
        config["ech"] = params.get("ech") or ""
    return config


_STANDARD_RE = re.compile(r"^[a-z]+(?:\+[a-z]+)?:[^@\s]+-\d+@[^\s]+:\d+", re.IGNORECASE)


def _standard_parts(value: str) -> Json | None:
    query = value.split("?", 1)[1] if "?" in value else ""
    base = value.split("?", 1)[0].removesuffix("/")
    if base.find(":") <= 0:
        return None
    tag, rest = base.split(":", 1)
    network, _, tls_tag = tag.partition("+")
    if not network.isalpha() or not network.isascii() or (tls_tag and not (tls_tag.isalpha() and tls_tag.isascii())):
        return None
    if rest.find("@") <= 0:
        return None
    identity, host_port = rest.split("@", 1)
    if identity.rfind("-") <= 0:
        return None
    uuid, aid = identity.rsplit("-", 1)
    if not uuid or "@" in uuid or re.search(r"\s", uuid) or not (aid.isdigit() and aid.isascii()):
        return None
    if host_port.rfind(":") <= 0:
        return None
    server, port = host_port.rsplit(":", 1)
    server = server.removeprefix("[").removesuffix("]")
    if not server or not (port.isdigit() and port.isascii()):
        return None
    return {
        "network": network,
        "tls": tls_tag,
        "uuid": uuid,
        "aid": aid,
        "server": server,
        "port": port,
        "query": query,
    }


def _standard(uri: str) -> Json:
    raw, remarks = _split_hash(uri[8:].strip())
    parts = _standard_parts(raw)
    if not parts:
        raise ParseError("无效的标准 VMess 链接")
    params = SearchParams(parts["query"])
    network = parts["network"].lower()
    tls = bool(parts["tls"].strip()) or _boolish(pick_query(params, "tls")) is True
    host = pick_query(params, "host", "wsHost", "ws.host") or parse_obfs_header_host(pick_query(params, "obfsParam"))
    path = pick_query(params, "path", "wspath", "ws-path", "serviceName", "service_name")
    if network in ("tcp", "kcp"):
        header_type = pick_query(params, "type")
    elif network == "quic":
        header_type = pick_query(params, "security")
    else:
        header_type = None
    config: Json = {
        "ps": remarks or f"{parts['server']}:{parts['port']}",
        "add": parts["server"],
        "port": parts["port"],
        "id": parts["uuid"],
        "aid": parts["aid"],
        "scy": pick_query(params, "scy", "cipher", "encryption") or "auto",
        "net": network,
        "type": header_type,
        "host": pick_query(params, "type") if network == "quic" else host,
        "path": pick_query(params, "key") if network == "quic" else path,
        "tls": "tls" if tls else None,
        "sni": pick_query(params, "sni", "peer"),
        "alpn": pick_query(params, "alpn"),
        "fp": pick_query(params, "fp", "fingerprint", "client-fingerprint", "clientFingerprint"),
        "allowInsecure": pick_query(params, "allowInsecure", "allow_insecure", "allow-insecure", "insecure"),
        "mode": pick_query(params, "mode"),
        "authority": pick_query(params, "authority"),
    }
    if params.has("ech"):
        config["ech"] = params.get("ech") or ""
    return config


def _kitsunebi(uri: str) -> Json:
    raw, remarks = _split_hash(uri[9:].strip())
    base, _, addition = raw.partition("?")
    if base.find("@") <= 0:
        raise ParseError("无效的 Kitsunebi VMess 链接")
    uuid, host_port = base.split("@", 1)
    if host_port.find(":") <= 0:
        raise ParseError("无效的 Kitsunebi VMess 链接")
    url = NeutralUrl(uri)
    server, port, path = url.hostname, url.port, url.pathname
    params = SearchParams(addition)
    config: Json = {
        "ps": remarks or f"{server}:{port}",
        "add": server,
        "port": port,
        "id": uuid,
        "aid": "0",
        "scy": "auto",
        "net": pick_query(params, "network", "type", "net") or "tcp",
        "host": pick_query(params, "ws.host", "host"),
        "path": path or pick_query(params, "path", "wspath"),
        "tls": "tls" if _boolish(pick_query(params, "tls")) is True else None,
        "sni": pick_query(params, "sni", "peer"),
    }
    if params.has("ech"):
        config["ech"] = params.get("ech") or ""
    return config


def _quantumult(decoded: str) -> Json:
    parts = [part.strip() for part in decoded.split(",") if part.strip()]
    if len(parts) < 5:
        raise ParseError("无效的 Quantumult VMess 配置")
    params: dict[str, str] = {}
    for part in parts:
        if "=" in part:
            key, value = part.split("=", 1)
            params[key.strip()] = value.strip()
    obfs = (params.get("obfs") or "").lower()
    obfs_header = params.get("obfs-header") or params.get("obfs_header") or ""
    obfs_path = params.get("obfs-path") or params.get("obfs_path")
    return {
        "ps": parts[0].split("=")[0].strip() or "VMess 节点",
        "add": parts[1],
        "port": parts[2],
        "scy": parts[3] or "auto",
        "id": strip_outer_quotes(parts[4]),
        "aid": params.get("aid") or params.get("alterId") or params.get("alter_id") or "0",
        "net": "ws" if obfs in ("ws", "wss") else "http" if obfs == "http" else "tcp",
        "host": parse_obfs_header_host(obfs_header) or params.get("obfs-host") or params.get("obfs_host") or None,
        "path": safe_decode_form(strip_outer_quotes(obfs_path)) if obfs_path else None,
        "tls": "tls" if obfs == "wss" else None,
        "allowInsecure": params.get("allowInsecure")
        or params.get("allow_insecure")
        or ("true" if params.get("tls-verification") == "false" else None),
    }


def _uri_style(uri: str) -> Json:
    url = NeutralUrl(uri)
    params = url.search_params
    network_raw = pick_string(params.get("type") or params.get("net")).lower() or "tcp"
    network = "tcp" if network_raw == "none" else network_raw
    header_type = pick_string(
        params.get("headerType") or params.get("header_type") or params.get("header-type")
    ).lower()
    security = pick_string(params.get("security")).lower()
    tls = security in ("tls", "reality") or _boolish(params.get("tls")) is True
    service_name = params.get("serviceName") or params.get("service_name") or params.get("service-name") or ""
    path = params.get("path") or "/"
    remark = params.get("remark") or params.get("remarks") or ""
    config: Json = {
        "ps": safe_decode_form(url.hash[1:]) or safe_decode_form(remark) or "VMess 节点",
        "add": url.hostname,
        "port": url.port or ("443" if tls else "80"),
        "id": safe_decode_uri_component(url.username) or pick_string(params.get("id")),
        "aid": params.get("aid") or params.get("alterId") or params.get("alter_id") or "0",
        "scy": params.get("encryption") or params.get("scy") or params.get("cipher") or "auto",
        "net": "tcp" if header_type == "http" else network,
        "type": "http" if header_type == "http" else None,
        "host": params.get("host") or None,
        "edge": params.get("edge") or None,
        "path": (service_name or path.removeprefix("/")) if network == "grpc" else path,
        "method": params.get("method") or None,
        "tls": "tls" if tls else None,
        "sni": params.get("sni") or params.get("peer") or None,
        "alpn": params.get("alpn") or None,
        "fp": params.get("fp")
        or params.get("fingerprint")
        or params.get("client-fingerprint")
        or params.get("clientFingerprint")
        or None,
        "allowInsecure": params.get("allowInsecure")
        or params.get("allow_insecure")
        or params.get("allow-insecure")
        or params.get("insecure")
        or None,
        "serviceName": service_name or None,
        "packetEncoding": params.get("packet-encoding")
        or params.get("packet_encoding")
        or params.get("packetEncoding")
        or None,
        "authenticatedLength": params.get("authenticated-length")
        or params.get("authenticated_length")
        or params.get("authenticatedLength")
        or None,
        "globalPadding": params.get("global-padding")
        or params.get("global_padding")
        or params.get("globalPadding")
        or None,
    }
    if params.has("ech"):
        config["ech"] = params.get("ech") or ""
    return config


def _normalize_transport(raw_net: str) -> tuple[str, bool]:
    raw = (raw_net or "tcp").strip().lower() or "tcp"
    normalized = {"none": "tcp", "websocket": "ws"}.get(raw, raw)
    if normalized == "httpupgrade":
        return "ws", True
    if normalized not in ("tcp", "ws", "grpc", "h2", "http"):
        raise UnsupportedTransport("不支持的 VMess 传输层")
    return normalized, False


def _first(*values: Any) -> Any:
    return next((v for v in values if v is not None), None)


def build_node_from_config(config: Json) -> Json:
    server = _text(config.get("add"))
    port = js_parse_int(_text(config.get("port")))
    uuid = _text(config.get("id"))
    alter_id = js_parse_int(_text(config.get("aid")) or "0") or 0
    cipher = _text(config.get("scy")) or _text(config.get("encryption")) or "auto"
    transport_raw, is_http_upgrade = _normalize_transport(pick_string(_text(config.get("net")) or "tcp") or "tcp")
    raw_tls = config.get("tls")
    tls = True if raw_tls == "tls" else False if raw_tls in (None, "", "none") else parse_boolish(raw_tls)
    if tls is None:
        raise ParseError("VMess TLS 字段无效")
    host_text = _text(config.get("host"))
    sni = _text(config.get("sni")) or (host_text.split(",")[0].strip() if host_text else "")
    fronting = bool(tls and sni and sni != server)
    if not server or not port or not uuid:
        raise ParseError("VMess 配置缺少必要字段")
    if not 0 < port <= 65535:
        raise ParseError("无效的端口号")

    node: Json = {
        "name": _text(config.get("ps")) or "VMess 节点",
        "type": "vmess",
        "server": server,
        "port": port,
        "uuid": uuid,
        "alterId": alter_id,
        "cipher": cipher,
        "udp": True,
        "tls": tls,
    }
    if sni:
        node["servername"] = sni
    if packet := pick_string(config.get("packet-encoding")) or pick_string(config.get("packetEncoding")):
        node["packet-encoding"] = packet
    for key, alias in (("authenticated-length", "authenticatedLength"), ("global-padding", "globalPadding")):
        value = _boolish(_first(config.get(key), config.get(alias)))
        if value is not None:
            node[key] = value
    if fp := pick_string(config.get("fp")):
        node["client-fingerprint"] = fp
    if alpn := split_list(config.get("alpn")):
        node["alpn"] = alpn
    if _boolish(config.get("allowInsecure")):
        node["skip-cert-verify"] = True
    if "ech" in config:
        if not tls:
            raise ParseError("VMess 启用 ECH 需要 TLS（security=tls）")
        node["ech-opts"] = ech_opts_from_share_value(pick_string(config.get("ech")))

    http_hosts = split_list(host_text) or ([sni] if fronting else None)
    path_text = _text(config.get("path"))
    http_paths = split_list(path_text) or ["/"]
    ua = DINGTALK_USER_AGENT if has_dingtalk_host(http_hosts) else None
    edge = _text(config.get("edge")).strip()
    transport = "http" if transport_raw == "tcp" and config.get("type") == "http" else transport_raw

    if transport == "ws":
        node["network"] = "ws"
        ws_path, early = split_ws_path_early_data(path_text or "/")
        ws_host = (split_list(host_text) or [None])[0]
        headers: Json = {}
        if ws_host:
            headers["Host"] = ws_host
        if edge:
            headers["Edge"] = edge
        if ua:
            headers["User-Agent"] = ua
        if is_http_upgrade or ws_path != "/" or headers or early is not None:
            opts: Json = {"path": ws_path}
            if headers:
                opts["headers"] = headers
            if early is not None:
                opts.update({"early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early})
            if is_http_upgrade:
                opts.update({"v2ray-http-upgrade": True, "v2ray-http-upgrade-fast-open": True})
            node["ws-opts"] = opts
    elif transport == "h2":
        node["network"] = "h2"
        h2: Json = {"path": path_text or "/"}
        if hosts := split_list(host_text):
            h2 = {"host": hosts, **h2}
        node["h2-opts"] = h2
    elif transport == "grpc":
        node["network"] = "grpc"
        grpc: Json = {"grpc-service-name": pick_string(config.get("serviceName")) or path_text}
        if mode := pick_string(config.get("mode")):
            grpc["_grpcType"] = mode
        if authority := pick_string(config.get("authority")):
            grpc["_grpcAuthority"] = authority
        node["grpc-opts"] = grpc
    elif transport == "http":
        node["network"] = "http"
        merged = dict(parse_header_record(config.get("headers")) or {})
        if http_hosts and "Host" not in merged:
            merged["Host"] = http_hosts
        if edge and "Edge" not in merged:
            merged["Edge"] = [edge]
        if ua and "User-Agent" not in merged:
            merged["User-Agent"] = [ua]
        opts = {"method": normalize_http_method(config.get("method")), "path": http_paths}
        if merged:
            opts["headers"] = merged
        node["http-opts"] = opts
    else:
        node["network"] = "tcp"
    return node


def _compact(config: Json) -> Json:
    return {k: v for k, v in config.items() if v is not None}


def parse_vmess(uri: str) -> Json:
    if not uri.startswith(("vmess://", "vmess1://")):
        raise ParseError("无效的 VMess 链接")
    if uri.startswith("vmess1://"):
        return build_node_from_config(_compact(_kitsunebi(uri)))
    content = uri[8:].strip()
    if _STANDARD_RE.match(content):
        return build_node_from_config(_compact(_standard(uri)))
    if _looks_shadowrocket(content):
        return build_node_from_config(_compact(_shadowrocket(uri)))
    if "@" in content or "?" in content:
        return build_node_from_config(_compact(_uri_style(uri)))
    without_hash, remarks = _split_hash(content)
    try:
        decoded = decode_base64(without_hash)
    except ParseError as error:
        raise ParseError("无法解码 VMess 链接") from error
    try:
        config = json.loads(decoded)
    except ValueError:
        if not re.search(r"=\s*vmess", decoded, re.IGNORECASE):
            raise ParseError("无效的 VMess JSON 格式") from None
        config = _compact(_quantumult(decoded))
    if not is_record(config):
        raise ParseError("无效的 VMess JSON 格式")
    if remarks:
        config = {**config, "ps": remarks}
    return build_node_from_config(config)
