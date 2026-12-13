"""Trojan：trojan://password@server:port?params#name。"""

from __future__ import annotations

from app.parsers.mihomo import ech_opts_from_share_value, split_ws_path_early_data
from app.parsers.util import (
    Json,
    NeutralUrl,
    ParseError,
    UnsupportedTransport,
    js_parse_int,
    safe_decode_form,
    safe_decode_uri_component,
)


def is_truthy(value: str | None) -> bool:
    return bool(value) and value.strip().lower() in ("1", "true", "yes", "on")


def parse_trojan(uri: str) -> Json:
    if not uri.startswith("trojan://"):
        raise ParseError("无效的 Trojan 链接")
    url = NeutralUrl(uri)
    user, pwd = safe_decode_uri_component(url.username), safe_decode_uri_component(url.password)
    password = f"{user}:{pwd}" if pwd else user
    server = url.hostname
    port = js_parse_int(url.port or "443")
    name = safe_decode_form(url.hash[1:]) or "Trojan 节点"
    if not password or not server:
        raise ParseError("Trojan 配置缺少必要字段")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    params = url.search_params
    network = (
        (
            params.get("type")
            or params.get("network")
            or params.get("net")
            or ("ws" if params.get("ws") in ("1", "true") else "tcp")
        )
        .strip()
        .lower()
    )
    path = params.get("path") or params.get("wspath") or params.get("ws-path") or "/"
    host = params.get("host") or params.get("obfsParam") or params.get("obfs-host") or ""
    fp = (
        params.get("fp")
        or params.get("fingerprint")
        or params.get("client-fingerprint")
        or params.get("clientFingerprint")
        or ""
    ).strip()
    node: Json = {
        "name": name,
        "type": "trojan",
        "server": server,
        "port": port,
        "password": password,
        "udp": True,
        "sni": params.get("sni") or params.get("peer") or server,
    }
    if params.get("ech") is not None:
        node["ech-opts"] = ech_opts_from_share_value((params.get("ech") or "").strip())
    if any(is_truthy(params.get(k)) for k in ("allowInsecure", "allow_insecure", "allow-insecure", "insecure")):
        node["skip-cert-verify"] = True
    if fp:
        node["client-fingerprint"] = fp
    alpn = [s.strip() for s in (params.get("alpn") or "").split(",") if s.strip()]
    if alpn:
        node["alpn"] = alpn
    if network in ("ws", "httpupgrade"):
        node["network"] = "ws"
        ws_path, early = split_ws_path_early_data(path)
        opts: Json = {"path": ws_path}
        if host:
            opts["headers"] = {"Host": host}
        if early is not None:
            opts.update({"early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early})
        if network == "httpupgrade":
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
    elif network == "tcp":
        node["network"] = "tcp"
    else:
        raise UnsupportedTransport("不支持的 Trojan 传输层")
    return node
