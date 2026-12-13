"""VLESS：标准 URI 与 Shadowrocket base64(userinfo@server:port) 格式。"""

from __future__ import annotations

from app.parsers.mihomo import _VLESS_MLKEM_RE as VLESS_MLKEM_RE
from app.parsers.mihomo import (
    ech_opts_from_share_value,
    is_reality_public_key,
    normalize_reality_short_id,
    split_ws_path_early_data,
)
from app.parsers.protocols.vless_xhttp import merge_xhttp_extra
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    SearchParams,
    UnsupportedTransport,
    decode_base64,
    js_parse_int,
    parse_boolish,
    parse_json_object,
    parse_json_string_map,
    safe_decode_form,
    safe_decode_uri_component,
)


def _split(value: str) -> list[str] | None:
    items = [s.strip() for s in (value or "").strip().split(",") if s.strip()]
    return items or None


def _pick(params: SearchParams, keys: list[str]) -> str:
    for key in keys:
        value = params.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _header_map(raw: str) -> dict[str, str] | None:
    value = raw.strip()
    if not value:
        return None
    if headers := parse_json_string_map(value):
        return headers
    if parse_json_object(value) is not None:
        return None
    out: dict[str, str] = {}
    for part in value.split("|"):
        if ":" not in part:
            continue
        key, item = (s.strip() for s in part.split(":", 1))
        if key and item:
            out[key] = item
    return out or None


def _shadowrocket_obfs_param(raw: str) -> Json:
    value = raw.strip()
    if not value:
        return {}
    parsed = parse_json_object(value)
    if parsed is None:
        return {"host": value}
    host = None
    headers: dict[str, str] = {}
    for raw_key, raw_value in parsed.items():
        key = raw_key.strip()
        if not key or not isinstance(raw_value, str):
            continue
        if key.lower() == "host":
            if not host and raw_value.strip():
                host = raw_value.strip()
            continue
        headers[key] = raw_value
    out: Json = {}
    if host:
        out["host"] = host
    if headers:
        out["headers"] = headers
    return out


_REUSE_KEYS = [
    ("max-concurrency", ["max-concurrency", "max_concurrency", "maxConcurrency"]),
    ("max-connections", ["max-connections", "max_connections", "maxConnections"]),
    ("c-max-reuse-times", ["c-max-reuse-times", "c_max_reuse_times", "cMaxReuseTimes"]),
    ("h-max-request-times", ["h-max-request-times", "h_max_request_times", "hMaxRequestTimes"]),
    ("h-max-reusable-secs", ["h-max-reusable-secs", "h_max_reusable_secs", "hMaxReusableSecs"]),
]


def _xhttp_opts(params: SearchParams, fallback_path: str, fallback_host: str) -> Json:
    path = _pick(params, ["xhttp-path", "xhttp_path", "xhttpPath", "path"]) or fallback_path or "/"
    obfs = _shadowrocket_obfs_param(params.get("obfsParam") or "")
    host = _pick(params, ["xhttp-host", "xhttp_host", "xhttpHost", "host"]) or obfs.get("host") or fallback_host
    mode = _pick(params, ["xhttp-mode", "xhttp_mode", "xhttpMode", "mode"])
    explicit = _header_map(_pick(params, ["xhttp-headers", "xhttp_headers", "xhttpHeaders", "headers"]))
    headers = {**(obfs.get("headers") or {}), **(explicit or {})} if obfs.get("headers") or explicit else None
    no_grpc = parse_boolish(_pick(params, ["no-grpc-header", "no_grpc_header", "noGrpcHeader"]))
    padding = _pick(params, ["x-padding-bytes", "x_padding_bytes", "xPaddingBytes"])
    max_post = _pick(params, ["sc-max-each-post-bytes", "sc_max_each_post_bytes", "scMaxEachPostBytes"])
    reuse = {key: value for key, aliases in _REUSE_KEYS if (value := _pick(params, aliases))}
    download: Json = {}
    if value := _pick(params, ["download-path", "download_path", "downloadPath"]):
        download["path"] = value
    if value := _pick(params, ["download-host", "download_host", "downloadHost"]):
        download["host"] = value
    if value := _header_map(_pick(params, ["download-headers", "download_headers", "downloadHeaders"])):
        download["headers"] = value
    legacy: Json = {"path": path}
    if host:
        legacy["host"] = host
    if mode:
        legacy["mode"] = mode
    if headers:
        legacy["headers"] = headers
    if no_grpc is not None:
        legacy["no-grpc-header"] = no_grpc
    if padding:
        legacy["x-padding-bytes"] = padding
    if max_post:
        legacy["sc-max-each-post-bytes"] = max_post
    if reuse:
        legacy["reuse-settings"] = reuse
    if download:
        legacy["download-settings"] = download
    return merge_xhttp_extra(params, legacy)


