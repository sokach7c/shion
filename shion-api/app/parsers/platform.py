"""Surge / Loon / Quantumult X 完整配置与单行代理解析。"""

from __future__ import annotations

import re
from typing import Any

from app.parsers.canonical import canonicalize_node
from app.parsers.config_line import clean_none, parse_config_line_raw
from app.parsers.mihomo import split_ws_path_early_data
from app.parsers.peg import parse_loon, parse_qx, parse_surge
from app.parsers.util import Json, ParseError, is_number, is_record, js_number, js_parse_int


def _str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _num(value: Any) -> float | None:
    if is_number(value):
        return float(value)
    if isinstance(value, str) and value.strip():
        return js_number(value)
    return None


def _surge_port_hopping(raw: str) -> tuple[str, str | None]:
    match = re.search(
        r",\s*?port-hopping\s*?=\s*?[\"']?\s*?((\d+(-\d+)?)([,;]\d+(-\d+)?)*)\s*?[\"']?\s*?", raw, re.IGNORECASE
    )
    if not match:
        return raw, None
    ports = match[1].strip().replace(";", ",") if match[1] and match[1].strip() else None
    return raw.replace(match[0], "", 1), ports


def _endpoint(raw: str) -> tuple[str, int] | None:
    value = re.sub(r'^"|"$', "", raw.strip())
    if ":" not in value:
        return None
    index = value.rindex(":")
    server = re.sub(r"\]$", "", re.sub(r"^\[", "", value[:index])).strip()
    port = js_parse_int(value[index + 1 :])
    if not server or port is None or not 0 < port <= 65535:
        return None
    return server, port


def _reserved(value: str) -> list[int] | None:
    text = re.sub(r'^"|"$', "", re.sub(r"\]$", "", re.sub(r"^\[", "", value.strip())))
    items = [js_parse_int(item.strip()) for item in re.split(r"[/,]", text)] if text else []
    out = [item for item in items if item is not None]
    return out or None


def _csv(value: str) -> list[str]:
    return [re.sub(r'^"|"$', "", item.strip()) for item in value.split(",") if re.sub(r'^"|"$', "", item.strip())]


