"""Extended source parsing: Base64 Clash YAML, Surge policies, client JSONs, and sing-box JSON."""

from __future__ import annotations

import json
import re
from typing import Any

from app.parsers.canonical import canonicalize_node, normalize_parse_result
from app.parsers.clash_yaml import _repair_inline_list, _repair_root_flow_list
from app.parsers.content import is_clash_yaml_content, parse_content
from app.parsers.mihomo import is_reality_public_key, is_supported_node
from app.parsers.preprocess import _try_decode_base64, preprocess
from app.parsers.util import (
    MAX_ENTRIES,
    MAX_OUTPUT_BYTES,
    Json,
    ParseError,
    as_dict,
    decode_base64,
    is_int,
    is_record,
    parse_boolish,
    parse_date_like_seconds,
    parse_port_number,
    pick_stable_port_from_ports,
    validate_tree,
)
from app.parsers.yaml_io import YamlParseError, load_subscription_yaml


def extract_ssd_userinfo(content: str) -> Json:
    text = content.strip()
    if not text.lower().startswith("ssd://"):
        return {}
    try:
        parsed = json.loads(decode_base64(text[6:]))
    except (ValueError, RecursionError):
        return {}
    if not is_record(parsed):
        return {}
    info: Json = {}
    try:
        raw_used = parsed.get("traffic_used")
        raw_total = parsed.get("traffic_total")
        used = float(raw_used) if raw_used is not None else None
        total = float(raw_total) if raw_total is not None else None
    except (TypeError, ValueError, OverflowError):
        used = total = None
    if used is not None and 0 <= used < 2**33:
        info["upload"] = 0
        info["download"] = round(used * (1024**3))
    if total is not None and 0 < total < 2**33:
        info["total"] = round(total * (1024**3))
    if isinstance(parsed.get("expiry"), str) and parsed["expiry"].strip():
        expire = parse_date_like_seconds(parsed["expiry"])
        if expire is not None:
            info["expire"] = expire
    return info


def _load_repaired_clash_yaml(text: str) -> Json | None:
    if not is_clash_yaml_content(text):
        return None
    normalized = text.replace("\t", "  ")
    try:
        document = load_subscription_yaml(normalized)
    except YamlParseError:
        try:
            document = load_subscription_yaml(_repair_root_flow_list(_repair_inline_list(normalized)))
        except YamlParseError:
            return None
    if isinstance(document, dict) and (
        isinstance(document.get("proxies"), list)
        or isinstance(document.get("proxy-groups"), list)
        or isinstance(document.get("rules"), list)
    ):
        try:
            validate_tree(document)
        except ValueError:
            return None
        return document
    return None


def _parse_duration_seconds(value: Any, default: int = 300) -> int:
    if is_int(value) and value > 0:
        return value
    text = str(value or "").strip().lower()
    if match := re.fullmatch(r"([0-9]{1,9})\s*([smh]?)", text):
        num = int(match[1])
        unit = match[2] or "s"
        scale = {"s": 1, "m": 60, "h": 3600}[unit]
        return max(1, num * scale)
    return default


def _boolean(value: Any) -> bool:
    parsed = parse_boolish(value)
    if parsed is None:
        raise ParseError("布尔字段无效")
    return parsed


