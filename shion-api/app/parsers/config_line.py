"""Surge / Loon / Quantumult X 风格的单行节点配置：name = type, host, port, k=v..."""

from __future__ import annotations

import re
from typing import Any

from app.parsers.mihomo import split_ws_path_early_data
from app.parsers.util import Json, ParseError, is_record, js_parse_int, parse_boolish

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.IGNORECASE)
_LINE_RE = re.compile(r"^[^#=\r\n][^=\r\n]*=\s*[a-zA-Z0-9_-]+\s*,")


def boolish(value: str | None) -> bool | None:
    return parse_boolish(value) if value and value.strip() else None


def strip_quotes(value: str) -> str:
    return re.sub(r"^['\"]|['\"]$", "", value.strip())


def looks_like_config_line(line: str) -> bool:
    return bool(_LINE_RE.match(line.strip()))


def tokenize_config_line(line: str) -> tuple[str, str, str, int, dict[str, str], list[str]]:
    index = line.find("=")
    if index <= 0:
        raise ParseError("无效的配置行格式")
    name = strip_quotes(line[:index])
    tokens: list[str] = []
    start = index + 1
    quote = ""
    for position in range(start, len(line)):
        char = line[position]
        if quote:
            if char == quote and line[position - 1] != "\\":
                quote = ""
        elif char in "'\"" and (position == start or line[position - 1] in "= \t"):
            quote = char
        elif char == ",":
            tokens.append(line[start:position].strip())
            start = position + 1
    if quote:
        raise ParseError("配置行引号未闭合")
    tokens.append(line[start:].strip())
    if len(tokens) < 3:
        raise ParseError("配置行缺少类型/地址/端口")
    kind = tokens[0].lower()
    host = strip_quotes(tokens[1])
    port_text = strip_quotes(tokens[2])
    if not host or not (port_text.isdigit() and port_text.isascii()) or not 1 <= int(port_text) <= 65535:
        raise ParseError("配置行中的地址或端口无效")
    params: dict[str, str] = {}
    extras: list[str] = []
    for token in tokens[3:]:
        if "=" not in token or token.startswith(("'", '"')):
            extras.append(strip_quotes(token))
            continue
        key, value = token.split("=", 1)
        key = key.strip().lower()
        if key:
            value = strip_quotes(value)
            if (
                key in ("tls", "over-tls", "tls-verification", "skip-cert-verify", "insecure")
                and parse_boolish(value) is None
            ):
                raise ParseError("TLS 布尔字段无效")
            params[key] = value
            params.setdefault(key.replace("_", "-"), value)
            params.setdefault(key.replace("-", "_"), value)
    return name, kind, host, int(port_text), params, extras


def string_list(value: str | None) -> list[str] | None:
    items = [s.strip() for s in (value or "").split(",") if s.strip()]
    return items or None


def ws_headers(value: str | None) -> dict[str, str] | None:
    if not value:
        return None
    out: dict[str, str] = {}
    for pair in value.split("|"):
        if ":" not in pair:
            continue
        key, item = pair.split(":", 1)
        key, item = strip_quotes(key).strip(), strip_quotes(item).strip()
        if key and item:
            out[key] = item
    return out or None


def int_param(value: str | None) -> int | None:
    return js_parse_int(value) if value else None


def infer_skip_cert_verify(params: dict[str, str]) -> bool | None:
    if (direct := boolish(params.get("skip-cert-verify"))) is not None:
        return direct
    allow = boolish(
        params.get("allow-insecure")
        or params.get("allow_insecure")
        or params.get("allowinsecure")
        or params.get("insecure")
    )
    if allow is not None:
        return allow
    return True if boolish(params.get("tls-verification")) is False else None


