"""订阅内容预处理：HTML 拦截、Base64、SSD、Netch JSON、完整配置抽取。"""

from __future__ import annotations

import ipaddress
import json
import re

from app.parsers.content import is_clash_yaml_content
from app.parsers.platform import looks_like_platform_config
from app.parsers.protocols.ss import normalize_ss_plugin
from app.parsers.util import (
    MAX_ENTRIES,
    MAX_OUTPUT_BYTES,
    Json,
    ParseError,
    decode_base64,
    encode_base64,
    has_binary_chars,
    is_record,
    parse_port_number,
    safe_decode_uri_component,
    validate_tree,
)


def _looks_like_html(content: str) -> bool:
    text = content.strip()
    return bool(text) and (
        bool(re.match(r"^<!doctype html", text, re.IGNORECASE) or re.match(r"^<html[\s>]", text, re.IGNORECASE))
        or ("<head" in text and "<body" in text)
    )


def _try_decode_base64(content: str) -> str | None:
    compact = re.sub(r"\s", "", content)
    if not compact or not re.fullmatch(r"[A-Za-z0-9+/=_-]+", compact):
        return None
    try:
        decoded = decode_base64(content)
    except ParseError:
        return None
    return None if not decoded or has_binary_chars(decoded) else decoded


def _ssd_nodes(content: str) -> tuple[list[Json], list[str]]:
    raw = content.strip()
    try:
        parsed = json.loads(decode_base64(raw[6:]))
        validate_tree(parsed)
    except (ValueError, RecursionError):
        return [], ["SSD 订阅解析失败"]
    if not is_record(parsed):
        return [], ["SSD 订阅中未找到可转换的服务器条目"]
    default_port = parsed.get("port")
    default_method = parsed["encryption"].strip() if isinstance(parsed.get("encryption"), str) else ""
    default_password = parsed["password"] if isinstance(parsed.get("password"), str) else ""
    servers = parsed.get("servers")
    entries = servers if isinstance(servers, list) else list(servers.values()) if is_record(servers) else []
    if len(entries) > MAX_ENTRIES:
        return [], ["SSD 条目过多"]
    nodes: list[Json] = []
    size = 0
    for index, entry in enumerate(entries, 1):
        if not is_record(entry):
            continue
        host = entry.get("server")
        if not isinstance(host, str) or len(host) > 253 or "%" in host:
            continue
        try:
            host = str(ipaddress.ip_address(host[1:-1] if host.startswith("[") and host.endswith("]") else host))
        except ValueError:
            if not all(
                re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label) for label in host.split(".")
            ):
                continue
        port = parse_port_number(entry.get("port", default_port))
        method = entry["encryption"].strip() if isinstance(entry.get("encryption"), str) else default_method
        password = entry["password"] if isinstance(entry.get("password"), str) else default_password
        if not host or port is None or not 1 <= port <= 65535 or not method or not password:
            continue
        if isinstance(entry.get("remarks"), str) and entry["remarks"].strip():
            tag = entry["remarks"].strip()
        elif isinstance(parsed.get("airport"), str) and parsed["airport"].strip():
            tag = f"{parsed['airport'].strip()}-{index}"
        else:
            tag = f"SSD-{index}"
        tag = safe_decode_uri_component(tag)
        plugin_name = entry["plugin"].strip() if isinstance(entry.get("plugin"), str) else ""
        plugin_opts = entry["plugin_options"].strip() if isinstance(entry.get("plugin_options"), str) else ""
        node: Json = {
            "name": tag,
            "type": "ss",
            "server": host,
            "port": port,
            "cipher": method,
            "password": password,
            "udp": True,
        }
        if plugin_name:
            opts: Json = {}
            for part in plugin_opts.split(";"):
                key, sep, value = part.partition("=")
                if key:
                    opts[key] = value if sep else True
            node["plugin"], options = normalize_ss_plugin(plugin_name, opts)
            if options:
                node["plugin-opts"] = options
        size += len(json.dumps(node, ensure_ascii=False).encode())
        if size > MAX_OUTPUT_BYTES:
            return [], ["SSD 展开后超出限制"]
        nodes.append(node)
    return nodes, ([] if len(nodes) == len(entries) and nodes else ["SSD 包含无效服务器条目"])


def _looks_like_netch(content: str) -> bool:
    text = content.strip()
    if not text.startswith("{") or "Server" not in text:
        return False
    return "ModeFileNameType" in text or bool(re.search(r'"Server"\s*:\s*\[', text))


def _netch_to_links(content: str) -> tuple[str | None, str | None]:
    try:
        parsed = json.loads(content.strip())
        validate_tree(parsed)
    except (ValueError, RecursionError):
        return None, "Netch 配置解析失败"
    servers = parsed.get("Server") if is_record(parsed) else None
    if not isinstance(servers, list):
        return None, "Netch 配置缺少 Server 列表"
    links: list[str] = []
    for entry in servers:
        obj: Json | list | None = None
        if isinstance(entry, str):
            try:
                decoded = json.loads(entry)
                validate_tree(decoded)
            except (ValueError, RecursionError):
                decoded = None
            obj = decoded if isinstance(decoded, (dict, list)) else None
        elif isinstance(entry, (dict, list)):
            obj = entry
        if obj:
            links.append(f"netch://{encode_base64(json.dumps(obj, ensure_ascii=False, separators=(',', ':')))}")
    if not links:
        return None, "Netch 配置中未找到可转换的服务器条目"
    return "\n".join(links), None


def _extract_proxy_sections(content: str) -> tuple[str | None, str | None]:
    sections: list[tuple[str, list[str]]] = []
    current = ""
    lines: list[str] = []
    for raw in re.split(r"\r?\n", content):
        match = re.match(r"^\[(.+)\]$", raw.strip())
        if match:
            if current:
                sections.append((current, lines))
            current, lines = match[1].strip(), []
            continue
        if current:
            lines.append(raw)
    if current:
        sections.append((current, lines))
    included = [
        s
        for s in sections
        if re.fullmatch(r"server_local|server_remote|proxy", s[0], re.IGNORECASE)
        or re.match(r"^wireguard\s+", s[0], re.IGNORECASE)
    ]
    output = "\n\n".join("\n".join([f"[{name}]", *body]).rstrip() for name, body in included).strip()
    return (output, None) if output else (None, "未找到可提取的代理配置段")


def preprocess(content: str) -> tuple[str | list[Json], list[str]]:

    current = content.strip()
    for _ in range(3):
        if not current:
            break
        if _looks_like_html(current):
            return "", ["检测到 HTML 页面内容，疑似错误页或拦截页，已停止解析"]
        if (decoded := _try_decode_base64(current)) is not None:
            name, result, error = "base64", decoded.strip(), None
        elif re.match(r"^ssd://", current.strip(), re.IGNORECASE):
            return _ssd_nodes(current)
        elif _looks_like_netch(current):
            name = "netch-json"
            result, error = _netch_to_links(current)
        elif not is_clash_yaml_content(current) and looks_like_platform_config(current):
            name = "full-config"
            result, error = _extract_proxy_sections(current)
        else:
            break
        if not result:
            return "", [error or f"{name} 预处理失败"]
        result = result.strip()
        if not result or result == current:
            break
        current = result
    return current, []