def _singbox_outbound_to_clash(item: Json) -> Json | None:
    validate_tree(item)
    for field in ("tls", "transport", "multiplex"):
        if field in item and not is_record(item[field]):
            raise ParseError("出站配置必须是对象")
    for section in (item, item.get("tls", {})):
        for key in (
            "enabled",
            "insecure",
            "disable_sni",
            "tcp_fast_open",
            "global_padding",
            "authenticated_length",
            "zero_rtt_handshake",
        ):
            if key in section:
                section[key] = _boolean(section[key])
    tls_options = item.get("tls", {})
    for key in ("utls", "reality", "ech"):
        if key in tls_options and not is_record(tls_options[key]):
            raise ParseError("TLS 扩展必须是对象")
        options = tls_options.get(key, {})
        if "enabled" in options:
            options["enabled"] = _boolean(options["enabled"])
    if tls_options.get("reality", {}).get("enabled") and not tls_options.get("enabled"):
        raise ParseError("Reality 需要 TLS")
    if tls_options.get("certificate_public_key_sha256"):
        raise ParseError("无法等价转换公钥固定")
    kind = str(item.get("type") or "").lower()
    tag = item["tag"].strip() if isinstance(item.get("tag"), str) else ""
    if not tag or kind in ("direct", "block", "dns", "selector", "urltest"):
        return None

    if kind == "wireguard":
        node: Json = {"name": tag, "type": "wireguard", "private-key": item.get("private_key") or ""}
        addresses = item.get("address") or []
        if isinstance(addresses, str):
            addresses = [addresses]
        if not isinstance(addresses, list) or not all(isinstance(address, str) for address in addresses):
            return None
        for addr in addresses:
            text = str(addr).strip()
            if ":" in text and "ipv6" not in node:
                node["ipv6"] = text
            elif text and "ip" not in node:
                node["ip"] = text
        if is_int(item.get("mtu")):
            node["mtu"] = item["mtu"]
        if item.get("detour"):
            node["dialer-proxy"] = item["detour"]
        raw_peers = item.get("peers")
        if isinstance(raw_peers, list) and raw_peers:
            peers = []
            for p in raw_peers:
                if not is_record(p):
                    continue
                peer: Json = {
                    "server": p.get("address") or p.get("server") or "",
                    "port": parse_port_number(p.get("port") or p.get("server_port")),
                    "public-key": p.get("public_key") or "",
                }
                if p.get("pre_shared_key"):
                    peer["pre-shared-key"] = p["pre_shared_key"]
                if p.get("allowed_ips"):
                    peer["allowed-ips"] = p["allowed_ips"]
                if p.get("reserved"):
                    peer["reserved"] = p["reserved"]
                if is_int(p.get("persistent_keepalive_interval")):
                    peer["persistent-keepalive"] = p["persistent_keepalive_interval"]
                if peer["server"] and peer["port"] and peer["public-key"]:
                    peers.append(peer)
            if len(peers) == 1:
                p0 = peers[0]
                node.update(server=p0["server"], port=p0["port"], **{"public-key": p0["public-key"]})
                for k in ("pre-shared-key", "allowed-ips", "reserved", "persistent-keepalive"):
                    if k in p0:
                        node[k] = p0[k]
            elif peers:
                node["peers"] = peers
                node["server"] = peers[0]["server"]
                node["port"] = peers[0]["port"]
            else:
                return None
        else:
            server = item.get("server")
            port = parse_port_number(item.get("server_port"))
            pub = item.get("peer_public_key")
            if not server or not port or not pub:
                return None
            node.update(server=server, port=port, **{"public-key": pub})
            if item.get("pre_shared_key"):
                node["pre-shared-key"] = item["pre_shared_key"]
            if item.get("reserved"):
                node["reserved"] = item["reserved"]
        return canonicalize_node(node)

    server = item.get("server")
    port = parse_port_number(item.get("server_port"))
    ports_spec = None
    if kind in ("hysteria", "hysteria2") and "server_ports" in item:
        if not isinstance(item["server_ports"], list) or not item["server_ports"]:
            return None
        converted_ports = []
        for entry in item["server_ports"]:
            parts = str(entry).split(":")
            if len(parts) != 2 or not all(parse_port_number(part) for part in parts):
                return None
            converted_ports.append(parts[0] if parts[0] == parts[1] else f"{parts[0]}-{parts[1]}")
        ports_spec = ",".join(converted_ports)
        port = pick_stable_port_from_ports(ports_spec)
    if not isinstance(server, str) or not server.strip() or port is None:
        return None

    clash_type = {"shadowsocks": "ss", "socks": "socks5"}.get(kind, kind)
    if clash_type not in (
        "vless",
        "vmess",
        "trojan",
        "ss",
        "hysteria",
        "hysteria2",
        "tuic",
        "anytls",
        "socks5",
        "http",
        "ssh",
    ):
        return None
    node = {"name": tag, "type": clash_type, "server": server, "port": port}
    if ports_spec:
        node["ports"] = ports_spec
    if item.get("detour"):
        node["dialer-proxy"] = item["detour"]
    if item.get("tcp_fast_open") is not None:
        node["tfo"] = item["tcp_fast_open"]
    if item.get("network") == "tcp":
        node["udp"] = False

    if clash_type in ("vless", "vmess"):
        node["uuid"] = item.get("uuid") or ""
        if item.get("packet_encoding"):
            node["packet-encoding"] = item["packet_encoding"]
        if clash_type == "vless" and item.get("flow"):
            node["flow"] = item["flow"]
        if clash_type == "vmess":
            node["cipher"] = item.get("security") or "auto"
            node["alterId"] = item.get("alter_id", 0)
            if item.get("global_padding") is not None:
                node["global-padding"] = item["global_padding"]
            if item.get("authenticated_length") is not None:
                node["authenticated-length"] = item["authenticated_length"]
    elif clash_type == "ss":
        node["cipher"] = item.get("method") or "aes-256-gcm"
        node["password"] = item.get("password") or ""
        if item.get("plugin"):
            plugin = "obfs" if item["plugin"] == "obfs-local" else str(item["plugin"])
            node["plugin"] = plugin
            if opts := parse_ss_plugin_opts(plugin, item.get("plugin_opts")):
                node["plugin-opts"] = opts
        if isinstance(uot := item.get("udp_over_tcp"), dict):
            node["udp-over-tcp"] = _boolean(uot.get("enabled", False))
            if is_int(uot.get("version")):
                node["udp-over-tcp-version"] = uot["version"]
        elif isinstance(uot, bool):
            node["udp-over-tcp"] = uot
    elif clash_type in ("trojan", "anytls"):
        node["password"] = item.get("password") or ""
        if clash_type == "anytls":
            if is_int(item.get("min_idle_session")):
                node["min-idle-session"] = item["min_idle_session"]
            for old, new in (
                ("idle_session_check_interval", "idle-session-check-interval"),
                ("idle_session_timeout", "idle-session-timeout"),
            ):
                if item.get(old) is not None:
                    node[new] = _parse_duration_seconds(item[old])
    elif clash_type == "hysteria2":
        node["password"] = item.get("password") or ""
        if item.get("hop_interval") is not None:
            node["hop-interval"] = _parse_duration_seconds(item["hop_interval"])
        if is_int(item.get("up_mbps")):
            node["up"] = f"{item['up_mbps']} mbps"
        if is_int(item.get("down_mbps")):
            node["down"] = f"{item['down_mbps']} mbps"
        if isinstance(obfs := item.get("obfs"), dict) and obfs.get("type"):
            node["obfs"] = obfs["type"]
            if obfs.get("password"):
                node["obfs-password"] = obfs["password"]
    elif clash_type == "hysteria":
        if (item.get("auth_str") and item.get("auth")) or any(
            key in item and not isinstance(item[key], str) for key in ("auth", "auth_str")
        ):
            return None
        if item.get("auth_str"):
            node["auth-str"] = item["auth_str"]
        elif item.get("auth"):
            node["auth"] = item["auth"]
        if item.get("obfs"):
            node["obfs"] = item["obfs"]
        if is_int(item.get("up_mbps")):
            node["up"] = f"{item['up_mbps']} mbps"
        if is_int(item.get("down_mbps")):
            node["down"] = f"{item['down_mbps']} mbps"
    elif clash_type == "tuic":
        node["uuid"] = item.get("uuid") or ""
        node["password"] = item.get("password") or ""
        for old, new in (
            ("congestion_control", "congestion-controller"),
            ("udp_relay_mode", "udp-relay-mode"),
            ("zero_rtt_handshake", "reduce-rtt"),
        ):
            if item.get(old) is not None:
                node[new] = item[old]
    elif clash_type in ("socks5", "http", "ssh"):
        user = item.get("user") if clash_type == "ssh" else item.get("username")
        if user:
            node["username"] = user
        if item.get("password"):
            node["password"] = item["password"]
        if clash_type == "ssh":
            for old, new in (
                ("private_key", "private-key"),
                ("private_key_passphrase", "private-key-passphrase"),
                ("host_key", "host-key"),
                ("host_key_algorithms", "host-key-algorithms"),
            ):
                if item.get(old):
                    node[new] = item[old]

    if isinstance(tls_cfg := item.get("tls"), dict) and tls_cfg.get("enabled"):
        node["tls"] = True
        if tls_cfg.get("server_name"):
            node["sni" if clash_type in ("trojan", "hysteria", "hysteria2", "tuic", "anytls") else "servername"] = (
                tls_cfg["server_name"]
            )
        if tls_cfg.get("insecure") is not None:
            node["skip-cert-verify"] = tls_cfg["insecure"]
        if tls_cfg.get("alpn"):
            node["alpn"] = tls_cfg["alpn"] if isinstance(tls_cfg["alpn"], list) else [tls_cfg["alpn"]]
        if tls_cfg.get("disable_sni"):
            node["disable-sni"] = True
        if tls_cfg.get("min_version") == "1.3":
            node["tls13"] = True
        if isinstance(utls := tls_cfg.get("utls"), dict) and utls.get("enabled") and utls.get("fingerprint"):
            node["client-fingerprint"] = utls["fingerprint"]
        if isinstance(reality := tls_cfg.get("reality"), dict) and reality.get("enabled"):
            if clash_type != "vless" or not is_reality_public_key(reality.get("public_key")):
                return None
            node["reality-opts"] = {
                "public-key": reality["public_key"],
                **({"short-id": reality["short_id"]} if reality.get("short_id") else {}),
            }
        if isinstance(ech := tls_cfg.get("ech"), dict) and ech.get("enabled"):
            ech_out: Json = {"enable": True}
            cfg = ech.get("config")
            if isinstance(cfg, list) and cfg:
                ech_out["config"] = str(cfg[0])
            elif isinstance(cfg, str) and cfg:
                ech_out["config"] = cfg
            if ech.get("query_server_name"):
                ech_out["query-server-name"] = ech["query_server_name"]
            node["ech-opts"] = ech_out

    if isinstance(tr := item.get("transport"), dict) and tr.get("type"):
        tr_type = str(tr["type"]).lower()
        if tr_type not in ("ws", "httpupgrade", "grpc", "http") or ("headers" in tr and not is_record(tr["headers"])):
            return None
        if tr_type in ("ws", "httpupgrade"):
            node["network"] = "ws"
            ws_opts: Json = {"path": tr.get("path") or "/"}
            headers = dict(tr.get("headers") or {}) if isinstance(tr.get("headers"), dict) else {}
            if tr.get("host") and not any(k.lower() == "host" for k in headers):
                headers["Host"] = str(tr["host"])
            if headers:
                ws_opts["headers"] = headers
            if tr_type == "httpupgrade":
                ws_opts["v2ray-http-upgrade"] = True
            else:
                if tr.get("max_early_data"):
                    ws_opts["max-early-data"] = tr["max_early_data"]
                if tr.get("early_data_header_name"):
                    ws_opts["early-data-header-name"] = tr["early_data_header_name"]
            node["ws-opts"] = ws_opts
        elif tr_type == "grpc":
            node["network"] = "grpc"
            node["grpc-opts"] = {"grpc-service-name": tr.get("service_name") or ""}
        elif tr_type == "http":
            node["network"] = "h2" if node.get("tls") else "http"
            if node["network"] == "h2":
                h2_opts: Json = {"path": tr.get("path") or "/"}
                if tr.get("host"):
                    h2_opts["host"] = tr["host"] if isinstance(tr["host"], list) else [tr["host"]]
                node["h2-opts"] = h2_opts
            else:
                http_opts: Json = {"path": [tr.get("path") or "/"]}
                if tr.get("method"):
                    http_opts["method"] = tr["method"]
                headers = dict(tr.get("headers") or {}) if isinstance(tr.get("headers"), dict) else {}
                if tr.get("host"):
                    headers["Host"] = tr["host"] if isinstance(tr["host"], list) else [tr["host"]]
                if headers:
                    http_opts["headers"] = headers
                node["http-opts"] = http_opts

    if isinstance(mux := item.get("multiplex"), dict) and _boolean(mux.get("enabled", False)):
        smux: Json = {"enabled": True}
        for old, new in (
            ("protocol", "protocol"),
            ("max_connections", "max-connections"),
            ("min_streams", "min-streams"),
            ("max_streams", "max-streams"),
            ("padding", "padding"),
        ):
            if mux.get(old) is not None:
                smux[new] = mux[old]
        node["smux"] = smux
    return canonicalize_node(node)


