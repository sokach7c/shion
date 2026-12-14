"""从编辑模型生成发布快照；前端 JSON 只用于预览，不作为发布输入。"""

import base64
import hashlib
import ipaddress
import json
import re
import uuid

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

from app.common.errors import Conflict, Invalid
from app.services.xray.addresses import is_cloudflare, validate_vless_security

USER_PROTOCOLS = frozenset({"vless", "vmess", "trojan", "hysteria", "shadowsocks", "mixed", "http"})
CONFIG_LIMIT = 2 * 1024**2


def config_size(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode())


def target_key(ref):
    return json.dumps([ref["kind"], ref.get("clientId"), ref["resourceId"]], separators=(",", ":"))


def validate_user_inbound(item):
    if item["protocol"] in {"http", "mixed", "shadowsocks"} and item.get("security", "none") != "none":
        raise Invalid("此入站协议不支持 TLS/REALITY")
    if item["protocol"] in USER_PROTOCOLS and (item.get("clients") or item.get("accounts")):
        raise Invalid("入站仅接受套餐用户授权，不允许手工客户端或账号")
    if item["protocol"] == "shadowsocks" and not item["ss"]["method"].startswith("2022-") and item["ss"]["password"]:
        raise Invalid("Shadowsocks 用户密码由套餐授权生成，不允许配置共享密码")
    if item.get("flow") and not (
        item["protocol"] == "vless" and item["transport"]["network"] == "tcp" and item["security"] in {"tls", "reality"}
    ):
        raise Invalid("Vision 仅支持 VLESS TCP TLS/REALITY")


def compact(value):
    return {k: v for k, v in value.items() if v is not None and v != "" and v != []}


def parse(value, kind, label):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError()
        return result

    try:
        result = json.loads(value or ("[]" if kind is list else "{}"), object_pairs_hook=unique)
        if not isinstance(result, kind):
            raise ValueError()
        json.dumps(result, allow_nan=False)
        return result
    except (ValueError, TypeError, RecursionError):
        raise Invalid(f"{label} 格式无效") from None


