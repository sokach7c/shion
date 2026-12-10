"""sing-box 导出：Mihomo 代理 → 出站映射与整份配置翻译。"""

import json

import pytest

from app.parsers.links import parse_node_link
from app.parsers.singbox import UnsupportedProxy, to_outbound
from app.services.clash.builder.defaults import default_user_config
from app.services.clash.builder.generator import generate_clash_config
from app.services.clash.builder.singbox import to_singbox
from app.services.clash.builder.subscription_config import build_generate_options
from app.services.clash.publishing import render_singbox
from app.services.subscription.links import share_links

CREDENTIAL = {
    "id": "11111111-2222-3333-4444-555555555555",
    "flow": "xtls-rprx-vision",
    "password": "AAAAAAAAAAAAAAAAAAAAAA==",
    "auth": "hy-auth",
    "user": "u",
    "pass": "p",
}
PUBLIC_KEY = "jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0"
INBOUNDS = {
    "reality": {
        "protocol": "vless",
        "port": 443,
        "security": "reality",
        "transport": {"network": "tcp"},
        "reality": {
            "serverNames": ["www.apple.com"],
            "fingerprint": "chrome",
            "publicKey": PUBLIC_KEY,
            "shortIds": ["ab12"],
        },
    },
    "ws": {
        "protocol": "vless",
        "port": 443,
        "security": "tls",
        "transport": {"network": "ws", "path": "/ws?ed=2048", "host": "h.example"},
        "tls": {"serverName": "h.example", "alpn": ["h2", "http/1.1"]},
    },
    "httpupgrade": {
        "protocol": "vless",
        "port": 443,
        "security": "tls",
        "transport": {"network": "httpupgrade", "path": "/up", "host": "h.example"},
        "tls": {"serverName": "h.example"},
    },
    "grpc": {
        "protocol": "vless",
        "port": 443,
        "security": "tls",
        "transport": {"network": "grpc", "serviceName": "svc"},
        "tls": {"serverName": "h.example"},
    },
    "xhttp": {
        "protocol": "vless",
        "port": 443,
        "security": "tls",
        "transport": {"network": "xhttp", "path": "/x", "mode": "auto"},
        "tls": {"serverName": "h.example"},
    },
    "vmess": {"protocol": "vmess", "port": 80, "security": "none", "transport": {"network": "ws", "path": "/v"}},
    "trojan": {
        "protocol": "trojan",
        "port": 443,
        "security": "tls",
        "transport": {"network": "tcp"},
        "tls": {"serverName": "t.example"},
    },
    "hysteria": {"protocol": "hysteria", "port": 443, "transport": {}, "tls": {"serverName": "hy.example"}},
    "ss2022": {
        "protocol": "shadowsocks",
        "port": 8388,
        "ss": {"method": "2022-blake3-aes-128-gcm", "password": "AAAAAAAAAAAAAAAAAAAAAA=="},
    },
    "mixed": {"protocol": "mixed", "port": 1080, "udp": False},
}


def proxies_for(*keys: str) -> list[dict]:
    result = []
    for key in keys:
        names = {k: f"{key}-{k}" for k in ("vless", "vmess", "trojan", "hysteria2", "shadowsocks", "socks5", "http")}
        for _, _, link in share_links(INBOUNDS[key], CREDENTIAL, "1.2.3.4", names):
            proxy = parse_node_link(link)
            assert proxy is not None
            result.append(proxy)
    return result


def outbound(key: str) -> dict:
    return to_outbound(proxies_for(key)[0])


def singbox_for(template: str, proxies: list[dict]) -> tuple[dict, list[str]]:
    clash = generate_clash_config(
        build_generate_options({"template": template, **default_user_config(template)}, proxies)
    )
    return to_singbox(clash)


ALL = tuple(INBOUNDS)