def _parse_singbox_json(doc: Json, nodes_only: bool) -> tuple[list[Json], list[str], Json | None, int] | None:
    outbounds = doc.get("outbounds")
    endpoints = doc.get("endpoints")
    if not isinstance(outbounds, list) and not isinstance(endpoints, list):
        return None
    items = [*(outbounds if isinstance(outbounds, list) else []), *(endpoints if isinstance(endpoints, list) else [])]
    if not any(is_record(x) and isinstance(x.get("type"), str) and "tag" in x for x in items):
        return None

    nodes: list[Json] = []
    groups: list[Json] = []
    failed = 0
    if len(items) > MAX_ENTRIES:
        return [], ["出站数量超出限制"], None, len(items)
    for item in items:
        if not is_record(item):
            failed += 1
            continue
        kind = str(item.get("type") or "").lower()
        if kind in ("selector", "urltest") and isinstance(item.get("tag"), str):
            if not isinstance(item.get("outbounds"), list):
                failed += 1
                continue
            if nodes_only:
                continue
            members = [member for member in item["outbounds"] if isinstance(member, str)]
            group: Json = {
                "name": item["tag"],
                "type": "url-test" if kind == "urltest" else "select",
                "proxies": members,
            }
            if kind == "urltest":
                if isinstance(item.get("url"), str) and item["url"]:
                    group["url"] = item["url"]
                group["interval"] = _parse_duration_seconds(item.get("interval"), 300)
                if is_int(item.get("tolerance")):
                    group["tolerance"] = item["tolerance"]
            groups.append(group)
            continue
        if kind in ("direct", "block", "dns"):
            continue
        try:
            converted = _singbox_outbound_to_clash(item)
            if not converted or not is_supported_node(converted):
                raise ParseError("出站字段无效")
            nodes.append(converted)
        except (TypeError, ValueError, OverflowError):
            failed += 1

    rules: list[str] = []
    rule_providers: Json = {}
    size = 0
    warnings = [f"{failed} 条 sing-box 出站无法转换为通用节点，已跳过"] if failed else []
    if not nodes_only and isinstance(route := doc.get("route"), dict):
        for rs in route["rule_set"] if isinstance(route.get("rule_set"), list) else []:
            if is_record(rs) and isinstance(rs.get("tag"), str) and isinstance(rs.get("url"), str):
                rule_providers[rs["tag"]] = {"type": "http", "url": rs["url"], "behavior": "classical"}
        for rule in route["rules"] if isinstance(route.get("rules"), list) else []:
            if not is_record(rule):
                continue
            action = str(rule.get("action") or "route").lower()
            if action in ("sniff", "hijack-dns", "resolve"):
                continue
            target = "REJECT" if action == "reject" else rule.get("outbound")
            if not isinstance(target, str) or not target:
                continue
            if len(target) > 1024:
                return nodes, [*warnings, "规则目标过长，已跳过路由"], None, failed
            for sb_key, clash_key in (
                ("domain", "DOMAIN"),
                ("domain_suffix", "DOMAIN-SUFFIX"),
                ("domain_keyword", "DOMAIN-KEYWORD"),
                ("domain_regex", "DOMAIN-REGEX"),
                ("ip_cidr", "IP-CIDR"),
                ("source_ip_cidr", "SRC-IP-CIDR"),
                ("process_name", "PROCESS-NAME"),
                ("process_path", "PROCESS-PATH"),
                ("network", "NETWORK"),
                ("rule_set", "RULE-SET"),
            ):
                values = rule.get(sb_key)
                if values is None:
                    continue
                for val in values if isinstance(values, list) else [values]:
                    if not isinstance(val, str):
                        continue
                    ck = "IP-CIDR6" if clash_key == "IP-CIDR" and ":" in str(val) else clash_key
                    line = f"{ck},{val},{target}"
                    size += len(line.encode())
                    if size > MAX_OUTPUT_BYTES or len(rules) >= MAX_ENTRIES:
                        return nodes, [*warnings, "路由规则展开超出限制"], None, failed
                    rules.append(line)
        if isinstance(route.get("final"), str) and route["final"]:
            rules.append(f"MATCH,{route['final']}")

    config = (
        {"proxies": nodes, "proxy-groups": groups, "rules": rules, "rule-providers": rule_providers}
        if (groups or rules)
        else None
    )
    return nodes, warnings, config, failed