def validate_item(item, inbound):
    protocol, security = item["protocol"], item["security"]
    if item["tls"]["allowInsecure"]:
        raise Invalid("当前内核不支持 allowInsecure")
    if inbound:
        validate_user_inbound(item)
    else:
        if protocol not in {"freedom", "blackhole", "wireguard"} and not item["address"].strip():
            raise Invalid("出站地址不能为空")
        if protocol == "vless":
            validate_vless_security(item["address"], security)
    if protocol in {"vless", "vmess", "trojan"}:
        transport = item["transport"]
        if transport["network"] == "grpc" and not transport["serviceName"].strip():
            raise Invalid("gRPC 需要 serviceName")
        if (
            transport["network"] in {"ws", "httpupgrade", "xhttp"}
            and transport["path"]
            and not transport["path"].startswith("/")
        ):
            raise Invalid("传输路径必须以 / 开头")
    if protocol in {"vless", "vmess", "trojan", "hysteria"}:
        if protocol in {"trojan", "hysteria"} and security != "tls":
            raise Invalid(f"{item['tag']} 需要 TLS")
        if security == "reality" and (
            protocol != "vless" or item["transport"]["network"] not in {"tcp", "grpc", "xhttp"}
        ):
            raise Invalid("REALITY 仅支持 VLESS TCP/gRPC/XHTTP")
        # Inbound credentials come only from plan grants; validate_user_inbound rejects manual clients.
        if not inbound:
            if not item["secret"].strip():
                raise Invalid("客户端凭据不能为空")
            if protocol in {"vless", "vmess"}:
                try:
                    uuid.UUID(item["secret"])
                except ValueError:
                    raise Invalid("客户端 UUID 无效") from None
            if item["flow"] and not (
                protocol == "vless" and item["transport"]["network"] == "tcp" and security != "none"
            ):
                raise Invalid("Vision 仅支持 VLESS TCP TLS/REALITY")
    if security == "tls" and inbound and (not item["tls"]["certFile"] or not item["tls"]["keyFile"]):
        raise Invalid("TLS 需要证书和私钥文件路径")
    if security == "reality":
        reality = item["reality"]
        if inbound:
            if not reality["target"] or not reality["serverNames"]:
                raise Invalid("REALITY 需要目标地址和 serverNames")
            target = re.fullmatch(r"(\[[0-9a-fA-F:.]+\]|[^\s:\[\]/?#@]+):([0-9]{1,5})", reality["target"])
            if not target or not 1 <= int(target[2]) <= 65535:
                raise Invalid("REALITY 目标需为 host:port 或 [IPv6]:port")
            if target[1].startswith("["):
                try:
                    ipaddress.IPv6Address(target[1][1:-1])
                except ValueError:
                    raise Invalid("REALITY 目标 IPv6 地址无效") from None
            if is_cloudflare(target[1]) or any(map(is_cloudflare, reality["serverNames"])):
                raise Invalid("REALITY 目标禁止使用 Cloudflare 地址")
        try:
            key = reality["privateKey"] if inbound else reality["publicKey"]
            if not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
                raise ValueError()
            decoded = base64.urlsafe_b64decode(key + "=")
            if inbound:
                public = (
                    X25519PrivateKey.from_private_bytes(decoded)
                    .public_key()
                    .public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
                )
                derived = base64.urlsafe_b64encode(public).decode().rstrip("=")
                if reality["publicKey"] and derived != reality["publicKey"]:
                    raise ValueError()
                reality["publicKey"] = derived
        except (ValueError, TypeError):
            raise Invalid("REALITY 密钥格式无效") from None
        ids = reality["shortIds"] if inbound else [reality["shortId"]]
        if inbound and not ids:
            raise Invalid("REALITY 入站需填写 short ID 或启用允许空 short ID")
        if any(not re.fullmatch(r"(?:[0-9a-fA-F]{2}){0,8}", value) for value in ids):
            raise Invalid("REALITY shortId 格式无效")
    if protocol == "shadowsocks":
        method = item["ss"]["method"] if inbound else item["method"]
        password = item["ss"]["password"] if inbound else item["secret"]
        if not password and (not inbound or method.startswith("2022-")):
            raise Invalid("Shadowsocks 密钥不能为空")
        if method.startswith("2022-"):
            if inbound and ":" in password:
                raise Invalid("SS 2022 入站只填写一个服务端主密钥")
            try:
                if any(
                    len(base64.b64decode(part, validate=True)) != (16 if "128" in method else 32)
                    for part in password.split(":")
                ):
                    raise ValueError()
            except ValueError:
                raise Invalid("Shadowsocks 2022 密钥长度无效") from None


def stream(item, inbound):
    protocol = item["protocol"]
    if protocol not in {"vless", "vmess", "trojan", "hysteria"}:
        return None
    transport, tls = item["transport"], item["tls"]
    result = {"network": "hysteria" if protocol == "hysteria" else transport["network"], "security": item["security"]}
    if protocol == "hysteria":
        result["hysteriaSettings"] = {"version": 2, **({} if inbound else {"auth": item["secret"]})}
    else:
        network = transport["network"]
        if network in {"ws", "httpupgrade", "xhttp"}:
            result[network + "Settings"] = compact(
                {
                    "path": transport["path"] or "/",
                    "host": transport["host"],
                    **({"mode": transport["mode"]} if network == "xhttp" else {}),
                }
            )
        elif network == "grpc":
            result["grpcSettings"] = {"serviceName": transport["serviceName"]}
        elif network == "kcp":
            result["kcpSettings"] = {}
    if item["security"] == "tls":
        result["tlsSettings"] = compact(
            {
                "serverName": tls["serverName"],
                "alpn": ["h3"] if protocol == "hysteria" else tls["alpn"],
                **(
                    {"certificates": [{"certificateFile": tls["certFile"], "keyFile": tls["keyFile"]}]}
                    if inbound
                    else {
                        "fingerprint": tls["fingerprint"] if protocol != "hysteria" else "",
                    }
                ),
            }
        )
    elif item["security"] == "reality":
        reality = item["reality"]
        result["realitySettings"] = (
            {
                "show": False,
                "xver": 0,
                "requireMlkem": reality.get("requireMlkem", False),
                **{k: reality[k] for k in ("target", "serverNames", "privateKey", "shortIds")},
            }
            if inbound
            else compact(reality)
        )
    return result