def test_vless_reality_and_transports():
    reality = outbound("reality")
    assert reality["type"] == "vless" and reality["flow"] == "xtls-rprx-vision"
    assert reality["tls"]["reality"] == {"enabled": True, "public_key": PUBLIC_KEY, "short_id": "ab12"}
    assert reality["tls"]["utls"] == {"enabled": True, "fingerprint": "chrome"}
    assert reality["packet_encoding"] == "xudp" and "transport" not in reality

    ws = outbound("ws")
    # Vision 只能用于裸 TCP，WebSocket 上不输出。
    assert "flow" not in ws
    assert ws["transport"] == {
        "type": "ws",
        "path": "/ws",
        "headers": {"Host": "h.example"},
        "max_early_data": 2048,
        "early_data_header_name": "Sec-WebSocket-Protocol",
    }
    assert ws["tls"]["alpn"] == ["h2", "http/1.1"]
    assert outbound("httpupgrade")["transport"] == {"type": "httpupgrade", "path": "/up", "host": "h.example"}
    assert outbound("grpc")["transport"] == {"type": "grpc", "service_name": "svc"}


def test_other_protocols():
    vmess = outbound("vmess")
    assert (vmess["type"], vmess["security"], vmess["alter_id"]) == ("vmess", "auto", 0)
    assert "tls" not in vmess and vmess["transport"]["type"] == "ws"
    trojan = outbound("trojan")
    assert trojan["tls"] == {"enabled": True, "server_name": "t.example"}
    hy2 = outbound("hysteria")
    assert (hy2["type"], hy2["password"], hy2["tls"]["server_name"]) == ("hysteria2", "hy-auth", "hy.example")
    ss = outbound("ss2022")
    assert ss["method"] == "2022-blake3-aes-128-gcm"
    assert ss["password"] == "AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAA=="
    socks, http = (to_outbound(proxy) for proxy in proxies_for("mixed"))
    assert socks == {
        "tag": "mixed-socks5",
        "server": "1.2.3.4",
        "server_port": 1080,
        "type": "socks",
        "version": "5",
        "username": "u",
        "password": "p",
        "network": "tcp",
    }
    assert (http["type"], http["username"]) == ("http", "u")


def test_hysteria2_port_hopping_bandwidth_and_obfs():
    result = to_outbound(
        {
            "name": "hy",
            "type": "hysteria2",
            "server": "h.example",
            "port": 443,
            "password": "pw",
            "ports": "20000-30000,40000",
            "hop-interval": 30,
            "up": "50 Mbps",
            "down": 200,
            "obfs": "salamander",
            "obfs-password": "ob",
            "skip-cert-verify": True,
        }
    )
    assert result["server_ports"] == ["20000:30000", "40000:40000"]
    assert (result["hop_interval"], result["up_mbps"], result["down_mbps"]) == ("30s", 50, 200)
    assert result["obfs"] == {"type": "salamander", "password": "ob"}
    assert result["tls"] == {"enabled": True, "insecure": True}


@pytest.mark.parametrize(
    "proxy",
    [
        {"name": "x", "type": "vless", "server": "a", "port": 1, "uuid": "u", "network": "xhttp"},
        {"name": "k", "type": "vmess", "server": "a", "port": 1, "uuid": "u", "network": "kcp"},
        {"name": "h", "type": "vmess", "server": "a", "port": 1, "uuid": "u", "network": "http"},
        {"name": "e", "type": "vless", "server": "a", "port": 1, "uuid": "u", "encryption": "mlkem768x25519plus"},
        {"name": "r", "type": "ssr", "server": "a", "port": 1},
        {"name": "w", "type": "wireguard", "server": "a", "port": 1},
        {"name": "c", "type": "trojan", "server": "a", "port": 1, "password": "p", "ech-opts": {"enable": True}},
        {"name": "p", "type": "ss", "server": "a", "port": 0, "cipher": "aes-128-gcm", "password": "p"},
    ],
)
def test_unsupported_proxies_are_rejected(proxy):
    with pytest.raises(UnsupportedProxy):
        to_outbound(proxy)


