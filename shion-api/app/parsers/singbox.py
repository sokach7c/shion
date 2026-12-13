"""Mihomo 代理字典 → sing-box 出站（sing-box 1.14+ 配置格式，不输出旧版兼容字段）。

纯函数、无状态：输入为 `parse_node_link` 等解析器产出的 Mihomo 代理字典，输出单个 sing-box 出站。
sing-box 无法表达的节点（xhttp / kcp 传输、HTTP 伪装、ECH、SSR、Snell、WireGuard 等）抛出
`UnsupportedProxy`，由调用方跳过并记录原因。
"""

from __future__ import annotations

import re
from typing import Any

from app.parsers.mihomo import is_supported_node, normalize_protocol_fields
from app.parsers.util import Json, is_record, parse_port_number, validate_tree

# VLESS / VMess 等出站支持的传输层；xhttp、kcp、quic 与 TCP HTTP 伪装在 sing-box 中不存在。
_UNSUPPORTED_NETWORKS = {
    "xhttp": "sing-box 不支持 xhttp 传输",
    "kcp": "sing-box 不支持 mKCP 传输",
    "quic": "sing-box 不支持 V2Ray QUIC 传输",
    "http": "sing-box 不支持 TCP HTTP 伪装",
}
_TLS_ALWAYS = {"trojan", "hysteria", "hysteria2", "tuic", "anytls"}
_UNSUPPORTED_TYPES = {
    "ssr": "sing-box 不支持 ShadowsocksR",
    "snell": "sing-box 不支持 Snell",
    "wireguard": "WireGuard 需使用 sing-box endpoint，暂不支持导出",
    "mieru": "sing-box 不支持 Mieru",
    "ssh": "暂不支持导出 SSH 节点",
}
_MBPS = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*([kmg]?)(?:bps)?\s*$", re.IGNORECASE)


class UnsupportedProxy(ValueError):
    """节点无法用 sing-box 出站表达；`str(error)` 为面向管理员的原因。"""


def _record(value: Any) -> Json:
    return value if is_record(value) else {}


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _port(value: Any) -> int:
    port = parse_port_number(value)
    if port is None:
        raise UnsupportedProxy("端口无效")
    return port