def inbound(item):
    p = item["protocol"]
    if p in {"vless", "vmess", "trojan"}:
        settings: dict = {"clients": []}
        if p == "vless":
            settings["decryption"] = "none"
    elif p == "hysteria":
        settings = {"version": 2, "clients": []}
    elif p == "shadowsocks":
        settings = {"method": item["ss"]["method"], "network": item["ss"]["network"], "clients": []}
        if item["ss"]["method"].startswith("2022-"):
            settings["password"] = item["ss"]["password"]
    else:
        settings = (
            {"auth": "password", "accounts": [], "udp": item["udp"]}
            if p == "mixed"
            else {"accounts": [], "allowTransparent": False}
        )
    return compact(
        {
            "tag": item["tag"],
            "listen": item["listen"],
            "port": item["port"],
            "protocol": p,
            "settings": settings,
            "streamSettings": stream(item, True),
            "sniffing": item["sniffing"] if item["sniffing"]["enabled"] else None,
        }
    )


def outbound(item, strategy):
    p = item["protocol"]
    server = {"address": item["address"], "port": item["port"]}
    if p == "wireguard":
        return {"tag": item["tag"], "protocol": "wireguard", "settings": {}, "_warp_profile": item.get("warp")}
    if p in {"freedom", "blackhole"}:
        settings = {}
    elif p in {"vless", "vmess"}:
        settings = {**server, "id": item["secret"]}
        settings.update(compact({"encryption": "none", "flow": item["flow"]}) if p == "vless" else {"security": "auto"})
    elif p in {"trojan", "shadowsocks"}:
        settings = {**server, "password": item["secret"]}
        if p == "shadowsocks":
            settings["method"] = item["method"]
    elif p == "hysteria":
        settings = {"version": 2, **server}
    else:
        settings = server
        if item["username"]:
            settings.update({"user": item["username"], "pass": item["secret"]})
    return compact(
        {
            "tag": item["tag"],
            "protocol": p,
            "settings": settings,
            "sendThrough": item["sendThrough"],
            "streamSettings": (
                {"sockopt": {"domainStrategy": strategy or item["domainStrategy"]}}
                if p == "freedom"
                else stream(item, False)
            ),
        }
    )


RESERVED_PREFIXES = ("shion-auto-", "shion-fwd-")


def listening_networks(item):
    if item["protocol"] == "hysteria" or (
        item["protocol"] in {"vless", "vmess", "trojan"}
        and (
            item["transport"]["network"] == "kcp"
            or item["transport"]["network"] == "xhttp"
            and item["security"] == "tls"
            and item["tls"]["alpn"] == ["h3"]
        )
    ):
        return {"udp"}
    if item["protocol"] == "shadowsocks":
        return set(item["ss"]["network"].split(","))
    # Mixed negotiates an ephemeral UDP associate port; its configured port is TCP.
    return {"tcp"}


def listen_addresses(value):
    if value.lower() == "localhost":
        return ("127.0.0.1", "::1")
    try:
        ip = ipaddress.ip_address(value or "::")
    except ValueError:
        return (value,)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (str(ip),)


def register_listener(listeners, label, listen, port, networks):
    addresses = listen_addresses(listen)
    for old_label, old_addresses, old_networks in listeners.get(port, ()):
        shared = networks & old_networks
        if shared and any(
            a == b or "::" in (a, b) or ("0.0.0.0" in (a, b) and ":" not in a + b)
            for a in addresses
            for b in old_addresses
        ):
            raise Invalid(f"{label} 与 {old_label} 的 {'/'.join(sorted(shared)).upper()} 端口 {port} 冲突")
    listeners.setdefault(port, []).append((label, addresses, networks))


def register_forward(listeners, item):
    register_listener(
        listeners,
        f"端口转发 {item.get('remark') or item['id']}",
        item.get("listen", ""),
        item["port"],
        set(item["network"].split(",")),
    )


def check_site_forwards(editor, address, port):
    listeners = {}
    register_listener(listeners, "伪装站", address, port, {"tcp"})
    for item in editor.get("forwards", []):
        if item.get("enable") and item["port"] == port:
            try:
                register_forward(listeners, item)
            except Invalid as exc:
                raise Conflict(exc.detail) from None