def apply_common_params(node: Json, params: dict[str, str]) -> None:
    if sni := params.get("sni") or params.get("peer") or params.get("tls-name") or params.get("server-name"):
        node["servername" if node["type"] in ("vmess", "vless") else "sni"] = sni
    if (skip := infer_skip_cert_verify(params)) is not None:
        node["skip-cert-verify"] = skip
    fingerprint = (
        params.get("tls-fingerprint") or params.get("server-cert-fingerprint-sha256") or params.get("tls-cert-sha256")
    )
    if fingerprint:
        node["fingerprint"] = fingerprint
    if params.get("tls-pubkey-sha256"):
        raise ParseError("无法等价转换服务器公钥固定")
    if params.get("server-fingerprint"):
        if node["type"] != "ssh":
            raise ParseError("主机指纹仅适用于 SSH")
        node["server-fingerprint"] = params["server-fingerprint"]
    if (
        value := boolish(params.get("disable-sni") or params.get("disable_sni") or params.get("disablesni"))
    ) is not None:
        node["disable-sni"] = value
    if (value := boolish(params.get("block-quic") or params.get("blockquic"))) is not None:
        node["block-quic"] = value
    if (value := int_param(params.get("udp-port") or params.get("udpport"))) is not None:
        node["udp-port"] = value
    fast = boolish(params.get("fast-open") or params.get("tfo") or params.get("fastopen"))
    if fast is not None:
        if node["type"] in ("tuic", "hysteria"):
            node["fast-open"] = fast
            if (tfo := boolish(params.get("tfo"))) is not None:
                node["tfo"] = tfo
        else:
            node["tfo"] = fast
    if (value := int_param(params.get("shadow-tls-version") or params.get("shadow_tls_version"))) is not None:
        node["shadow-tls-version"] = value
    for key in ("shadow-tls-sni", "shadow-tls-password"):
        if params.get(key):
            node[key] = params[key]