def _strings(value: Any) -> list[str]:
    if isinstance(value, str):
        return [item.strip() for item in value.split(",") if item.strip()]
    if isinstance(value, list):
        return [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return []


def _mbps(value: Any) -> int | None:
    """Mihomo 带宽可为数字（Mbps）或 "100 Mbps" / "1 Gbps" 字符串。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return int(value) if value > 0 else None
    match = _MBPS.match(value) if isinstance(value, str) else None
    if not match:
        return None
    amount = float(match.group(1)) * {"k": 0.001, "": 1, "m": 1, "g": 1000}[match.group(2).lower()]
    return max(1, int(amount)) if amount > 0 else None


def _server_ports(value: Any) -> list[str]:
    """Mihomo `ports: "20000-30000,40000"` → sing-box `["20000:30000", "40000:40000"]`。"""
    ranges = []
    for part in str(value).split(","):
        part = part.strip()
        if not part:
            continue
        low, _, high = part.partition("-")
        start, end = _port(low), _port(high or low)
        if start > end:
            raise UnsupportedProxy("端口跳跃范围无效")
        ranges.append(f"{start}:{end}")
    return ranges


def _tls(proxy: Json, *, force: bool = False) -> Json | None:
    if not force and proxy.get("tls") is not True and not proxy.get("reality-opts"):
        return None
    ech = proxy.get("ech-opts")
    if is_record(ech) and ech.get("enable"):
        raise UnsupportedProxy("暂不支持导出 ECH 配置")
    tls: Json = {"enabled": True}
    server_name = _text(proxy.get("servername")) or _text(proxy.get("sni"))
    if server_name:
        tls["server_name"] = server_name
    if proxy.get("skip-cert-verify") is True:
        tls["insecure"] = True
    if proxy.get("disable-sni"):
        tls["disable_sni"] = True
    if proxy.get("tls13"):
        tls["min_version"] = "1.3"
    alpn = _strings(proxy.get("alpn"))
    if alpn:
        tls["alpn"] = alpn
    fingerprint = _text(proxy.get("client-fingerprint"))
    reality = proxy.get("reality-opts")
    if is_record(reality):
        public_key = _text(reality.get("public-key"))
        if not public_key:
            raise UnsupportedProxy("Reality 缺少公钥")
        tls["reality"] = {"enabled": True, "public_key": public_key, "short_id": _text(reality.get("short-id"))}
        fingerprint = fingerprint or "chrome"  # Reality 必须使用 uTLS
    if fingerprint and fingerprint != "none":
        tls["utls"] = {"enabled": True, "fingerprint": fingerprint}
    return tls


def _transport(proxy: Json) -> Json | None:
    network = _text(proxy.get("network")) or "tcp"
    if network in _UNSUPPORTED_NETWORKS:
        raise UnsupportedProxy(_UNSUPPORTED_NETWORKS[network])
    if network == "tcp":
        return None
    if network == "ws":
        opts = _record(proxy.get("ws-opts"))
        headers = opts.get("headers", {})
        if not is_record(headers) or not all(isinstance(value, str) for value in headers.values()):
            raise UnsupportedProxy("WebSocket headers 必须是字符串映射")
        headers = dict(headers)
        path = _text(opts.get("path")) or "/"
        if opts.get("v2ray-http-upgrade"):
            transport: Json = {"type": "httpupgrade", "path": path}
            host = headers.pop("Host", "") or headers.pop("host", "")
            if host:
                transport["host"] = host
            if headers:
                transport["headers"] = headers
            return transport
        transport = {"type": "ws", "path": path}
        if headers:
            transport["headers"] = headers
        early = opts.get("max-early-data")
        if isinstance(early, int) and early > 0:
            transport["max_early_data"] = early
            transport["early_data_header_name"] = _text(opts.get("early-data-header-name")) or "Sec-WebSocket-Protocol"
        return transport
    if network == "grpc":
        opts = _record(proxy.get("grpc-opts"))
        return {"type": "grpc", "service_name": _text(opts.get("grpc-service-name"))}
    if network == "h2":
        opts = _record(proxy.get("h2-opts"))
        transport = {"type": "http", "path": _text(opts.get("path")) or "/"}
        hosts = _strings(opts.get("host"))
        if hosts:
            transport["host"] = hosts
        return transport
    raise UnsupportedProxy(f"sing-box 不支持 {network} 传输")


def _tcp_only(proxy: Json, outbound: Json) -> Json:
    if proxy.get("udp") is False:
        outbound["network"] = "tcp"
    return outbound


def _with_transport(proxy: Json, outbound: Json) -> Json:
    transport = _transport(proxy)
    if transport:
        outbound["transport"] = transport
    return outbound


def _vless(proxy: Json, base: Json) -> Json:
    encryption = _text(proxy.get("encryption"))
    if encryption not in ("", "none"):
        raise UnsupportedProxy("sing-box 不支持 VLESS Encryption")
    outbound = {**base, "type": "vless", "uuid": _text(proxy.get("uuid"))}
    flow = _text(proxy.get("flow"))
    # Vision 只能用于裸 TCP；-udp443 是 Xray 的服务端变体，客户端同为 Vision。
    if flow.startswith("xtls-rprx-vision") and (_text(proxy.get("network")) or "tcp") == "tcp":
        outbound["flow"] = "xtls-rprx-vision"
    outbound["packet_encoding"] = _text(proxy.get("packet-encoding")) or "xudp"
    tls = _tls(proxy)
    if tls:
        outbound["tls"] = tls
    return _tcp_only(proxy, _with_transport(proxy, outbound))


def _vmess(proxy: Json, base: Json) -> Json:
    outbound = {
        **base,
        "type": "vmess",
        "uuid": _text(proxy.get("uuid")),
        "security": _text(proxy.get("cipher")) or "auto",
        "alter_id": int(proxy.get("alterId") or 0),
    }
    if _text(proxy.get("packet-encoding")):
        outbound["packet_encoding"] = _text(proxy.get("packet-encoding"))
    tls = _tls(proxy)
    if tls:
        outbound["tls"] = tls
    return _tcp_only(proxy, _with_transport(proxy, outbound))


def _trojan(proxy: Json, base: Json) -> Json:
    outbound = {**base, "type": "trojan", "password": str(proxy.get("password") or ""), "tls": _tls(proxy, force=True)}
    return _tcp_only(proxy, _with_transport(proxy, outbound))


def _hysteria2(proxy: Json, base: Json) -> Json:
    outbound: Json = {**base, "type": "hysteria2", "password": str(proxy.get("password") or "")}
    if proxy.get("ports"):
        outbound.pop("server_port")
        outbound["server_ports"] = _server_ports(proxy["ports"])
        interval = proxy.get("hop-interval")
        if isinstance(interval, int) and interval > 0:
            outbound["hop_interval"] = f"{interval}s"
    for source, target in (("up", "up_mbps"), ("down", "down_mbps")):
        value = _mbps(proxy.get(source))
        if value:
            outbound[target] = value
    if _text(proxy.get("obfs")):
        if proxy["obfs"] != "salamander":
            raise UnsupportedProxy("Hysteria2 混淆类型不受支持")
        outbound["obfs"] = {"type": "salamander", "password": str(proxy.get("obfs-password") or "")}
    outbound["tls"] = _tls(proxy, force=True)
    return outbound


def _hysteria(proxy: Json, base: Json) -> Json:
    up, down = _mbps(proxy.get("up")), _mbps(proxy.get("down"))
    if not up or not down:
        raise UnsupportedProxy("Hysteria 需要上下行带宽")
    outbound: Json = {**base, "type": "hysteria", "up_mbps": up, "down_mbps": down}
    auth = proxy.get("auth-str") or proxy.get("auth_str")
    if auth is not None and not isinstance(auth, str):
        raise UnsupportedProxy("Hysteria 认证字段无效")
    if proxy.get("ports"):
        raise UnsupportedProxy("sing-box Hysteria v1 不支持端口跳跃")
    if proxy.get("auth"):
        if auth or not _text(proxy["auth"]):
            raise UnsupportedProxy("Hysteria 认证字段无效")
        outbound["auth"] = proxy["auth"]
    if auth:
        outbound["auth_str"] = auth
    if _text(proxy.get("obfs")):
        outbound["obfs"] = proxy["obfs"]
    outbound["tls"] = _tls(proxy, force=True)
    return outbound


def _shadowsocks(proxy: Json, base: Json) -> Json:
    outbound = {
        **base,
        "type": "shadowsocks",
        "method": _text(proxy.get("cipher")),
        "password": str(proxy.get("password") or ""),
    }
    plugin = _text(proxy.get("plugin"))
    opts = _record(proxy.get("plugin-opts"))
    if plugin == "obfs":
        outbound["plugin"] = "obfs-local"
        parts = [f"obfs={_text(opts.get('mode')) or 'http'}"]
        if _text(opts.get("host")):
            parts.append(f"obfs-host={opts['host']}")
        outbound["plugin_opts"] = ";".join(parts)
    elif plugin == "v2ray-plugin":
        if (_text(opts.get("mode")) or "websocket") != "websocket":
            raise UnsupportedProxy("v2ray-plugin 仅支持 websocket 模式")
        parts = ["mode=websocket"]
        if opts.get("tls"):
            parts.append("tls")
        for key in ("host", "path"):
            if _text(opts.get(key)):
                parts.append(f"{key}={opts[key]}")
        outbound["plugin_opts"] = ";".join(parts)
        outbound["plugin"] = "v2ray-plugin"
    elif plugin:
        raise UnsupportedProxy(f"sing-box 不支持 {plugin} 插件")
    if proxy.get("udp-over-tcp") is True:
        outbound["udp_over_tcp"] = True
    return _tcp_only(proxy, outbound)


def _socks(proxy: Json, base: Json) -> Json:
    outbound: Json = {**base, "type": "socks", "version": "5"}
    if proxy.get("tls") is True:
        raise UnsupportedProxy("sing-box 不支持 SOCKS over TLS")
    for source, target in (("username", "username"), ("password", "password")):
        if proxy.get(source):
            outbound[target] = str(proxy[source])
    return _tcp_only(proxy, outbound)


def _http(proxy: Json, base: Json) -> Json:
    outbound: Json = {**base, "type": "http"}
    for source, target in (("username", "username"), ("password", "password")):
        if proxy.get(source):
            outbound[target] = str(proxy[source])
    tls = _tls(proxy)
    if tls:
        outbound["tls"] = tls
    return outbound


def _tuic(proxy: Json, base: Json) -> Json:
    if not _text(proxy.get("uuid")):
        raise UnsupportedProxy("sing-box 不支持 TUIC v4")
    outbound: Json = {
        **base,
        "type": "tuic",
        "uuid": _text(proxy.get("uuid")),
        "password": str(proxy.get("password") or ""),
    }
    if _text(proxy.get("congestion-controller")):
        outbound["congestion_control"] = proxy["congestion-controller"]
    if _text(proxy.get("udp-relay-mode")):
        outbound["udp_relay_mode"] = proxy["udp-relay-mode"]
    if proxy.get("reduce-rtt") is True:
        outbound["zero_rtt_handshake"] = True
    tls = _tls(proxy, force=True)
    if tls is not None and "alpn" not in tls:
        tls["alpn"] = ["h3"]
    outbound["tls"] = tls
    return outbound


def _anytls(proxy: Json, base: Json) -> Json:
    return {**base, "type": "anytls", "password": str(proxy.get("password") or ""), "tls": _tls(proxy, force=True)}


_CONVERTERS = {
    "vless": _vless,
    "vmess": _vmess,
    "trojan": _trojan,
    "hysteria2": _hysteria2,
    "hysteria": _hysteria,
    "ss": _shadowsocks,
    "socks5": _socks,
    "http": _http,
    "tuic": _tuic,
    "anytls": _anytls,
}


def to_outbound(proxy: Json, tag: str | None = None) -> Json:
    """把单个 Mihomo 代理转换为 sing-box 出站；无法表达时抛出 `UnsupportedProxy`。"""
    if any(
        key in proxy
        for key in ("fingerprint", "tls-fingerprint", "tls-cert-sha256", "tls-pubkey-sha256", "server-fingerprint")
    ):
        raise UnsupportedProxy("sing-box 无法等价保留服务器证书或公钥固定")
    try:
        validate_tree(proxy)
        proxy = normalize_protocol_fields(proxy)
    except (TypeError, ValueError, OverflowError) as error:
        raise UnsupportedProxy("节点字段无效") from error
    kind = _text(proxy.get("type")).lower()
    if kind in _UNSUPPORTED_TYPES:
        raise UnsupportedProxy(_UNSUPPORTED_TYPES[kind])
    converter = _CONVERTERS.get(kind)
    if converter is None:
        raise UnsupportedProxy(f"sing-box 不支持 {kind or '未知'} 协议")
    server = _text(proxy.get("server"))
    if not server:
        raise UnsupportedProxy("缺少服务器地址")
    base = {"tag": tag or str(proxy.get("name") or server), "server": server, "server_port": _port(proxy.get("port"))}
    if not is_supported_node(proxy):
        raise UnsupportedProxy("节点认证或协议字段无效")
    if "dialer-proxy" in proxy:
        detour = _text(proxy["dialer-proxy"])
        if not detour or detour == base["tag"]:
            raise UnsupportedProxy("中转引用无效")
        base["detour"] = detour
    if proxy.get("tfo") is not None:
        base["tcp_fast_open"] = proxy["tfo"]
    try:
        return converter(proxy, base)
    except UnsupportedProxy:
        raise
    except (TypeError, ValueError, OverflowError) as error:
        raise UnsupportedProxy("出站字段格式无效") from error
