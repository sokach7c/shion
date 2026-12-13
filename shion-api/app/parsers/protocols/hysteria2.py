"""Hysteria2：hysteria2:// 或 hy2://，支持端口跳跃。"""

from __future__ import annotations

import re

from app.parsers.mihomo import ech_opts_from_share_value, normalize_certificate_fingerprint
from app.parsers.util import (
    Json,
    ParseError,
    SearchParams,
    normalize_ports_spec,
    pick_stable_port_from_ports,
    safe_decode_form,
    safe_decode_uri_component,
)


def _hop_interval(params: SearchParams) -> int | str | None:
    for key in ("hop-interval", "hop_interval", "hopInterval"):
        raw = (params.get(key) or "").strip()
        if not raw:
            continue
        if raw.isdigit():
            if int(raw) > 0:
                return int(raw)
            continue
        match = re.fullmatch(r"(\d+)-(\d+)", raw)
        if match and int(match[1]) > 0 and int(match[2]) >= int(match[1]):
            return f"{int(match[1])}-{int(match[2])}"
    return None


def _split_authority(value: str) -> tuple[str, str, str]:
    raw = value.strip().rstrip("/")
    if not raw:
        return "", "", ""
    user_info, host_port = ("", raw) if "@" not in raw else (raw[: raw.rindex("@")], raw[raw.rindex("@") + 1 :])
    if host_port.startswith("[") and "]" in host_port:
        end = host_port.index("]")
        rest = host_port[end + 1 :]
        if rest and not rest.startswith(":"):
            raise ParseError("无效的端口号")
        return user_info, host_port[1:end], rest[1:].rstrip("/") if rest.startswith(":") else ""
    if ":" not in host_port:
        return user_info, host_port, ""
    index = host_port.rindex(":")
    return user_info, host_port[:index], host_port[index + 1 :].rstrip("/")


def _bandwidth(value: str) -> str:
    return value if re.search(r"[kmg]?bps$", value, re.IGNORECASE) else f"{value} mbps"


def parse_hysteria2(uri: str) -> Json:
    if not uri.startswith(("hysteria2://", "hy2://")):
        raise ParseError("无效的 Hysteria2 链接")
    rest = re.sub(r"^(?:hy2|hysteria2)://", "", uri)
    rest, _, fragment = rest.partition("#")
    authority, _, query = rest.partition("?")
    params = SearchParams(query)
    user_info, server, port_spec = _split_authority(authority.strip())
    server = server.strip()
    password = (
        safe_decode_uri_component(user_info)
        or (
            params.get("password") or params.get("auth") or params.get("auth_str") or params.get("auth-str") or ""
        ).strip()
    )
    if not password or not server:
        raise ParseError("Hysteria2 配置缺少必要字段")
    query_ports = (params.get("ports") or params.get("mport") or "").strip()
    if authority.rstrip("/").endswith(":") or ((params.has("ports") or params.has("mport")) and not query_ports):
        raise ParseError("端口跳跃范围为空")
    port = pick_stable_port_from_ports(port_spec or "443")
    ports = normalize_ports_spec(query_ports or (port_spec if not port_spec.isdigit() else ""))
    if query_ports:
        port = pick_stable_port_from_ports(ports)
    node: Json = {
        "name": safe_decode_form(fragment) or "Hysteria2 节点",
        "type": "hysteria2",
        "server": server,
        "port": port,
        "password": password,
        "sni": params.get("sni") or params.get("peer") or server,
    }
    if any(params.get(k) in ("1", "true") for k in ("insecure", "allowInsecure", "allow_insecure")):
        node["skip-cert-verify"] = True
    obfs_value = (params.get("obfs") or "").strip().lower()
    obfs = None if obfs_value == "none" else obfs_value or None
    obfs_password = params.get("obfs-password") or params.get("obfs_password") or params.get("obfsPassword") or None
    if obfs and obfs not in ("salamander", "gecko"):
        raise ParseError(f"不支持的 Hysteria2 obfs: {obfs}")
    if obfs and not obfs_password:
        raise ParseError(f"Hysteria2 {obfs} obfs 缺少 obfs-password")
    if obfs:
        node["obfs"] = obfs
        node["obfs-password"] = obfs_password
    for field in ("obfs-min-packet-size", "obfs-max-packet-size"):
        raw = params.get(field)
        raw = raw if raw is not None else params.get(field.replace("-", "_"))
        if raw is None:
            continue
        if not (raw.isdigit() and raw.isascii()) or int(raw) > 2**53 - 1:
            raise ParseError(f"Hysteria2 {field} 需要非负整数")
        node[field] = int(raw)
    if params.has("ech"):
        node["ech-opts"] = ech_opts_from_share_value(params.get("ech"))
    if alpn := [s.strip() for s in (params.get("alpn") or "").strip().split(",") if s.strip()]:
        node["alpn"] = alpn
    if params.has("pinSHA256"):
        fingerprint = normalize_certificate_fingerprint(params.get("pinSHA256"))
        if not fingerprint:
            raise ParseError("pinSHA256 无效")
        node["fingerprint"] = fingerprint
    elif fingerprint := (params.get("fp") or params.get("fingerprint") or "").strip():
        node["fingerprint"] = fingerprint
    if up := params.get("up") or params.get("upmbps"):
        node["up"] = _bandwidth(up)
    if down := params.get("down") or params.get("downmbps"):
        node["down"] = _bandwidth(down)
    if ports and ports.strip():
        node["ports"] = ports.strip()
    if (hop := _hop_interval(params)) is not None:
        node["hop-interval"] = hop
    if seed := params.get("mldsa65-seed") or params.get("mldsa65_seed") or params.get("mldsa65Seed"):
        node["mldsa65-seed"] = seed
    return node
