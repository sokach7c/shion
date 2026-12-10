"""ShadowsocksR：ssr://base64(server:port:protocol:method:obfs:base64(password)/?params)。"""

from __future__ import annotations

from app.parsers.util import (
    Json,
    ParseError,
    decode_base64,
    js_parse_int,
    safe_decode_form,
    safe_decode_uri_component,
)


def _decode_param(value: str) -> str:
    text = (value or "").strip()
    if not text:
        return ""
    try:
        return decode_base64(text)
    except ParseError:
        return safe_decode_form(safe_decode_uri_component(text))


def _parse_query(query: str) -> dict[str, str]:
    # 不使用表单解析：+ 可能是 base64 字符
    out: dict[str, str] = {}
    for part in query.strip().removeprefix("?").split("&"):
        if not part:
            continue
        if "=" not in part:
            if part.strip():
                out[part.strip()] = ""
            continue
        key, value = part.split("=", 1)
        if key.strip():
            out[key.strip()] = value
    return out


def parse_ssr(uri: str) -> Json:
    if not uri.startswith("ssr://") or not uri[6:].strip():
        raise ParseError("无效的 SSR 链接")
    try:
        decoded = decode_base64(uri[6:].strip())
    except ParseError as error:
        raise ParseError("无法解码 SSR 链接") from error
    slash_query = decoded.find("/?")
    query_index = decoded.find("?")
    split = slash_query if slash_query != -1 else query_index
    main = decoded if split == -1 else decoded[:split]
    query = "" if split == -1 else decoded[split + (2 if slash_query != -1 else 1) :]
    parts = main.split(":")
    if len(parts) < 6:
        raise ParseError("无效的 SSR 链接格式")
    password_b64 = parts.pop()
    obfs = parts.pop().strip()
    cipher = parts.pop().strip()
    protocol = parts.pop().strip()
    port = js_parse_int(parts.pop().strip())
    server = ":".join(parts).strip()
    if server.startswith("[") and server.endswith("]"):
        server = server[1:-1]
    if not server:
        raise ParseError("缺少服务器地址")
    if port is None or not 0 < port <= 65535:
        raise ParseError("无效的端口号")
    params = _parse_query(query)
    remarks = _decode_param(params.get("remarks") or params.get("remark") or "")
    node: Json = {
        "name": remarks or f"SSR-{server}:{port}",
        "type": "ssr",
        "server": server,
        "port": port,
        "cipher": cipher or "aes-256-cfb",
        "password": _decode_param(password_b64),
        "protocol": protocol or "origin",
        "obfs": obfs or "plain",
        "udp": True,
    }
    if protoparam := _decode_param(params.get("protoparam") or params.get("protocol-param") or ""):
        node["protocol-param"] = protoparam
    if obfsparam := _decode_param(params.get("obfsparam") or params.get("obfs-param") or ""):
        node["obfs-param"] = obfsparam
    return node