def _parse_client_json(text: str, *, nodes_only: bool = False) -> tuple[list[Json], list[str], Json | None, int] | None:
    stripped = text.strip()
    if not stripped.startswith("{"):
        return None
    try:
        doc = json.loads(stripped)
    except json.JSONDecodeError:
        return None
    except (ValueError, RecursionError):
        return [], ["JSON 嵌套或数值超出限制"], None, 1
    if not is_record(doc):
        return None
    try:
        validate_tree(doc, finite=False)
    except ValueError:
        return [], ["JSON 字段或展开规模超出限制"], None, 1

    # 1. sing-box JSON
    if singbox := _parse_singbox_json(doc, nodes_only):
        return singbox

    nodes: list[Json] = []
    failed = 0

    # 2. SIP008 / SS Android JSON: {"version": 1, "servers": [...]} or {"proxy_apps": ..., "servers": [...]}
    if isinstance(doc.get("servers"), list):
        for idx, item in enumerate(doc["servers"], 1):
            if not is_record(item):
                failed += 1
                continue
            server = item.get("server")
            port = parse_port_number(item.get("server_port") or item.get("port"))
            method = item.get("method") or item.get("encryption")
            password = item.get("password")
            if port is None or not all(isinstance(value, str) and value for value in (server, method, password)):
                failed += 1
                continue
            node: Json = {
                "name": str(item.get("remarks") or f"SS-{idx}"),
                "type": "ss",
                "server": str(server),
                "port": port,
                "cipher": str(method),
                "password": str(password),
                "udp": True,
            }
            if item.get("plugin"):
                plugin = str(item["plugin"])
                node["plugin"] = plugin
                if opts := parse_ss_plugin_opts(plugin, item.get("plugin_opts")):
                    node["plugin-opts"] = opts
            nodes.append(canonicalize_node(node))
        warnings = [f"{failed} 条 JSON 服务器条目无法解析，已跳过"] if failed else []
        return nodes, warnings, None, failed

    # 3. Shadowsocks / ShadowsocksR Windows gui-config.json: {"configs": [...]}
    if isinstance(doc.get("configs"), list):
        for idx, item in enumerate(doc["configs"], 1):
            if not is_record(item):
                failed += 1
                continue
            server = item.get("server")
            port = parse_port_number(item.get("server_port"))
            method = item.get("method")
            password = item.get("password")
            if port is None or not all(isinstance(value, str) and value for value in (server, method, password)):
                failed += 1
                continue
            is_ssr = bool(item.get("protocol") or item.get("obfs"))
            node = {
                "name": str(item.get("remarks") or f"{'SSR' if is_ssr else 'SS'}-{idx}"),
                "type": "ssr" if is_ssr else "ss",
                "server": str(server),
                "port": port,
                "cipher": str(method),
                "password": str(password),
                "udp": True,
            }
            if is_ssr:
                node["protocol"] = str(item.get("protocol") or "origin")
                node["obfs"] = str(item.get("obfs") or "plain")
                if item.get("protocolparam"):
                    node["protocol-param"] = str(item["protocolparam"])
                if item.get("obfsparam"):
                    node["obfs-param"] = str(item["obfsparam"])
            nodes.append(canonicalize_node(node))
        warnings = [f"{failed} 条 gui-config 服务器条目无法解析，已跳过"] if failed else []
        return nodes, warnings, None, failed

    # 4. V2Ray / v2rayN JSON config: {"outbounds": [{"protocol": "vmess"|"vless", "settings": {"vnext": [...]}}]}
    if isinstance(doc.get("outbounds"), list):
        size = 0
        for idx, ob in enumerate(doc["outbounds"], 1):
            if not is_record(ob):
                continue
            proto = str(ob.get("protocol") or "").lower()
            settings = as_dict(ob.get("settings"))
            stream = as_dict(ob.get("streamSettings"))
            if "streamSettings" in ob and not is_record(ob["streamSettings"]):
                failed += 1
                continue
            if proto in ("vmess", "vless") and isinstance(settings.get("vnext"), list):
                for vnext in settings["vnext"]:
                    if not is_record(vnext):
                        continue
                    server = vnext.get("address")
                    port = parse_port_number(vnext.get("port"))
                    raw_users = vnext.get("users")
                    users = raw_users if isinstance(raw_users, list) else []
                    user = as_dict(users[0]) if users else {}
                    uid = user.get("id")
                    if not isinstance(server, str) or not server or port is None or not isinstance(uid, str) or not uid:
                        failed += 1
                        continue
                    node = {
                        "name": str(ob.get("tag") or f"{proto.upper()}-{idx}"),
                        "type": proto,
                        "server": str(server),
                        "port": port,
                        "uuid": str(uid),
                        "udp": True,
                    }
                    if proto == "vmess":
                        node["cipher"] = str(user.get("security") or "auto")
                        alter = user.get("alterId", 0)
                        if not re.fullmatch(r"[0-9]{1,5}", str(alter)) or int(alter) > 65535:
                            failed += 1
                            continue
                        node["alterId"] = int(alter)
                    elif user.get("flow"):
                        node["flow"] = str(user["flow"])
                    security = str(stream.get("security", "none")).lower()
                    if security not in ("none", "tls", "reality"):
                        failed += 1
                        continue
                    if security in ("tls", "reality"):
                        node["tls"] = True
                        tls_s = stream.get(f"{security}Settings", {})
                        if not is_record(tls_s):
                            failed += 1
                            continue
                        if security == "reality":
                            public_key = tls_s.get("publicKey") or tls_s.get("password")
                            if proto != "vless" or not is_reality_public_key(public_key):
                                failed += 1
                                continue
                            node["reality-opts"] = {"public-key": public_key, "short-id": tls_s.get("shortId", "")}
                        if tls_s.get("fingerprint"):
                            node["client-fingerprint"] = tls_s["fingerprint"]
                        if tls_s.get("serverName"):
                            node["servername"] = str(tls_s["serverName"])
                        if "allowInsecure" in tls_s:
                            insecure = parse_boolish(tls_s["allowInsecure"])
                            if insecure is None:
                                failed += 1
                                continue
                            node["skip-cert-verify"] = insecure
                    net = str(stream.get("network") or "tcp").lower()
                    if net not in ("tcp", "ws", "grpc"):
                        failed += 1
                        continue
                    node["network"] = net
                    if net == "ws" and (ws_s := as_dict(stream.get("wsSettings"))):
                        node["ws-opts"] = {
                            "path": ws_s.get("path") or "/",
                            **({"headers": ws_s["headers"]} if isinstance(ws_s.get("headers"), dict) else {}),
                        }
                    elif net == "grpc" and (grpc_s := as_dict(stream.get("grpcSettings"))):
                        node["grpc-opts"] = {"grpc-service-name": grpc_s.get("serviceName") or ""}
                    try:
                        validate_tree(node)
                        size += len(json.dumps(node, ensure_ascii=False).encode())
                        if size > MAX_OUTPUT_BYTES or len(nodes) >= MAX_ENTRIES:
                            return [], ["V2Ray 出站展开超出限制"], None, 1
                        converted = canonicalize_node(node)
                        if not is_supported_node(converted):
                            raise ParseError("V2Ray 出站字段无效")
                        nodes.append(converted)
                    except (ValueError, TypeError, OverflowError):
                        failed += 1
        if nodes or failed:
            warnings = [f"{failed} 条 V2Ray JSON 出站无法解析，已跳过"] if failed else []
            return nodes, warnings, None, failed

    return None