def _peer_kv(raw: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for match in re.finditer(r"([a-z-]+)\s*=\s*([^\"(),]+|\".*?\")", raw, re.IGNORECASE):
        key, value = match[1].strip().lower(), re.sub(r'^"|"$', "", match[2].strip())
        if key and value:
            out[key] = value
    return out


def _peer_list(raw: str) -> list[Json]:
    peers: list[Json] = []
    for match in re.finditer(r"\((.*?)\)", raw):
        kv = _peer_kv(match[1] or "")
        peer: Json = {}
        if kv.get("endpoint") and (endpoint := _endpoint(kv["endpoint"])):
            peer.update(server=endpoint[0], port=endpoint[1])
        for key in ("public-key", "pre-shared-key"):
            if kv.get(key):
                peer[key] = kv[key]
        if kv.get("allowed-ips"):
            peer["allowed-ips"] = _csv(kv["allowed-ips"])
        reserved = (
            _reserved(kv["reserved"])
            if kv.get("reserved")
            else _reserved(kv["client-id"])
            if kv.get("client-id")
            else None
        )
        if reserved:
            peer["reserved"] = reserved
        peers.append(peer)
    return peers


def _find_section(sections: dict[str, list[str]] | None, name: str) -> list[str] | None:
    target = name.strip().lower()
    return next((lines for section, lines in (sections or {}).items() if section.strip().lower() == target), None)


def _ini_assignments(lines: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith(("#", ";")) or "=" not in line:
            continue
        key, value = line.split("=", 1)
        if key.strip():
            out[key.strip().lower()] = value.strip()
    return out


def _search(pattern: str, text: str, group: int = 2) -> str | None:
    match = re.search(pattern, text, re.IGNORECASE)
    return match[group] if match else None


def _loon_wireguard(line: str) -> Json | None:
    name = _search(r"(^.*?)\s*?=\s*?wireguard\s*?,.+?\s*?=\s*?.+?", line, 1)
    name = name.strip() if name else None
    if not name:
        return None
    peers = _search(r",\s*?peers\s*?=\s*?\[\s*?\{\s*?(.+?)\s*?\}\s*?\]", line, 1)
    if not peers:
        return None
    endpoint = re.search(r"(,|^)\s*?endpoint\s*?=\s*?\"?(.+?):(\d+)\"?\s*?(,|$)", peers, re.IGNORECASE)
    server = endpoint[2].strip() if endpoint else None
    port = int(endpoint[3]) if endpoint else None
    if not server or port is None or not 0 < port <= 65535:
        return None
    field = lambda key, source=line: _search(rf"(,|^)\s*?{key}\s*?=\s*?\"?(.+?)\"?\s*?(,|$)", source)  # noqa: E731
    mtu = _search(r"(,|^)\s*?mtu\s*?=\s*?\"?(\d+?)\"?\s*?(,|$)", line)
    keepalive = _search(r"(,|^)\s*?keepalive\s*?=\s*?\"?(\d+?)\"?\s*?(,|$)", line)
    reserved = _search(r"(,|^)\s*?reserved\s*?=\s*?\"?(\[\s*?.+?\s*?\])\"?\s*?(,|$)", peers)
    allowed = _search(r"(,|^)\s*?allowed-ips\s*?=\s*?\"(.+?)\"\s*?(,|$)", peers)
    psk, public_key = field("preshared-key", peers), field("public-key", peers)
    dns = [v.strip() for v in (field("dns"), field("dnsv6")) if v]
    node: Json = {
        "type": "wireguard",
        "name": name,
        "server": server,
        "port": port,
        "ip": field("interface-ip"),
        "ipv6": field("interface-ipv6"),
        "private-key": field("private-key"),
    }
    if public_key:
        node["public-key"] = public_key
    if psk:
        node["pre-shared-key"] = psk
    if mtu:
        node["mtu"] = int(mtu)
    if keepalive:
        node["keepalive"] = int(keepalive)
    if reserved:
        node["reserved"] = _reserved(reserved)
    if allowed:
        node["allowed-ips"] = _csv(allowed)
    if dns:
        node.update(dns=dns, **{"remote-dns-resolve": True})
    peer: Json = {"server": server, "port": port}
    if public_key:
        peer["public-key"] = public_key
    if psk:
        peer["pre-shared-key"] = psk
    if allowed:
        peer["allowed-ips"] = _csv(allowed)
    if reserved:
        peer["reserved"] = _reserved(reserved)
    node.update(udp=True, peers=[peer])
    return node


def _surge_wireguard(proxy: Json, sections: dict[str, list[str]] | None) -> Json:
    section = _str(proxy.get("section-name"))
    if not section:
        raise ParseError("Surge WireGuard 缺少 section-name")
    lines = _find_section(sections, f"WireGuard {section}")
    if not lines:
        raise ParseError(f"未找到 WireGuard section: {section}")
    assignments = _ini_assignments(lines)
    peers = _peer_list(assignments.get("peer") or "")
    first = peers[0] if peers and is_record(peers[0]) else {}
    server, port = _str(first.get("server")), _num(first.get("port"))
    if not server or port is None or not port.is_integer() or not 0 < port <= 65535:
        raise ParseError(f"WireGuard section {section} 缺少有效 endpoint")
    node: Json = {
        "type": "wireguard",
        "name": _str(proxy.get("name")) or f"WireGuard-{section}",
        "server": server,
        "port": int(port),
        "ip": assignments.get("self-ip") or None,
        "ipv6": assignments.get("self-ip-v6") or None,
        "private-key": assignments.get("private-key") or None,
    }
    for key in ("public-key", "pre-shared-key"):
        if _str(first.get(key)):
            node[key] = _str(first.get(key))
    for key in ("mtu", "keepalive"):
        if assignments.get(key) and (value := js_parse_int(assignments[key])) is not None:
            node[key] = value
    if isinstance(first.get("reserved"), list):
        node["reserved"] = first["reserved"]
    if assignments.get("dns-server") and (dns := _csv(assignments["dns-server"])):
        node.update(dns=dns, **{"remote-dns-resolve": True})
    if isinstance(first.get("allowed-ips"), list):
        node["allowed-ips"] = first["allowed-ips"]
    node.update(udp=True, peers=peers)
    return node


def _normalize_in_place(proxy: Json) -> None:
    if not _str(proxy.get("type")).lower():
        raise ParseError("平台代理行缺少 type")
    if _str(proxy.get("type")).lower() == "http" and proxy.get("tls") is True:
        proxy["type"] = "https"
    if _str(proxy.get("network")) == "ws" and is_record(proxy.get("ws-opts")) and _str(proxy["ws-opts"].get("path")):
        path, early = split_ws_path_early_data(_str(proxy["ws-opts"]["path"]))
        if early is not None:
            proxy["ws-opts"].update(
                {"path": path, "early-data-header-name": "Sec-WebSocket-Protocol", "max-early-data": early}
            )
    if keystore := _str(proxy.get("keystore-private-key")):
        proxy["private-key"] = keystore
        proxy.pop("keystore-private-key", None)
    if tls_fp := _str(proxy.get("tls-fingerprint")):
        kind = _str(proxy.get("type")).lower()
        if kind in ("vmess", "vless", "trojan", "anytls") and not _str(proxy.get("client-fingerprint")):
            proxy["client-fingerprint"] = tls_fp
        if kind == "hysteria2" and not _str(proxy.get("fingerprint")):
            proxy["fingerprint"] = tls_fp
        if kind == "ssh" and not _str(proxy.get("server-fingerprint")):
            proxy["server-fingerprint"] = tls_fp
        proxy.pop("tls-fingerprint", None)
    kind = _str(proxy.get("type")).lower()
    if (sni := _str(proxy.get("sni"))) and kind in ("vmess", "vless") and not _str(proxy.get("servername")):
        proxy["servername"] = sni
        proxy.pop("sni", None)
    if kind == "anytls":
        network = _str(proxy.get("network")).lower()
        if network and network != "tcp":
            raise ParseError(f"AnyTLS 平台配置不支持 network={network}（Mihomo 仅支持纯 TCP）")
        if proxy.get("reality-opts") or _str(proxy.get("security")).lower() == "reality":
            raise ParseError("AnyTLS 平台配置不支持 Reality 参数（Mihomo 不支持）")
        if _str(proxy.get("servername")) and not _str(proxy.get("sni")):
            proxy["sni"] = _str(proxy["servername"])
            proxy.pop("servername", None)


def _ensure_core(proxy: Json, kind: str) -> None:
    if not _str(proxy.get("name")):
        raise ParseError(f"{kind} 代理行缺少 name")
    node_type = _str(proxy.get("type")).lower()
    if not node_type:
        raise ParseError(f"{kind} 代理行缺少 type")
    if node_type in ("trusttunnel", "direct", "external"):
        raise ParseError(f"不支持的平台代理类型: {node_type}")
    port = _num(proxy.get("port"))
    if not _str(proxy.get("server")) or port is None or not port.is_integer() or not 1 <= port <= 65535:
        raise ParseError(f"{kind} 代理行缺少 server/port 或端口无效")


def parse_platform_proxy_line(line: str, sections: dict[str, list[str]] | None = None) -> Json | None:
    text = line.strip()
    if not text:
        return None
    if wireguard := _loon_wireguard(text):
        _normalize_in_place(wireguard)
        _ensure_core(wireguard, "loon")
        return canonicalize_node(clean_none(wireguard))
    surge_line, ports = _surge_port_hopping(text)
    parsed, kind = parse_surge(surge_line), "surge"
    if parsed is not None and ports:
        parsed["ports"] = ports
    if parsed is None:
        parsed, kind = parse_loon(text), "loon"
    if parsed is None:
        parsed, kind = parse_qx(text), "qx"
    if parsed is None:
        return None
    resolved = _surge_wireguard(parsed, sections) if _str(parsed.get("type")).lower() == "wireguard-surge" else parsed
    _normalize_in_place(resolved)
    _ensure_core(resolved, kind)
    return canonicalize_node(clean_none(resolved))


def parse_config_line(line: str) -> Json:
    return canonicalize_node(clean_none(parse_config_line_raw(line)))


_SECTION_RE = re.compile(r"^\[(.+)\]$")


def section_map(content: str) -> dict[str, list[str]]:
    sections: dict[str, list[str]] = {}
    current = ""
    lines: list[str] = []
    for raw in re.split(r"\r?\n", content):
        match = _SECTION_RE.match(raw.strip())
        if match:
            if current:
                sections[current] = lines
            current, lines = match[1].strip(), []
            continue
        if current:
            lines.append(raw)
    if current:
        sections[current] = lines
    return sections


def is_section_header(line: str) -> bool:
    return bool(re.match(r"^\[.+\]$", line))


def looks_like_platform_config(content: str) -> bool:
    lines = [line.strip() for line in re.split(r"[\r\n]+", content)]
    return any(
        line
        and not line.startswith(("#", ";"))
        and is_section_header(line)
        and re.match(r"^\[[ \t]*(?:proxy|server_local|server_remote|wireguard\s+)", line, re.IGNORECASE)
        for line in lines
    )


def format_segment_error(segment: str, error: Exception, width: int = 50) -> str:
    return f"解析失败: {segment[:width]}... - {error or '未知错误'}"


def parse_platform_config(content: str) -> tuple[list[Json], list[str]]:
    nodes: list[Json] = []
    errors: list[str] = []
    sections = section_map(content)
    for name, lines in sections.items():
        if not re.fullmatch(r"proxy|server_local|server_remote", name.strip(), re.IGNORECASE):
            continue
        for raw in lines:
            line = raw.strip()
            if not line or line.startswith(("#", ";")) or re.match(r"^[^=]+=\s*direct\s*$", line, re.IGNORECASE):
                continue
            try:
                node = parse_platform_proxy_line(line, sections)
            except ValueError as error:
                errors.append(format_segment_error(line, error, 80))
                continue
            if node:
                nodes.append(node)
                continue
            try:
                nodes.append(parse_config_line(line))
            except ValueError as error:
                errors.append(format_segment_error(line, error, 80))
    return nodes, errors
