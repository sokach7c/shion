"""Shadowsocks：SIP002 与整段 Base64 两种格式。"""

from __future__ import annotations

from typing import Any

from app.parsers.util import (
    Json,
    ParseError,
    SearchParams,
    decode_base64,
    is_record,
    js_parse_int,
    parse_boolish,
    parse_json_object,
    safe_decode_base64,
    safe_decode_form,
    safe_decode_uri_component,
)


def _split_plugin_param(text: str) -> list[str]:
    out: list[str] = []
    current = ""
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\\":
            nxt = text[index + 1] if index + 1 < len(text) else None
            if nxt in (";", "=", "\\"):
                current += nxt
                index += 2
                continue
            if nxt is not None:
                current += f"\\{nxt}"
                index += 2
                continue
            current += "\\"
            index += 1
            continue
        if char == ";":
            out.append(current)
            current = ""
        else:
            current += char
        index += 1
    out.append(current)
    return out


def normalize_ss_plugin(plugin: Any, plugin_opts: Any) -> tuple[str | None, Json | None]:
    raw = plugin.strip() if isinstance(plugin, str) else ""
    if not raw:
        return None, None
    name = raw.lower()
    opts = plugin_opts if is_record(plugin_opts) else None
    if name not in ("obfs", "obfs-local", "simple-obfs"):
        if name not in ("v2ray-plugin", "xray-plugin", "gost-plugin"):
            return raw, plugin_opts
        if not opts:
            return name, plugin_opts
        next_opts = dict(opts)
        for key in ("mux", "tls"):
            value = next_opts.get(key)
            parsed = None if isinstance(value, str) and not value.strip() else parse_boolish(value)
            if parsed is not None:
                next_opts[key] = parsed
        return name, next_opts

    def pick(value: Any) -> str:
        return value.strip() if isinstance(value, str) else ""

    opts = opts or {}
    mode = pick(opts.get("mode")) or pick(opts.get("obfs"))
    host = pick(opts.get("host")) or pick(opts.get("obfs-host")) or pick(opts.get("obfs_host"))
    out: Json = {}
    if mode:
        out["mode"] = mode
    if host:
        out["host"] = host
    return "obfs", out or None


def _v2ray_plugin_json(value: str) -> Json | None:
    raw = value.strip()
    if not raw:
        return None
    return parse_json_object(safe_decode_base64(raw) or raw)


def _split_server_port(text: str) -> tuple[str, int | None]:
    if ":" not in text:
        raise ParseError("无法解析服务器端口")
    index = text.rindex(":")
    return text[:index], js_parse_int(text[index + 1 :])


def parse_ss(uri: str) -> Json:
    if not uri.startswith("ss://"):
        raise ParseError("无效的 SS 链接")
    content = uri[5:]
    name = "SS 节点"
    main = content
    if "#" in content:
        index = content.index("#")
        name = safe_decode_form(content[index + 1 :])
        main = content[:index]

    plugin: str | None = None
    plugin_opts: Json | None = None
    params: SearchParams | None = None
    if "?" in main:
        index = main.index("?")
        params = SearchParams(main[index + 1 :])
        main = main[:index]
        plugin_param = params.get("plugin")
        if plugin_param:
            plugin_name, *opt_parts = _split_plugin_param(plugin_param)
            plugin = plugin_name.strip()
            if opt_parts:
                plugin_opts = {}
                for part in opt_parts:
                    text = part.strip()
                    if not text:
                        continue
                    if "=" in text:
                        key, value = (s.strip() for s in text.split("=", 1))
                        if key:
                            plugin_opts[key] = value or True
                    else:
                        plugin_opts[text] = True
                plugin_opts = plugin_opts or None
        if not plugin:
            raw = params.get("v2ray-plugin")
            opts = _v2ray_plugin_json(raw) if raw else None
            if opts:
                plugin, plugin_opts = "v2ray-plugin", opts

    if "@" in main:
        index = main.rindex("@")
        user_info = safe_decode_uri_component(main[:index])
        server, port = _split_server_port(main[index + 1 :].removesuffix("/"))
        decoded = user_info if ":" in user_info else decode_base64(user_info)
        if ":" not in decoded:
            raise ParseError("无法解析加密方式和密码")
        cipher, password = decoded.split(":", 1)
    else:
        try:
            decoded = decode_base64(safe_decode_uri_component(main))
        except ParseError as error:
            raise ParseError("无法解码 SS 链接") from error
        if "@" not in decoded:
            raise ParseError("无效的 SS 链接格式")
        index = decoded.rindex("@")
        method_password, server_port = decoded[:index], decoded[index + 1 :]
        if ":" not in method_password:
            raise ParseError("无法解析加密方式和密码")
        cipher, password = method_password.split(":", 1)
        server, port = _split_server_port(server_port)

    if server.startswith("[") and server.endswith("]"):
        server = server[1:-1]
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")

    node: Json = {
        "name": name,
        "type": "ss",
        "server": server,
        "port": port,
        "cipher": cipher,
        "password": password,
        "udp": True,
    }
    if plugin:
        normalized_plugin, normalized_opts = normalize_ss_plugin(plugin, plugin_opts)
        if normalized_plugin:
            node["plugin"] = normalized_plugin
        if normalized_opts:
            node["plugin-opts"] = normalized_opts
    if params:
        if parse_boolish(params.get("uot"), empty_true=True):
            node["udp-over-tcp"] = True
        if parse_boolish(params.get("tfo"), empty_true=True):
            node["tfo"] = True
    return node