def _parse_surge_policies(text: str, nodes: list[Json]) -> Json | None:
    """Extract [Proxy Group] and [Rule] sections from a full Surge/Loon INI config."""
    sections: dict[str, list[str]] = {}
    current = ""
    for raw in re.split(r"\r?\n", text):
        line = raw.strip()
        if not line or line.startswith(("#", ";", "//")):
            continue
        if match := re.match(r"^\[(.+)\]$", line):
            current = match[1].strip().lower()
            sections.setdefault(current, [])
            continue
        if current:
            sections[current].append(line)
    if "proxy group" not in sections and "rule" not in sections:
        return None
    groups: list[Json] = []
    for line in sections.get("proxy group", []):
        if "=" not in line:
            continue
        name, rhs = (part.strip() for part in line.split("=", 1))
        parts = [part.strip() for part in rhs.split(",") if part.strip()]
        if not name or not parts:
            continue
        gtype = parts[0].lower()
        if gtype not in ("select", "url-test", "fallback", "load-balance", "smart"):
            continue
        group: Json = {"name": name, "type": "url-test" if gtype == "smart" else gtype, "proxies": []}
        for token in parts[1:]:
            if "=" in token:
                k, v = (p.strip() for p in token.split("=", 1))
                kl = k.lower()
                if kl == "url":
                    group["url"] = v
                elif kl == "interval" and v.isdigit() and int(v) > 0:
                    group["interval"] = int(v)
                elif kl == "tolerance" and v.isdigit():
                    group["tolerance"] = int(v)
                elif kl == "include-all-proxies" and v.lower() in ("true", "1"):
                    group["include-all-proxies"] = True
                elif kl == "policy-regex-filter":
                    group["filter"] = v
            else:
                group["proxies"].append(token)
        groups.append(group)

    rules: list[str] = []
    rule_providers: Json = {}
    provider_idx = 0
    for line in sections.get("rule", []):
        parts = [part.strip() for part in line.split(",")]
        if not parts:
            continue
        kind = parts[0].upper()
        if kind == "FINAL" and len(parts) >= 2:
            rules.append(f"MATCH,{parts[1]}")
        elif kind == "RULE-SET" and len(parts) >= 3 and parts[1].startswith(("http://", "https://")):
            provider_idx += 1
            tag = f"surge-ruleset-{provider_idx}"
            rule_providers[tag] = {"type": "http", "url": parts[1], "behavior": "classical"}
            rules.append(f"RULE-SET,{tag},{parts[2]}")
        elif kind == "DEST-PORT" and len(parts) >= 3:
            rules.append(f"DST-PORT,{parts[1]},{parts[2]}")
        elif kind == "SRC-IP" and len(parts) >= 3:
            rules.append(f"SRC-IP-CIDR,{parts[1]},{parts[2]}")
        elif len(parts) >= 2:
            rules.append(",".join(parts))

    if not groups and not rules:
        return None
    return {"proxies": nodes, "proxy-groups": groups, "rules": rules, "rule-providers": rule_providers}