def apply_transport(node: Json, params: dict[str, str], default: str | None, allowed: list[str], protocol: str) -> None:
    raw = (
        (
            params.get("transport")
            or params.get("network")
            or params.get("type")
            or ("ws" if boolish(params.get("ws")) else None)
            or default
            or "tcp"
        )
        .strip()
        .lower()
    )
    if raw not in allowed:
        raise ParseError(f"不支持的 {protocol} 传输层: transport={raw or '(empty)'}（仅支持 {'/'.join(allowed)})")
    transport = "ws" if raw == "httpupgrade" else raw
    headers = ws_headers(params.get("ws-headers"))
    host = (
        (headers or {}).get("Host")
        or params.get("transport-host")
        or params.get("ws-host")
        or params.get("obfs-host")
        or params.get("host")
        or None
    )
    path = (
        params.get("transport-path")
        or params.get("ws-path")
        or params.get("obfs-uri")
        or params.get("wspath")
        or params.get("path")
        or "/"
    )
    service = (
        params.get("grpc-service-name")
        or params.get("service-name")
        or params.get("service_name")
        or params.get("servicename")
        or params.get("path")
        or ""
    )
    if transport == "ws":
        ws_path, early = split_ws_path_early_data(path)
        opts: Json = {"path": ws_path}
        if host or headers:
            opts["headers"] = {**(headers or {}), **({"Host": host} if host else {})}
        if early is not None:
            opts.update({"early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early})
        if raw == "httpupgrade":
            opts.update({"v2ray-http-upgrade": True, "v2ray-http-upgrade-fast-open": True})
        node.update(network="ws", **{"ws-opts": opts})
    elif transport == "grpc":
        grpc: Json = {"grpc-service-name": service.removeprefix("/")}
        if params.get("mode"):
            grpc["_grpcType"] = params["mode"]
        if params.get("authority"):
            grpc["_grpcAuthority"] = params["authority"]
        node.update(network="grpc", **{"grpc-opts": grpc})
    elif transport == "http":
        opts = {"method": (params.get("method") or "GET").strip().upper() or "GET", "path": string_list(path) or ["/"]}
        if host:
            opts["headers"] = {"Host": string_list(host) or [host]}
        node.update(network="http", **{"http-opts": opts})
    elif transport == "h2":
        hosts = string_list(host)
        node.update(network="h2", **{"h2-opts": {**({"host": hosts} if hosts else {}), "path": path}})
    elif transport == "xhttp":
        opts = {"path": path}
        if host:
            opts["host"] = host
        if params.get("mode"):
            opts["mode"] = params["mode"]
        if xheaders := ws_headers(params.get("xhttp-headers") or params.get("xhttp_headers") or params.get("headers")):
            opts["headers"] = xheaders
        if (
            no_grpc := boolish(
                params.get("no-grpc-header") or params.get("no_grpc_header") or params.get("nogrpcheader")
            )
        ) is not None:
            opts["no-grpc-header"] = no_grpc
        if params.get("x-padding-bytes"):
            opts["x-padding-bytes"] = params["x-padding-bytes"]
        if (
            max_post := int_param(params.get("sc-max-each-post-bytes") or params.get("sc_max_each_post_bytes"))
        ) is not None:
            opts["sc-max-each-post-bytes"] = max_post
        reuse = {
            k: params[k]
            for k in (
                "max-concurrency",
                "max-connections",
                "c-max-reuse-times",
                "h-max-request-times",
                "h-max-reusable-secs",
            )
            if params.get(k)
        }
        if reuse:
            opts["reuse-settings"] = reuse
        download: Json = {}
        if params.get("download-path"):
            download["path"] = params["download-path"]
        if params.get("download-host"):
            download["host"] = params["download-host"]
        if dheaders := ws_headers(
            params.get("download-headers") or params.get("download_headers") or params.get("downloadheaders")
        ):
            download["headers"] = dheaders
        if download:
            opts["download-settings"] = download
        node.update(network="xhttp", **{"xhttp-opts": opts})
    else:
        node["network"] = "tcp"


def _sni(params: dict[str, str]) -> str | None:
    return params.get("sni") or params.get("peer") or params.get("tls-name")


def _simple(kind: str, name: str, host: str, port: int, params: dict[str, str]) -> Json:
    node: Json = {
        "name": name,
        "type": kind,
        "server": host,
        "port": port,
        "username": params.get("username"),
        "password": params.get("password"),
    }
    if kind in ("socks5", "socks4"):
        node["udp"] = kind == "socks5"
        tls = boolish(params.get("tls"))
        node["tls"] = tls if tls is not None else boolish(params.get("over-tls"))
    elif kind in ("http", "https"):
        node["tls"] = kind == "https" or boolish(params.get("tls")) is True or boolish(params.get("over-tls")) is True
        if params.get("headers"):
            node["headers"] = ws_headers(params["headers"])
    apply_common_params(node, params)
    return node


def _obfs_opts(params: dict[str, str], obfs: str) -> Json:
    opts: Json = {"mode": obfs}
    if params.get("obfs-host"):
        opts["host"] = params["obfs-host"]
    if params.get("obfs-uri"):
        opts["path"] = params["obfs-uri"]
    return opts


def _ss(name: str, host: str, port: int, params: dict[str, str]) -> Json:
    node: Json = {
        "name": name, "type": "ss", "server": host, "port": port,
        "cipher": params.get("encrypt-method") or params.get("method") or "aes-256-gcm",
        "password": params.get("password") or "", "udp": boolish(params.get("udp-relay")),
    }  # fmt: skip
    if params.get("obfs") in ("http", "tls"):
        node.update(plugin="obfs", **{"plugin-opts": _obfs_opts(params, params["obfs"])})
    apply_common_params(node, params)
    return node


def _trojan(name: str, host: str, port: int, params: dict[str, str]) -> Json:
    node: Json = {
        "name": name,
        "type": "trojan",
        "server": host,
        "port": port,
        "password": params.get("password") or "",
        "sni": _sni(params),
        "skip-cert-verify": infer_skip_cert_verify(params),
    }
    if fp := params.get("fp") or params.get("fingerprint"):
        node["client-fingerprint"] = fp
    if params.get("alpn"):
        node["alpn"] = string_list(params["alpn"])
    apply_transport(node, params, None, ["tcp", "ws", "httpupgrade", "grpc"], "trojan")
    apply_common_params(node, params)
    return node


def _snell(name: str, host: str, port: int, params: dict[str, str]) -> Json:
    node: Json = {
        "name": name,
        "type": "snell",
        "server": host,
        "port": port,
        "psk": params.get("psk") or params.get("password") or "",
    }
    if (version := js_parse_int(params.get("version") or "")) is not None:
        node["version"] = version
    if params.get("obfs") in ("http", "tls"):
        node["obfs-opts"] = _obfs_opts(params, params["obfs"])
    if (udp := boolish(params.get("udp-relay"))) is not None:
        node["udp"] = udp
    apply_common_params(node, params)
    return node


def _udp_default(params: dict[str, str]) -> bool:
    value = boolish(params.get("udp-relay"))
    return True if value is None else value


def _vmess(name: str, host: str, port: int, params: dict[str, str], extras: list[str]) -> Json:
    uuid = (
        params.get("username")
        or params.get("uuid")
        or params.get("id")
        or next((e for e in extras if _UUID_RE.match(e.strip())), None)
        or (extras[1] if len(extras) > 1 else None)
        or (extras[0] if extras else "")
    )
    cipher = (
        extras[0]
        if len(extras) >= 2
        else params.get("cipher") or params.get("scy") or params.get("encryption") or "none"
    )
    if not uuid:
        raise ParseError("vmess 配置行缺少 uuid")
    node: Json = {
        "name": name, "type": "vmess", "server": host, "port": port, "uuid": uuid,
        "alterId": int_param(params.get("alterid") or params.get("alter-id") or params.get("aid")) or 0,
        "cipher": cipher, "udp": _udp_default(params),
        "tls": boolish(params.get("tls")) is True or boolish(params.get("over-tls")) is True,
        "servername": _sni(params), "skip-cert-verify": infer_skip_cert_verify(params),
    }  # fmt: skip
    if fp := params.get("fp"):
        node["client-fingerprint"] = fp
    apply_transport(
        node,
        params,
        "ws" if boolish(params.get("ws")) else None,
        ["tcp", "ws", "httpupgrade", "grpc", "http", "h2"],
        "vmess",
    )
    apply_common_params(node, params)
    return node


def _vless(name: str, host: str, port: int, params: dict[str, str], extras: list[str]) -> Json:
    uuid = params.get("username") or params.get("uuid") or (extras[0] if extras else "")
    if not uuid:
        raise ParseError("vless 配置行缺少 uuid")
    public_key = params.get("pbk") or params.get("public-key") or params.get("public_key") or params.get("publickey")
    node: Json = {
        "name": name, "type": "vless", "server": host, "port": port, "uuid": uuid, "udp": _udp_default(params),
        "tls": boolish(params.get("tls")) is True or boolish(params.get("over-tls")) is True
        or bool(params.get("pbk") or params.get("public-key") or params.get("publickey") or params.get("tls-name") or params.get("sni")),
        "servername": _sni(params), "skip-cert-verify": infer_skip_cert_verify(params),
    }  # fmt: skip
    if params.get("flow"):
        node["flow"] = params["flow"]
    if params.get("encryption"):
        node["encryption"] = params["encryption"]
    if packet := params.get("packet-encoding") or params.get("packet_encoding") or params.get("packetencoding"):
        node["packet-encoding"] = packet
    fingerprint = (
        params.get("fp")
        or params.get("fingerprint")
        or params.get("client-fingerprint")
        or params.get("clientfingerprint")
    )
    if fingerprint:
        node["client-fingerprint"] = fingerprint
    if public_key:
        short_id = params.get("sid") or params.get("short-id") or params.get("shortid") or params.get("short_id")
        node["reality-opts"] = {"public-key": public_key, **({"short-id": short_id} if short_id else {})}
        node["client-fingerprint"] = fingerprint or "chrome"
    apply_transport(
        node,
        params,
        "ws" if boolish(params.get("ws")) else None,
        ["tcp", "ws", "httpupgrade", "grpc", "http", "h2", "xhttp"],
        "vless",
    )
    apply_common_params(node, params)
    return node


def _anytls(name: str, host: str, port: int, params: dict[str, str], extras: list[str]) -> Json:
    password = params.get("password") or params.get("auth") or (extras[0] if extras else "")
    if not password:
        raise ParseError("anytls 配置行缺少 password")
    transport = (params.get("transport") or params.get("network") or params.get("type") or "tcp").strip().lower()
    if transport and transport not in ("tcp", "none"):
        raise ParseError(f"anytls 配置行不支持 transport={transport}（Mihomo 仅支持纯 TCP）")
    if any(params.get(k) for k in ("public-key", "short-id", "shortid", "sid", "pbk", "spx")):
        raise ParseError("anytls 配置行不支持 Reality 参数（Mihomo 不支持）")
    node: Json = {
        "name": name,
        "type": "anytls",
        "server": host,
        "port": port,
        "password": password,
        "udp": _udp_default(params),
        "sni": _sni(params),
        "skip-cert-verify": infer_skip_cert_verify(params),
    }
    if fp := params.get("fp") or params.get("fingerprint"):
        node["client-fingerprint"] = fp
    if params.get("alpn"):
        node["alpn"] = string_list(params["alpn"])
    apply_common_params(node, params)
    return node


def _hysteria2(name: str, host: str, port: int, params: dict[str, str], extras: list[str]) -> Json:
    password = params.get("password") or params.get("auth") or (extras[0] if extras else "")
    if not password:
        raise ParseError("hysteria2 配置行缺少 password")
    node: Json = {
        "name": name,
        "type": "hysteria2",
        "server": host,
        "port": port,
        "password": password,
        "sni": _sni(params),
        "skip-cert-verify": infer_skip_cert_verify(params),
    }
    if params.get("download-bandwidth"):
        node["down"] = params["download-bandwidth"]
    if params.get("salamander-password"):
        node.update(obfs="salamander", **{"obfs-password": params["salamander-password"]})
    if fp := params.get("tls-fingerprint") or params.get("server-cert-fingerprint-sha256"):
        node["fingerprint"] = fp
    if (hop := int_param(params.get("port-hopping-interval") or params.get("port_hopping_interval"))) is not None:
        node["hop-interval"] = hop
    apply_common_params(node, params)
    return node


def _hysteria(name: str, host: str, port: int, params: dict[str, str], extras: list[str]) -> Json:
    auth = params.get("auth-str") or params.get("auth") or params.get("password") or (extras[0] if extras else "")
    node: Json = {
        "name": name,
        "type": "hysteria",
        "server": host,
        "port": port,
        "protocol": params.get("protocol") or "udp",
    }
    if auth:
        node["auth-str"] = auth
    if sni := _sni(params):
        node["sni"] = sni
    if (skip := infer_skip_cert_verify(params)) is not None:
        node["skip-cert-verify"] = skip
    if params.get("alpn"):
        node["alpn"] = string_list(params["alpn"])
    for target, keys in (
        ("up", ("up", "upmbps")),
        ("down", ("down", "downmbps")),
        ("ports", ("mport", "ports")),
        ("obfs", ("obfs-param", "obfsparam")),
    ):
        if value := next((params.get(k) for k in keys if params.get(k)), None):
            node[target] = value
    if "obfs" in params:
        node["_obfs"] = params["obfs"]
    apply_common_params(node, params)
    return node


def _tuic(name: str, host: str, port: int, params: dict[str, str], extras: list[str], version: int | None) -> Json:
    token = params.get("token") or (extras[0] if extras else None) or None
    uuid = params.get("uuid") or params.get("username") or None
    password = params.get("password") or None
    if not token and (not uuid or not password):
        raise ParseError("tuic 配置行缺少 token 或 uuid/password")
    node: Json = {"name": name, "type": "tuic", "server": host, "port": port}
    if token:
        node["token"] = token
    else:
        node.update(uuid=uuid, password=password)
    if version:
        node["version"] = version
    if sni := _sni(params):
        node["sni"] = sni
    if params.get("alpn"):
        node["alpn"] = string_list(params["alpn"])
    if value := params.get("congestion-controller") or params.get("congestioncontrol"):
        node["congestion-controller"] = value
    if value := params.get("udp-relay-mode") or params.get("udprelaymode"):
        node["udp-relay-mode"] = value
    if infer_skip_cert_verify(params):
        node["skip-cert-verify"] = True
    if boolish(params.get("disable-sni")):
        node["disable-sni"] = True
    apply_common_params(node, params)
    return node


def _wireguard(name: str, host: str, port: int, params: dict[str, str]) -> Json:
    private_key = params.get("private-key") or params.get("privatekey") or ""
    if not private_key:
        raise ParseError("wireguard 配置行缺少 private-key")
    udp = boolish(params.get("udp"))
    node: Json = {
        "name": name,
        "type": "wireguard",
        "server": host,
        "port": port,
        "private-key": private_key,
        "udp": True if udp is None else udp,
    }
    for target, keys in (
        ("public-key", ("public-key", "publickey")),
        ("pre-shared-key", ("pre-shared-key", "presharedkey")),
        ("ip", ("ip", "interface-ip")),
        ("ipv6", ("ipv6", "interface-ipv6")),
        ("section-name", ("section-name",)),
    ):
        if value := next((params.get(k) for k in keys if params.get(k)), None):
            node[target] = value
    if (mtu := int_param(params.get("mtu"))) is not None:
        node["mtu"] = mtu
    apply_common_params(node, params)
    return node


def clean_none(value: Any) -> Any:
    if is_record(value):
        return {k: clean_none(v) for k, v in value.items() if v is not None}
    return value


def parse_config_line_raw(line: str) -> Json:
    name, kind, host, port, params, extras = tokenize_config_line(line)
    if "security" in params:
        security = params["security"].lower()
        if security not in ("tls", "none", "reality"):
            raise ParseError("security 模式无效")
        if security == "reality" and (
            kind != "vless" or not any(params.get(key) for key in ("public-key", "publickey", "pbk"))
        ):
            raise ParseError("Reality 需要 VLESS 公钥")
        if security != "none":
            params["tls"] = "true"
    if kind not in ("vless", "vmess", "trojan", "anytls") and any(
        key in params for key in ("transport", "network", "ws", "ws-path", "grpc-service-name", "pbk", "reality")
    ):
        raise ParseError("该协议不支持指定的传输或 Reality 参数")
    if kind in ("ss", "ssh", "snell", "wireguard", "socks4") and (
        boolish(params.get("tls")) or boolish(params.get("over-tls"))
    ):
        raise ParseError("该协议不支持指定的 TLS 参数")
    if kind in ("socks", "socks5", "socks4", "socks5+tls", "socks5-tls", "http", "https", "ssh") and len(extras) == 2:
        params.setdefault("username", extras[0])
        params.setdefault("password", extras[1])
    if kind in ("socks", "socks5", "socks4", "socks5+tls", "socks5-tls"):
        if kind in ("socks5+tls", "socks5-tls"):
            params = {**params, "tls": params.get("tls") or params.get("over-tls") or "true"}
        return _simple("socks4" if kind == "socks4" else "socks5", name, host, port, params)
    if kind in ("http", "https", "ssh"):
        return _simple(kind, name, host, port, params)
    if kind == "ss":
        return _ss(name, host, port, params)
    if kind == "trojan":
        return _trojan(name, host, port, params)
    if kind == "vmess":
        return _vmess(name, host, port, params, extras)
    if kind == "vless":
        return _vless(name, host, port, params, extras)
    if kind == "anytls":
        return _anytls(name, host, port, params, extras)
    if kind == "hysteria2":
        return _hysteria2(name, host, port, params, extras)
    if kind in ("hysteria", "hy"):
        return _hysteria(name, host, port, params, extras)
    if kind in ("tuic", "tuic-v5"):
        return _tuic(name, host, port, params, extras, 5 if kind == "tuic-v5" else None)
    if kind == "wireguard":
        return _wireguard(name, host, port, params)
    if kind == "snell":
        return _snell(name, host, port, params)
    raise ParseError(f"不支持的配置行协议: {kind}")
