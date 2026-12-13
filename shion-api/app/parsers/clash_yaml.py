"""Clash / Mihomo YAML：完整配置、proxies 列表或单个节点对象。"""

from __future__ import annotations

import re
from typing import Any

from app.parsers.canonical import canonicalize_node
from app.parsers.mihomo import (
    STRING_SCALAR_FIELDS,
    is_supported_node,
    node_endpoint_error,
    normalize_reality_short_id,
    split_ws_path_early_data,
    string_scalar,
)
from app.parsers.protocols.ss import normalize_ss_plugin
from app.parsers.util import (
    MAX_ENTRIES,
    MAX_FIELD_LENGTH,
    MAX_OUTPUT_BYTES,
    Json,
    ParseError,
    is_record,
    normalize_ports_spec_value,
    parse_port_number,
    pick_stable_port_from_ports,
    validate_tree,
)
from app.parsers.yaml_io import YamlParseError, load_subscription_yaml


def _apply_ws_early_data(node: Json) -> None:
    if str(node.get("network") or "") != "ws" or not is_record(node.get("ws-opts")):
        return
    opts = node["ws-opts"] = dict(node["ws-opts"])
    path = opts["path"].strip() if isinstance(opts.get("path"), str) else ""
    if not path:
        return
    ws_path, early = split_ws_path_early_data(path)
    if early is None:
        return
    opts["path"] = ws_path
    if opts.get("max-early-data") is None and opts.get("early-data-header-name") is None:
        opts.update({"early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early})


def _leading_spaces(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _repair_root_flow_list(text: str) -> str:
    lines = re.split(r"\r?\n", text)
    indents = [
        _leading_spaces(line)
        for line in lines
        if (t := line.strip()) and not t.startswith(("#", "-")) and t.find(":") > 0
    ]
    if not indents:
        return text
    root = min(indents)

    def is_proxies_key(trimmed: str) -> bool:
        return trimmed == "proxies:" or (trimmed.startswith("proxies:") and trimmed[8:].lstrip().startswith("#"))

    def is_flow_item(trimmed: str) -> bool:
        if not trimmed.startswith("- {"):
            return False
        close = trimmed.rfind("}")
        if close < 3:
            return False
        trailing = trimmed[close + 1 :].strip()
        return not trailing or trailing.startswith("#")

    start = next(
        (i for i, line in enumerate(lines) if _leading_spaces(line) == root and is_proxies_key(line.strip())), -1
    )
    if start < 0:
        return text
    items: list[int] = []
    for index in range(start + 1, len(lines)):
        trimmed = lines[index].strip()
        if not trimmed or trimmed.startswith("#"):
            continue
        indent = _leading_spaces(lines[index])
        if not trimmed.startswith("-") and indent <= root:
            break
        if indent < root or not is_flow_item(trimmed):
            return text
        items.append(index)
    if len(items) < 2:
        return text
    canonical = _leading_spaces(lines[items[0]])
    if canonical > 128 or len(items) > MAX_ENTRIES or len(text.encode()) + len(items) * canonical > MAX_OUTPUT_BYTES:
        raise YamlParseError("YAML 修复超出限制")
    if all(_leading_spaces(lines[i]) == canonical for i in items):
        return text
    for index in items:
        lines[index] = " " * canonical + lines[index].lstrip()
    return "\n".join(lines)


def _repair_inline_list(text: str) -> str:
    """修复“- name: x 后续 key 多缩进”的不合法列表项。"""
    lines = re.split(r"\r?\n", text)
    if len(lines) > 100000 or any(len(line) > MAX_FIELD_LENGTH for line in lines):
        raise YamlParseError("YAML 行数或行长超出限制")
    out: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        match = re.match(r"^([ \t]*)-[ \t]*(name[ \t]*:[ \t]*.+)$", line)
        if not match:
            out.append(line)
            index += 1
            continue
        dash = len(match[1])
        minimum = None
        end = index + 1
        while end < len(lines):
            trimmed = lines[end].strip()
            if not trimmed or trimmed.startswith("#"):
                end += 1
                continue
            indent = _leading_spaces(lines[end])
            if indent <= dash:
                break
            minimum = indent if minimum is None else min(minimum, indent)
            end += 1
        if minimum is not None and minimum > dash + 2:
            if minimum > 128:
                raise YamlParseError("YAML 缩进过深")
            out.append(" " * dash + "-")
            out.append(" " * minimum + match[2])
        else:
            out.append(line)
        out.extend(lines[index + 1 : end])
        index = end
    return "\n".join(out)


def normalize_yaml_node(raw: Any) -> Json | None:
    if not is_record(raw):
        return None
    validate_tree(raw)
    type_raw = (
        raw["type"] if isinstance(raw.get("type"), str) else str(raw.get("type") if raw.get("type") is not None else "")
    )
    kind = type_raw.strip().lower()
    if not kind:
        raise ParseError("缺少节点类型")
    name = raw.get("name") or "未命名节点"
    if not isinstance(name, str) or ("tls" in raw and raw["tls"] is None):
        raise ParseError("名称或 TLS 字段无效")
    proxy = dict(raw)
    for field in STRING_SCALAR_FIELDS:
        if proxy.get(field) is None:
            continue
        value = string_scalar(proxy[field])
        if value is None:
            raise ParseError(f"{field} 必须是字符串或可无损表示的整数")
        proxy[field] = value
    if kind in ("direct", "dns", "reject"):
        return {**proxy, "name": name, "type": kind}
    if kind == "wireguard" and isinstance(proxy.get("peers"), list):
        proxy["peers"] = [
            {**p, "port": parse_port_number(p.get("port"))} if is_record(p) else p for p in proxy["peers"]
        ]
    ports = normalize_ports_spec_value(proxy.get("ports"))
    is_hy2, is_hy = kind in ("hysteria2", "hy2"), kind in ("hysteria", "hy")
    port = parse_port_number(proxy.get("port"))
    if (is_hy or is_hy2) and "ports" in proxy:
        stable = pick_stable_port_from_ports(ports or "")
        if "port" not in proxy:
            port = stable
    base: Json = {**proxy, "name": name, "type": kind}
    if proxy.get("server") is not None:
        base["server"] = proxy["server"]
    if proxy.get("port") is not None or port is not None:
        base["port"] = port
    if (is_hy2 or is_hy) and ports:
        base["ports"] = ports
    base = {k: v for k, v in base.items() if v is not None}
    if error := node_endpoint_error(base):
        raise ParseError(error)
    _apply_ws_early_data(base)

    if kind == "ss":
        plugin, opts = normalize_ss_plugin(proxy.get("plugin"), proxy.get("plugin-opts"))
        node = {
            **base,
            "type": "ss",
            "cipher": proxy.get("cipher") or "aes-256-gcm",
            "password": proxy.get("password") or "",
        }
        node.pop("plugin", None)
        node.pop("plugin-opts", None)
        if plugin:
            node["plugin"] = plugin
        if opts:
            node["plugin-opts"] = opts
        return node
    if kind == "ssr":
        return {
            **base,
            "type": "ssr",
            "cipher": proxy.get("cipher") or "aes-256-cfb",
            "password": proxy.get("password") or "",
            "protocol": proxy.get("protocol") or "origin",
            "obfs": proxy.get("obfs") or "plain",
        }
    if kind == "vmess":
        alter = proxy.get("alterId", 0)
        if not re.fullmatch(r"[0-9]{1,5}", str(alter)) or int(alter) > 65535:
            raise ParseError("alterId 无效")
        return {
            **base,
            "type": "vmess",
            "uuid": proxy.get("uuid") or "",
            "alterId": int(alter),
            "cipher": proxy.get("cipher") or "auto",
        }
    if kind == "vless":
        node = {**base, "type": "vless", "uuid": proxy.get("uuid") or ""}
        node.pop("reality-opts", None)
        reality_raw = proxy.get("reality-opts")
        if "reality-opts" in proxy and (not is_record(reality_raw) or not reality_raw):
            raise ParseError("Reality 配置无效")
        if is_record(reality_raw):
            reality = dict(reality_raw)
            if isinstance(reality.get("public-key"), str):
                reality["public-key"] = reality["public-key"].strip()
            short_id = normalize_reality_short_id(reality.get("short-id"))
            if short_id:
                reality["short-id"] = short_id
            else:
                reality.pop("short-id", None)
            if reality:
                node["reality-opts"] = reality
        return node
    if kind in ("trojan", "anytls", "hysteria2", "hy2"):
        node = {**base, "type": "hysteria2" if kind == "hy2" else kind, "password": proxy.get("password") or ""}
        if kind in ("hysteria2", "hy2"):
            node.pop("ports", None)
            if ports:
                node["ports"] = ports
        return node
    if kind in ("hysteria", "hy"):
        node = {**base, "type": "hysteria", "protocol": proxy.get("protocol") or "udp"}
        node.pop("ports", None)
        if ports:
            node["ports"] = ports
        return node
    if kind in ("socks", "socks5", "socks4"):
        return {**base, "type": "socks5" if kind == "socks" else kind}
    if kind == "tuic":
        return {**base, "type": "tuic", "uuid": proxy.get("uuid") or "", "password": proxy.get("password") or ""}
    return {**base, "type": kind}


def parse_clash_yaml(content: str) -> tuple[list[Json], list[str]]:
    nodes: list[Json] = []
    errors: list[str] = []
    try:
        normalized = content.replace("\t", "  ")
        try:
            parsed = load_subscription_yaml(normalized)
        except YamlParseError:
            parsed = load_subscription_yaml(_repair_root_flow_list(_repair_inline_list(normalized)))
    except YamlParseError as error:
        return [], [f"YAML 解析错误: {error}"]
    if not parsed:
        return [], ["空的配置文件"]
    entries = parsed.get("proxies") if is_record(parsed) else parsed
    if isinstance(entries, list) and len(entries) > MAX_ENTRIES:
        return [], ["YAML 节点数量超出限制"]

    def add(proxy: Any, index: int = 1) -> None:
        try:
            node = normalize_yaml_node(proxy)
            if node:
                node = canonicalize_node(node)
                if not is_supported_node(node):
                    raise ParseError("节点字段无效")
                nodes.append(node)
        except (ValueError, TypeError, OverflowError):
            errors.append(f"第 {index} 个节点解析失败：协议或字段无效")

    if is_record(parsed):
        if isinstance(parsed.get("proxies"), list):
            for index, proxy in enumerate(parsed["proxies"], 1):
                add(proxy, index)
        else:
            add(parsed)
        providers = parsed.get("proxy-providers")
        if is_record(providers) and providers:
            errors.append("检测到 proxy-providers 配置，无法直接展开其中的节点，请改用订阅链接或直接粘贴节点内容")
    elif isinstance(parsed, list):
        for index, proxy in enumerate(parsed, 1):
            if is_record(proxy):
                add(proxy, index)
    else:
        errors.append("无法识别为 Clash YAML（缺少 proxies 或节点字段）")
    return nodes, errors