def _has_standard_authority(raw: str) -> bool:
    authority = raw.split("#", 1)[0].split("?", 1)[0].removesuffix("/")
    at = authority.rfind("@")
    if at <= 0:
        return False
    host_port = authority[at + 1 :]
    if not host_port:
        return False
    if host_port.startswith("["):
        end = host_port.find("]")
        if end == -1:
            return False
        after = host_port[end + 1 :]
        return after.startswith(":") and after[1:].isdigit() and after[1:].isascii()
    colon = host_port.rfind(":")
    return colon > 0 and host_port[colon + 1 :].isdigit() and host_port[colon + 1 :].isascii()


def _normalize_shadowrocket(uri: str) -> tuple[str, bool]:
    raw = uri[len("vless://") :].strip()
    if _has_standard_authority(raw) or "?" not in raw:
        return uri, False
    index = raw.index("?")
    return f"vless://{decode_base64(raw[:index].strip())}{raw[index:]}", True


def _shadowrocket_header(raw: str) -> dict[str, str] | None:
    value = raw.strip()
    if not value:
        return None
    if headers := parse_json_string_map(value):
        return headers
    if parse_json_object(value) is not None:
        return None
    return {"Host": value}


def parse_vless(uri: str) -> Json:
    if not uri.startswith("vless://"):
        raise ParseError("无效的 VLESS 链接")
    normalized_uri, shadowrocket = _normalize_shadowrocket(uri)
    url = NeutralUrl(normalized_uri)
    params = url.search_params
    user, pwd = safe_decode_uri_component(url.username), safe_decode_uri_component(url.password)
    if shadowrocket:
        raw = f"{user}:{pwd}" if pwd else user
        uuid = raw.rsplit(":", 1)[-1]
    else:
        uuid = user
    server = url.hostname
    port = js_parse_int(url.port or "443")
    name = (
        safe_decode_form(url.hash[1:])
        or safe_decode_form(params.get("remarks") or params.get("remark") or "")
        or "VLESS 节点"
    )
    if not uuid or not server:
        raise ParseError("VLESS 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")

    header_type = (
        (params.get("headerType") or params.get("header_type") or params.get("header-type") or "").strip().lower()
    )
    sr_obfs = (params.get("obfs") or "").strip().lower() if shadowrocket else ""
    type_input = (params.get("type") or ("h2" if parse_boolish(params.get("h2")) else "") or sr_obfs or "tcp").strip()
    raw_type = type_input.lower()
    if raw_type == "none":
        network = "tcp"
    elif raw_type in ("websocket", "httpupgrade"):
        network = "ws"
    elif raw_type == "tcp" and header_type == "http":
        network = "http"
    else:
        network = raw_type
    pbk = _pick(params, ["pbk", "public-key", "public_key", "publicKey"])
    explicit_security = (params.get("security") or "").strip().lower()
    implicit_tls = not explicit_security and not pbk and shadowrocket and parse_boolish(params.get("tls")) is True
    security = explicit_security or ("reality" if pbk else "tls" if implicit_tls else "none")
    if security not in ("none", "tls", "reality") or (pbk and security != "reality"):
        raise ParseError("VLESS security 无效")
    if security == "reality" and not is_reality_public_key(pbk):
        raise ParseError("Reality 缺少有效公钥")
    flow = (params.get("flow") or "").strip() or None
    if not flow and shadowrocket:
        flow = {"1": "xtls-rprx-direct", "2": "xtls-rprx-vision"}.get(params.get("xtls") or "")
    sni = params.get("sni") or params.get("peer") or ""
    fingerprint = _pick(params, ["fp", "fingerprint", "client-fingerprint", "clientFingerprint"])
    encryption = (params.get("encryption") or params.get("flow-encryption") or "").strip()
    packet_encoding = (
        params.get("packet-encoding") or params.get("packet_encoding") or params.get("packetEncoding") or ""
    ).strip()
    path = params.get("path") or "/"
    host = params.get("host") or params.get("obfsParam") or params.get("obfs-host") or ""
    allow_insecure = (
        any(
            parse_boolish(params.get(k)) is True
            for k in ("allowInsecure", "allow_insecure", "allow-insecure", "insecure")
        )
        or parse_boolish(params.get("tls-verification")) is False
    )
    if network not in ("tcp", "ws", "grpc", "h2", "http", "xhttp"):
        raise UnsupportedTransport("不支持的 VLESS 传输层")

    node: Json = {
        "name": name,
        "type": "vless",
        "server": server,
        "port": port,
        "uuid": uuid,
        "udp": True,
        "tls": security in ("tls", "reality"),
    }
    if params.get("ech") is not None:
        if security != "tls":
            raise ParseError("VLESS 启用 ECH 需要 security=tls（不支持 Reality）")
        node["ech-opts"] = ech_opts_from_share_value((params.get("ech") or "").strip())
    if allow_insecure:
        node["skip-cert-verify"] = True
    tfo = parse_boolish(_pick(params, ["tfo", "fast-open", "fast_open", "fastOpen"]))
    if tfo is not None:
        node["tfo"] = tfo
    if sni:
        node["servername"] = sni
    if flow:
        node["flow"] = flow
    if encryption:
        node["encryption"] = encryption
    if packet_encoding:
        node["packet-encoding"] = packet_encoding
    if alpn := _split(params.get("alpn") or ""):
        node["alpn"] = alpn
    if fingerprint:
        node["client-fingerprint"] = fingerprint
    elif implicit_tls:
        node["client-fingerprint"] = "chrome"
    for key in ("pcs", "pqv"):
        if params.get(key):
            node[key] = params.get(key)

    if security == "reality":
        short_id = normalize_reality_short_id(_pick(params, ["sid", "short-id", "short_id", "shortId"]))
        support_keys = ["support-x25519mlkem768", "support_x25519mlkem768", "supportX25519MLKEM768"]
        if any(params.has(k) for k in support_keys):
            support = parse_boolish(_pick(params, support_keys))
        else:
            support = True if is_reality_public_key(pbk) and VLESS_MLKEM_RE.match(encryption) else None
        reality: Json = {}
        if pbk:
            reality["public-key"] = pbk
        if short_id:
            reality["short-id"] = short_id
        if pbk and support is not None:
            reality["support-x25519mlkem768"] = support
        if spider := params.get("spx") or "":
            reality["_spider-x"] = spider
        if reality:
            node["reality-opts"] = reality
        node["client-fingerprint"] = fingerprint or "chrome"

    fronting = bool(node["tls"] and sni and sni != server)
    if network == "ws":
        node["network"] = "ws"
        ws_path, early = split_ws_path_early_data(path or "/")
        direct_host = (_split(host) or [None])[0]
        sr_headers = (
            _shadowrocket_header(params.get("obfsParam") or "") if shadowrocket and params.get("obfsParam") else None
        )
        headers = sr_headers or ({"Host": direct_host} if direct_host else None)
        opts: Json = {"path": ws_path or "/"}
        if headers:
            opts["headers"] = headers
        if early is not None:
            opts.update({"early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early})
        if (params.get("type") or "").strip().lower() == "httpupgrade":
            opts.update({"v2ray-http-upgrade": True, "v2ray-http-upgrade-fast-open": True})
        node["ws-opts"] = opts
    elif network == "grpc":
        node["network"] = "grpc"
        grpc: Json = {
            "grpc-service-name": params.get("serviceName")
            or params.get("service_name")
            or params.get("service-name")
            or path.removeprefix("/")
        }
        if params.get("mode"):
            grpc["_grpcType"] = params.get("mode")
        if params.get("authority"):
            grpc["_grpcAuthority"] = params.get("authority")
        node["grpc-opts"] = grpc
    elif network == "http":
        node["network"] = "http"
        hosts = _split(host) or ([sni] if fronting else None)
        opts = {"method": ((params.get("method") or "GET").strip() or "GET").upper(), "path": _split(path) or ["/"]}
        if hosts:
            opts["headers"] = {"Host": hosts}
        node["http-opts"] = opts
    elif network == "h2":
        node["network"] = "h2"
        hosts = _split(host) or ([sni] if fronting else None)
        node["h2-opts"] = {"host": hosts, "path": path or "/"} if hosts else {"path": path or "/"}
    elif network == "xhttp":
        node["network"] = "xhttp"
        node["xhttp-opts"] = _xhttp_opts(params, path or "/", params.get("obfs-host") or "")
    else:
        node["network"] = "tcp"
    return node