def _decode_base64_text(content: str) -> str | None:
    current = content.strip()
    decoded_once: str | None = None
    for _ in range(2):
        candidate = _try_decode_base64(current)
        if not candidate or candidate.strip() == current:
            break
        current = candidate.strip()
        decoded_once = current
    return decoded_once


def parse_source_text(content: str) -> tuple[list[Json], list[str], Json | None, int, Json]:
    """Parse one subscription source; returns (nodes, warnings, full_config_or_None, failed_count, extra_userinfo)."""
    ssd_info = extract_ssd_userinfo(content)

    # First check direct JSON formats (sing-box / SIP008 / gui-config / V2Ray JSON).
    if json_result := _parse_client_json(content):
        nodes, warnings, config, failed = json_result
        return nodes, warnings, config, failed, ssd_info

    # Unwrap Base64 once (without stripping Surge [Proxy Group]/[Rule] sections).
    decoded = _decode_base64_text(content)
    if decoded:
        if json_result := _parse_client_json(decoded):
            nodes, warnings, config, failed = json_result
            return nodes, warnings, config, failed, ssd_info

    text, errors = preprocess(content)
    if isinstance(text, list):
        return text, errors, None, len(errors), ssd_info
    nodes, parse_errors = parse_content(text.strip()) if text.strip() else ([], [])
    parsed = normalize_parse_result(nodes, parse_errors, errors, deduplicate=False)
    nodes, failed = parsed["nodes"], parsed["totalFailed"]
    warnings = [f"{failed} 条输入无法解析，已跳过（原始内容未回显）"] if failed else []

    config: Json | None = _load_repaired_clash_yaml(content) or (
        _load_repaired_clash_yaml(decoded) if decoded else None
    )
    if config is None:
        config = _parse_surge_policies(content, nodes) or (_parse_surge_policies(decoded, nodes) if decoded else None)
    return nodes, warnings, config, failed, ssd_info


def parse_ss_plugin_opts(plugin: str, raw: Any) -> Json:
    if not isinstance(raw, str) or not raw:
        return {}
    opts: Json = {}
    for seg in raw.split(";"):
        if "=" in seg:
            key, value = seg.split("=", 1)
            mapped = {"obfs": "mode", "obfs-host": "host"}.get(key, key) if plugin == "obfs" else key
            opts[mapped] = value
        elif seg:
            opts[seg] = True
    return opts