def forward_inbound(item, targets):
    if item["targetType"] == "inbound":
        target = targets.get("forward:" + target_key(item["targetInbound"]))
        if not target:
            raise Invalid("端口转发的目标入站尚未解析")
        address, port = target["address"], target["port"]
    else:
        address, port = item["targetAddress"], item["targetPort"]
    return compact(
        {
            "tag": f"shion-fwd-{item['id']}",
            "listen": item["listen"],
            "port": item["port"],
            "protocol": "dokodemo-door",
            "settings": {"address": address, "port": port, "network": item["network"]},
        }
    )


def generate(data: dict, resolved=None):
    """Compile the editor already validated/serialized by save_in_session."""
    if len(json.dumps(data, ensure_ascii=False).encode()) > 3 * 1024**2:
        raise Invalid("编辑配置超过大小限制")
    s = data["settings"]
    s["statsOutbound"] = False
    s["statsInbound"] = True
    s["statsUser"] = False
    for item in data["inbounds"]:
        validate_user_inbound(item)
    ins = [i for i in data["inbounds"] if i["enable"]]
    outs = [i for i in data["outbounds"] if i["enabled"]]
    for i in ins:
        validate_item(i, True)
    for i in outs:
        if not i.get("target"):
            validate_item(i, False)
    tags = {i["tag"] for i in outs}
    inbound_tags = {i["tag"] for i in ins}
    listeners = {}
    for item in ins:
        register_listener(listeners, f"入站 {item['tag']}", item["listen"], item["port"], listening_networks(item))
    forwards = [item for item in data.get("forwards", []) if item["enable"]]
    for item in forwards:
        register_forward(listeners, item)
    if forwards and not any(item["protocol"] == "freedom" and not item.get("target") for item in outs):
        raise Invalid("启用端口转发需要至少一个启用的 Freedom 出站")
    if not outs:
        raise Invalid("至少需要一个启用的出站")
    if s["defaultOutbound"]:
        if s["defaultOutbound"] not in tags:
            raise Invalid("默认出站不存在或已停用")
        outs.sort(key=lambda i: i["tag"] != s["defaultOutbound"])
    resolved = resolved or {"targets": {}, "users": {}, "hashes": {}}
    out_configs = []
    remaining = CONFIG_LIMIT

    def append_out(value):
        nonlocal remaining
        remaining -= config_size(value)
        if remaining < 0:
            raise Invalid("配置超过 2 MiB")
        out_configs.append(value)

    route_outbounds = set()
    for item in outs:
        if item.get("target"):
            value = resolved["targets"].get("proxy:" + target_key(item["target"]))
            if not value or not value.get("proxy"):
                raise Invalid("出站资源引用尚未解析")
            if item.get("warp"):
                raise Invalid("WARP 出站不能同时引用代理资源")
            if item["target"]["kind"] == "inbound":
                route_outbounds.add(item["tag"])
            compiled = {**value["proxy"], "tag": item["tag"]}
            if item["sendThrough"]:
                compiled["sendThrough"] = item["sendThrough"]
        else:
            compiled = outbound(item, s["freedomStrategy"])
        if item["mux"]["enabled"]:
            if compiled["protocol"] not in {"vless", "vmess"}:
                raise Invalid("仅 VLESS/VMess 出站支持 Mux")
            if compiled["protocol"] == "vless" and compiled["settings"].get("flow"):
                raise Invalid("VLESS Vision 与 Mux 不能同时启用")
            compiled["mux"] = {"enabled": True, "concurrency": item["mux"]["concurrency"]}
        append_out(compiled)
    managed = {}

    def auto_out(ref, owner):
        key = "proxy:" + target_key(ref)
        value = resolved["targets"].get(key)
        if not value or not value.get("proxy"):
            raise Invalid("代理出口引用尚未解析")
        config = value["proxy"]
        existing = next((o for o in out_configs if {k: v for k, v in o.items() if k != "tag"} == config), None)
        tag = existing["tag"] if existing else "shion-auto-" + hashlib.sha256(key.encode()).hexdigest()[:24]
        if ref["kind"] == "inbound":
            route_outbounds.add(tag)
        if existing is None:
            append_out({**config, "tag": tag})
        entry = managed.setdefault(
            tag, {"tag": tag, "label": value["label"], "references": [], "resourceKeys": [], "reused": tag in tags}
        )
        if owner not in entry["references"]:
            entry["references"].append(owner)
        if key not in entry["resourceKeys"]:
            entry["resourceKeys"].append(key)
        return tag

    rules = []
    for kind, protocol in [("block", "blackhole"), ("direct", "freedom")]:
        target = next((i["tag"] for i in out_configs if i["protocol"] == protocol), None)
        conditions = [
            ("ip", s["blockedIps"] if kind == "block" else s["directIps"]),
            ("domain", s["blockedDomains"] if kind == "block" else s["directDomains"]),
        ]
        if kind == "block" and s["blockTorrent"]:
            conditions.insert(0, ("protocol", ["bittorrent"]))
        for key, values in conditions:
            if values:
                if not target:
                    raise Invalid(f"内置 {kind} 规则缺少启用的 {protocol} 出站")
                rules.append(
                    {
                        "ruleTag": f"builtin-{kind}-" + ("bittorrent" if key == "protocol" else key),
                        key: values,
                        "outboundTag": target,
                    }
                )
    block_count = sum(1 for r in rules if r.get("ruleTag", "").startswith("builtin-block-"))
    for rule in data["rules"]:
        if not rule["enabled"]:
            continue
        if rule["outboundTarget"] and rule["outboundTag"]:
            raise Invalid("路由出口不能同时选择普通出站和资源目标")
        exit_tag = (
            auto_out(rule["outboundTarget"], "route:" + rule["id"]) if rule["outboundTarget"] else rule["outboundTag"]
        )
        if (not rule["outboundTarget"] and exit_tag not in tags) or not set(rule["inboundTags"]) <= inbound_tags:
            raise Invalid("路由引用了不存在或停用的入站/出站")
        for token in filter(None, (v.strip() for v in rule["ports"].split(","))):
            if not re.fullmatch(r"\d+(?:-\d+)?", token):
                raise Invalid("路由端口格式无效")
            bounds = list(map(int, token.split("-")))
            if not 1 <= bounds[0] <= bounds[-1] <= 65535:
                raise Invalid("路由端口范围无效")
        users = []
        for uid in rule["userIds"]:
            if uid not in resolved["users"]:
                raise Invalid("用户路由条件无法解析，不能忽略此条件")
            users.extend(resolved["users"][uid])
        conditions = compact(
            {
                "user": users,
                "domain": [v.strip() for v in rule["domains"] if v.strip()],
                "ip": [v.strip() for v in rule["ips"] if v.strip()],
                "port": ",".join(v.strip() for v in rule["ports"].split(",") if v.strip()),
                "sourceIP": [v.strip() for v in rule["sourceIps"] if v.strip()],
                "network": ",".join(rule["networks"]),
                "protocol": rule["protocols"],
                "inboundTag": rule["inboundTags"],
            }
        )
        if not conditions:
            raise Invalid(f"路由规则「{rule['name'] or rule['id']}」需添加匹配条件，未匹配流量请设置默认出站")
        rules.append(compact({"ruleTag": rule["name"], **conditions, "outboundTag": exit_tag}))
    # User subscription exits are catch-all rules for one authenticated user/inbound.
    # Safety blocks retain precedence over these routes.
    user_routes = {
        r["name"]
        for r in data["rules"]
        if r["enabled"] and r["name"].startswith("user-route-") and r["userIds"] and r["inboundTags"]
    }
    pinned = [r for r in rules if r.get("ruleTag") in user_routes]
    rules = [r for r in rules if r.get("ruleTag") not in user_routes]
    rules[block_count:block_count] = pinned
    forward_configs = [forward_inbound(item, resolved["targets"]) for item in forwards]
    if forward_configs:
        direct_tag = next(item["tag"] for item in out_configs if item["protocol"] == "freedom")
        rules.insert(
            0,
            {
                "ruleTag": "shion-fwd-direct",
                "inboundTag": [item["tag"] for item in forward_configs],
                "outboundTag": direct_tag,
            },
        )
    rule_tags = [rule["ruleTag"] for rule in rules if rule.get("ruleTag")]
    if len(set(rule_tags)) != len(rule_tags):
        raise Invalid("路由 ruleTag 重复")
    dns_hosts = parse(s["dnsHosts"], dict, "DNS Hosts")
    config = {
        "log": compact(
            {
                "logLevel": s["logLevel"],
                "access": "./xray-access.log" if s["accessLog"] and s["logLevel"] != "none" else "none",
                "maskAddress": s["maskAddress"],
                "dnsLog": s["dnsLog"] or None,
            }
        ),
        "dns": compact(
            {
                "servers": parse(s["dnsServers"], list, "DNS 服务器"),
                "hosts": dns_hosts or None,
                "queryStrategy": s["dnsStrategy"],
                "disableCache": s["dnsDisableCache"] or None,
                "disableFallback": s["dnsDisableFallback"] or None,
            }
        ),
        "inbounds": [*map(inbound, ins), *forward_configs],
        "outbounds": out_configs,
        "routing": {"domainStrategy": s["routingStrategy"], "rules": rules},
        "policy": {
            "levels": {
                "0": {
                    "handshake": 8,
                    "connIdle": s["connIdle"],
                    **({"bufferSize": s["bufferSize"]} if s["bufferSize"] else {}),
                    "statsUserUplink": s["statsUser"],
                    "statsUserDownlink": s["statsUser"],
                }
            },
            "system": {
                "statsInboundUplink": s["statsInbound"],
                "statsInboundDownlink": s["statsInbound"],
            },
        },
    }
    if s["statsInbound"] or s["statsUser"]:
        config["stats"] = {}
    ob = s["observatory"]
    if ob["enabled"]:
        if (
            not ob["probeUrl"].startswith(("http://", "https://"))
            or not re.fullmatch(r"\d+(?:\.\d+)?(?:ms|s|m|h)", ob["probeInterval"])
            or not ob["selector"]
        ):
            raise Invalid("观测器需要选择出站、HTTP(S) URL 和有效间隔")
        if any(not any(tag.startswith(prefix) for tag in tags) for prefix in ob["selector"]):
            raise Invalid("观测器选择器未匹配启用的出站")
        config["observatory"] = {
            "subjectSelector": ob["selector"],
            "probeURL": ob["probeUrl"],
            "probeInterval": ob["probeInterval"],
            "enableConcurrency": ob["concurrency"],
        }
    extra = parse(s["advancedJson"], dict, "高级 JSON")
    if set(extra) - {"log", "dns", "policy", "stats", "fakeDns", "observatory", "burstObservatory", "version"}:
        raise Invalid("高级 JSON 包含未知或受管字段")
    for key, value in extra.items():
        config[key] = (
            {**config[key], **value} if isinstance(config.get(key), dict) and isinstance(value, dict) else value
        )
    if not isinstance(config["dns"], dict) or not isinstance(config["dns"].get("servers", []), list):
        raise Invalid("DNS 服务器必须是数组")
    if not isinstance(config["dns"].get("hosts", {}), dict):
        raise Invalid("DNS Hosts 必须是对象")
    for server in config["dns"].get("servers", []):
        address = server.get("address") if isinstance(server, dict) else server
        if not isinstance(address, str) or not address.strip():
            raise Invalid("DNS 服务器地址无效")
    policy = config.setdefault("policy", {})
    if not isinstance(policy, dict):
        raise Invalid("policy 必须为对象")
    system = policy.setdefault("system", {})
    levels = policy.get("levels", {})
    if not isinstance(system, dict) or not isinstance(levels, dict):
        raise Invalid("policy.system 和 policy.levels 必须为对象")
    system.update(statsInboundUplink=True, statsInboundDownlink=True)
    system.pop("statsOutboundUplink", None)
    system.pop("statsOutboundDownlink", None)
    for level in levels.values():
        if isinstance(level, dict):
            for key in ("statsUserUplink", "statsUserDownlink", "statsUserOnline"):
                level.pop(key, None)
    for values in [system, *levels.values()]:
        if not isinstance(values, dict) or any(
            key.startswith("stats") and not isinstance(value, bool) for key, value in values.items()
        ):
            raise Invalid("连接策略或统计开关格式无效")
    config["stats"] = {}
    config["_shion"] = {
        "resource_hashes": resolved["hashes"],
        "managed_outbounds": list(managed.values()),
        "route_outbounds": sorted(route_outbounds),
    }
    return data, config
