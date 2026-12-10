"""Netch：netch://base64(json)。"""

from __future__ import annotations

from typing import Any

from app.parsers.util import Json, ParseError, decode_base64, is_number, js_number, parse_boolish, parse_json_object


def _str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _num(value: Any) -> float | int | None:
    if is_number(value):
        return value
    if isinstance(value, str) and value.strip():
        return js_number(value)
    return None


def _semicolon_params(raw: str) -> Json | None:
    out: Json = {}
    for part in raw.strip().split(";"):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            out[part] = True
            continue
        key, value = (s.strip() for s in part.split("=", 1))
        if key:
            out[key] = value
    return out or None


def _transport(raw: str) -> str:
    value = raw.strip().lower()
    return "tcp" if value in ("", "none") else "ws" if value == "websocket" else value


def _as_int(value: float | int) -> int | float:
    return int(value) if isinstance(value, float) and value.is_integer() else value


def parse_netch(uri: str) -> Json:
    payload = uri[len("netch://") :].strip() if uri.startswith("netch://") else ""
    if not payload:
        raise ParseError("无效的 Netch 链接")
    data = parse_json_object(decode_base64(payload))
    if data is None:
        raise ParseError("无效的 Netch JSON 格式")
    type_raw = _str(data.get("Type"))
    kind = type_raw.lower()
    server = _str(data.get("Hostname"))
    port = _num(data.get("Port"))
    if not server or port is None or not float(port).is_integer() or not 1 <= port <= 65535:
        raise ParseError("Netch 配置缺少 server/port 或端口无效")
    port = int(port)
    common: Json = {
        "name": _str(data.get("Remark")) or f"{type_raw or 'Netch'}-{server}:{port}",
        "server": server,
        "port": port,
    }
    if (udp := parse_boolish(data.get("EnableUDP"))) is not None:
        common["udp"] = udp
    if (tfo := parse_boolish(data.get("EnableTFO"))) is not None:
        common["tfo"] = tfo
    skip = parse_boolish(data.get("AllowInsecure"))
    if skip:
        common["skip-cert-verify"] = True

    if kind == "ss":
        password = _str(data.get("Password"))
        if not password:
            raise ParseError("Netch SS 缺少 password")
        node = {
            **common,
            "type": "ss",
            "cipher": _str(data.get("EncryptMethod")) or "aes-256-gcm",
            "password": password,
        }
        if plugin := _str(data.get("Plugin")):
            node["plugin"] = plugin
        if (opts_raw := _str(data.get("PluginOption"))) and (plugin_opts := _semicolon_params(opts_raw)):
            node["plugin-opts"] = plugin_opts
        return node
    if kind == "ssr":
        password = _str(data.get("Password"))
        if not password:
            raise ParseError("Netch SSR 缺少 password")
        node = {
            **common,
            "type": "ssr",
            "cipher": _str(data.get("EncryptMethod")) or "aes-256-cfb",
            "password": password,
            "protocol": _str(data.get("Protocol")) or "origin",
        }
        if param := _str(data.get("ProtocolParam")):
            node["protocol-param"] = param
        node["obfs"] = _str(data.get("OBFS")) or "plain"
        if param := _str(data.get("OBFSParam")):
            node["obfs-param"] = param
        return node
    if kind == "vmess":
        uuid = _str(data.get("UserID"))
        if not uuid:
            raise ParseError("Netch VMess 缺少 uuid")
        net = _transport(_str(data.get("TransferProtocol")))
        fake = _transport(_str(data.get("FakeType")))
        host, path, edge = _str(data.get("Host")), _str(data.get("Path")) or "/", _str(data.get("Edge"))
        tls = parse_boolish(data.get("TLSSecure")) is True
        if net not in ("tcp", "ws", "grpc", "h2", "http"):
            raise ParseError(f"不支持的 Netch VMess 传输层: {net}")
        alter = _num(data.get("AlterID"))
        node = {
            **common,
            "type": "vmess",
            "uuid": uuid,
            "alterId": _as_int(alter) if alter is not None else 0,
            "cipher": _str(data.get("EncryptMethod")) or "auto",
            "tls": tls,
        }
        if sni := _str(data.get("ServerName")):
            node["servername"] = sni
        if tls and skip:
            node["skip-cert-verify"] = True
        if net == "ws":
            headers = {**({"Host": host} if host else {}), **({"Edge": edge} if edge else {})}
            node.update(network="ws", **{"ws-opts": {"path": path, **({"headers": headers} if headers else {})}})
        elif net == "grpc":
            node.update(network="grpc", **{"grpc-opts": {"grpc-service-name": path.removeprefix("/")}})
        elif net == "h2":
            node.update(network="h2", **{"h2-opts": {**({"host": [host]} if host else {}), "path": path}})
        elif net == "http" or (net == "tcp" and fake == "http"):
            opts: Json = {"method": "GET", "path": [p.strip() for p in path.split(",") if p.strip()]}
            if host:
                opts["headers"] = {"Host": [h.strip() for h in host.split(",") if h.strip()]}
            node.update(network="http", **{"http-opts": opts})
        else:
            node["network"] = "tcp"
        return node
    if kind == "trojan":
        password = _str(data.get("Password"))
        if not password:
            raise ParseError("Netch Trojan 缺少 password")
        net = _transport(_str(data.get("TransferProtocol")))
        host, path = _str(data.get("Host")), _str(data.get("Path")) or "/"
        if parse_boolish(data.get("TLSSecure")) is False:
            raise ParseError("Netch Trojan 必须启用 TLS")
        if net not in ("tcp", "ws", "grpc", "httpupgrade"):
            raise ParseError(f"不支持的 Netch Trojan 传输层: {net}")
        node = {**common, "type": "trojan", "password": password, "sni": _str(data.get("ServerName")) or server}
        if skip:
            node["skip-cert-verify"] = True
        if net in ("ws", "httpupgrade"):
            opts = {"path": path, **({"headers": {"Host": host}} if host else {})}
            if net == "httpupgrade":
                opts.update({"v2ray-http-upgrade": True, "v2ray-http-upgrade-fast-open": True})
            node.update(network="ws", **{"ws-opts": opts})
        elif net == "grpc":
            node.update(network="grpc", **{"grpc-opts": {"grpc-service-name": path.removeprefix("/")}})
        else:
            node["network"] = "tcp"
        return node
    if kind == "snell":
        psk = _str(data.get("Password"))
        if not psk:
            raise ParseError("Netch Snell 缺少 psk/password")
        node = {**common, "type": "snell", "psk": psk}
        version = _num(data.get("SnellVersion"))
        if version is not None and float(version).is_integer():
            node["version"] = int(version)
        obfs, host = _str(data.get("OBFS")).lower(), _str(data.get("Host"))
        if obfs in ("http", "tls"):
            node["obfs-opts"] = {"mode": obfs, **({"host": host} if host else {})}
        return node
    if kind in ("socks5", "socks", "http", "https"):
        node = {**common, "type": "socks5" if kind in ("socks5", "socks") else kind}
        if username := _str(data.get("Username")):
            node["username"] = username
        if password := _str(data.get("Password")):
            node["password"] = password
        if kind == "https":
            node["tls"] = True
        return node
    raise ParseError(f"不支持的 Netch 类型: {type_raw or '(empty)'}")