def test_template_translation_groups_rules_and_rule_sets():
    config, warnings = singbox_for("standard", proxies_for(*ALL))
    assert warnings == ["节点「xhttp-vless」未导出：sing-box 不支持 xhttp 传输"]
    tags = {item["tag"]: item for item in config["outbounds"]}
    assert "xhttp-vless" not in tags and tags["DIRECT"] == {"type": "direct", "tag": "DIRECT"}
    groups = [item for item in config["outbounds"] if item["type"] in ("selector", "urltest")]
    # REJECT 不是 sing-box 出站；默认拒绝的广告拦截分组改为 reject 规则动作。
    assert all("REJECT" not in group["outbounds"] for group in groups)
    assert "🛑 广告拦截" not in tags
    assert all(member in tags for group in groups for member in group["outbounds"])
    assert {"rule_set": ["category-ads-all"], "action": "reject"} in config["route"]["rules"]
    assert config["route"]["final"] == "🐟 漏网之鱼"
    urls = [item["url"] for item in config["route"]["rule_set"]]
    assert urls and all(
        url.startswith("https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/sing/geo/") for url in urls
    )
    assert all(url.endswith(".srs") for url in urls)
    referenced = {tag for rule in config["route"]["rules"] for tag in rule.get("rule_set", [])}
    referenced |= {tag for rule in config["dns"]["rules"] for tag in rule.get("rule_set", [])}
    assert referenced <= {item["tag"] for item in config["route"]["rule_set"]}
    # 主代理组同时负责远程 DNS 与规则集下载。
    primary = groups[0]["tag"]
    assert config["http_clients"] == [{"tag": "rule-set", "detour": primary}]
    assert config["dns"]["servers"][0]["detour"] == primary
    assert config["inbounds"][1]["listen_port"] == 7897
    json.dumps(config, ensure_ascii=False)


def test_custom_rules_resolve_and_unsupported_items():
    clash = {
        "proxies": proxies_for("trojan"),
        "proxy-groups": [
            {"name": "Proxy", "type": "select", "proxies": ["trojan-trojan", "DIRECT", "REJECT", "missing"]},
            {"name": "Auto", "type": "fallback", "proxies": ["trojan-trojan"], "url": "https://cp.example/204"},
        ],
        "rule-providers": {
            "custom": {"type": "http", "behavior": "domain", "url": "https://rules.example/list.yaml"},
        },
        "rules": [
            "DOMAIN-SUFFIX,example.com,Proxy",
            "DOMAIN-WILDCARD,*.cdn.example,DIRECT",
            "DST-PORT,443/8000-9000,Auto",
            "IP-ASN,13335,Proxy",
            "RULE-SET,custom,Proxy",
            "GEOIP,CN,DIRECT",
            "IP-CIDR,10.0.0.0/8,REJECT,no-resolve",
            "MATCH,Proxy",
        ],
    }
    config, warnings = to_singbox(clash, mixed_port=7890, allow_lan=False)
    rules = config["route"]["rules"][4:]
    assert rules[0] == {"domain_suffix": ["example.com"], "action": "route", "outbound": "Proxy"}
    assert rules[1] == {"domain_regex": [r"^[^.]+\.cdn\.example$"], "action": "route", "outbound": "DIRECT"}
    assert rules[2] == {"port": [443], "port_range": ["8000:9000"], "action": "route", "outbound": "Auto"}
    # GEOIP 未带 no-resolve：先解析域名再匹配 IP。
    assert rules[3] == {"action": "resolve", "server": "dns-local"}
    assert rules[4] == {"rule_set": ["geoip-cn"], "action": "route", "outbound": "DIRECT"}
    assert rules[5] == {"ip_cidr": ["10.0.0.0/8"], "action": "reject"}
    assert config["route"]["final"] == "Proxy"
    assert {"type": "urltest", "url": "https://cp.example/204"}.items() <= config["outbounds"][1].items()
    assert config["outbounds"][0]["outbounds"] == ["trojan-trojan", "DIRECT"]
    assert config["inbounds"][1] == {"type": "mixed", "tag": "mixed-in", "listen": "127.0.0.1", "listen_port": 7890}
    assert any("IP-ASN" in warning for warning in warnings)
    assert any("custom" in warning for warning in warnings)


def test_no_exportable_nodes_fails_clearly():
    with pytest.raises(ValueError):
        singbox_for("minimal", proxies_for("xhttp"))
    with pytest.raises(ValueError):
        render_singbox({"template": "minimal", **default_user_config("minimal")}, proxies_for("xhttp"))
