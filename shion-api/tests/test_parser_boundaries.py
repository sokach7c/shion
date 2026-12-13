import base64
import json
from time import perf_counter
from urllib.parse import quote

import pytest

from app.parsers import parse_node_link, parse_source_text, parse_subscription
from app.parsers.clash_yaml import _repair_root_flow_list
from app.parsers.mihomo import is_supported_node
from app.parsers.peg import Cursor, _surge_ws_headers, domain
from app.parsers.platform import parse_platform_proxy_line
from app.parsers.singbox import UnsupportedProxy, to_outbound
from app.parsers.yaml_io import YamlParseError, load_subscription_yaml, load_yaml, to_inline_yaml
from app.services.clash.publishing import render_singbox, render_yaml
from app.services.subscription.personal import generate_proxies

KEY = "a" * 43
SERVER = {"server": "example.com", "server_port": 443}
GOOD = {**SERVER, "type": "trojan", "tag": "good", "password": "pw"}
NODE = {"type": "trojan", "name": "good", "server": "example.com", "port": 443, "password": "pw"}


def encoded(value: str) -> str:
    return base64.urlsafe_b64encode(value.encode()).decode().rstrip("=")


def test_yaml_merge_rejected_before_construction_and_alias_budget():
    document = "base: &base {name: test}\n" + "\n".join(
        f"item{index}: &ref{index} {{<<: [*{prior}, *{prior}]}}"
        for index in range(15)
        for prior in [f"ref{index - 1}" if index else "base"]
    )
    for loader in (load_yaml, load_subscription_yaml):
        with pytest.raises(YamlParseError):
            loader(document)
        with pytest.raises(YamlParseError):
            loader("name: &value " + "x" * 60000 + "\nitems:\n" + "  - *value\n" * 150)
        with pytest.raises(YamlParseError):
            loader("items: &items [*items]")
    with pytest.raises(YamlParseError):
        _repair_root_flow_list("proxies:\n" + " " * 1024 + "- {name: a}\n" + "  - {name: b}\n" * 64)


@pytest.mark.parametrize(
    "field",
    [
        "1: value",
        "true: value",
        "key: !!binary YQ==",
        "key: !!set {x: null}",
        "key: !!timestamp 2026-01-01",
        "key: !!bool invalid",
        'key: !!float ""',
        "key: !!int bad",
        "key: !!map bad",
    ],
)
def test_unsupported_yaml_values_are_parse_errors(field):
    for loader in (load_yaml, load_subscription_yaml):
        with pytest.raises(YamlParseError):
            loader(f"nested: {{{field}}}")


def test_reality_short_id_preserves_lexical_value():
    for short_id in ("0012", "12e3"):
        proxy = f"{{name: v, type: vless, server: example.org, port: 443, uuid: test, reality-opts: {{public-key: {KEY}, short-id: {short_id}}}}}"
        node = parse_subscription("proxies:\n  - " + proxy)["nodes"][0]
        assert node["reality-opts"]["short-id"] == short_id
        assert to_outbound(node)["tls"]["reality"]["short_id"] == short_id


@pytest.mark.parametrize(
    "value", ["0x10", "0o33", "0b001", ".inf", "a\rb", "a\x00\x10\x7fb", "a\u0085\u2028\u2029b", "-", "="]
)
def test_yaml_credential_roundtrip(value):
    node = parse_node_link(f"trojan://{quote(value, safe='')}@example.org:443#test")
    assert node and load_yaml(to_inline_yaml(node))["password"] == value


def test_bounded_ssd_expansion_and_server_validation():
    defaults = {"password": "pw", "encryption": "aes-128-gcm", "port": 443}
    servers = [
        {"server": host} for host in ("bad\ntrojan://injected@host:443", "a/b", "x@y", "x#y", "example.com", "::1")
    ]
    document = {**defaults, "servers": servers}
    uri = "ssd://" + encoded(json.dumps(document))
    assert [node["server"] for node in parse_subscription(uri)["nodes"]] == ["example.com", "::1"]
    assert parse_source_text(uri)[0] == parse_subscription(uri)["nodes"]
    huge = {**defaults, "password": "p" * 60000, "servers": [{"server": "example.org"}] * 160}
    result = parse_subscription("ssd://" + encoded(json.dumps(huge)))
    assert not result["nodes"] and result["errors"]


def test_singbox_rule_budget_and_node_only_mode():
    document = {"outbounds": [GOOD], "route": {"rules": [{"domain": ["a"] * 9000, "outbound": "x" * 1000}]}}
    text = json.dumps(document)
    assert parse_subscription(text)["errors"] == []
    nodes, warnings, config, _, _ = parse_source_text(text)
    assert len(nodes) == 1 and warnings and config is None


def test_untrusted_regex_inputs_have_bounded_runtime():
    start = perf_counter()
    assert domain(False)(Cursor("a." * 20000 + "!")) is None
    assert parse_platform_proxy_line("proxy" + " " * 40000 + "= bad") is None
    assert load_subscription_yaml("\n" * 40000 + "short-id: 0012") == {"short-id": "0012"}
    assert perf_counter() - start < 1.5


def test_pins_are_not_client_fingerprints_or_insecure_fallbacks():
    digest = "12" * 32
    for text in (
        f"hy2://pw@example.org:443?insecure=1&pinSHA256={digest}",
        f"test = trojan, example.org, 443, password=pw, server-cert-fingerprint-sha256={digest}",
    ):
        node = parse_subscription(text)["nodes"][0]
        assert node["fingerprint"] == digest and "client-fingerprint" not in node
        assert load_yaml(render_yaml({}, [node]))["proxies"][0]["fingerprint"] == digest
        with pytest.raises(UnsupportedProxy):
            to_outbound(node)
        result, warnings = render_singbox({}, [NODE, node])
        assert warnings and digest not in result
    with pytest.raises(UnsupportedProxy):
        to_outbound({**NODE, "tls-pubkey-sha256": digest})
    with pytest.raises(UnsupportedProxy):
        to_outbound({**NODE, "client-fingerprint": digest})


@pytest.mark.parametrize("tls", ["on", "true", True, "1"])
def test_boolean_render_parity(tls):
    node = {**NODE, "type": "http", "tls": tls, "skip-cert-verify": "false"}
    assert load_yaml(render_yaml({}, [node]))["proxies"][0]["tls"] is True
    result, _ = render_singbox({}, [node])
    outbound = next(item for item in json.loads(result)["outbounds"] if item["tag"] == "good")
    assert outbound["tls"] == {"enabled": True}
    with pytest.raises(UnsupportedProxy):
        to_outbound({**node, "tls": "invalid"})


def test_json_booleans_and_invalid_entries_are_isolated():
    tls = {"enabled": "true", "insecure": "false", "disable_sni": "false"}
    items = [
        {**GOOD, "tls": tls, "tcp_fast_open": "false"},
        {**GOOD, "tls": {"enabled": "invalid"}},
        {**GOOD, "tls": {"enabled": True, "insecure": "wrong"}},
        {**GOOD, "type": "wireguard", "address": 1},
        {**GOOD, "type": "selector", "outbounds": 3},
        {**GOOD, "type": "vmess", "alter_id": float("inf")},
    ]
    nodes, warnings, _, failed, _ = parse_source_text(json.dumps({"outbounds": items}))
    assert len(nodes) == 1 and failed == 5 and warnings
    assert nodes[0]["tfo"] is False and nodes[0]["skip-cert-verify"] is False
    assert to_outbound(nodes[0])["tls"] == {"enabled": True}
    deep = '{"outbounds": [{"alpn":' + "[" * 1100 + "0" + "]" * 1100 + "}]}"
    assert parse_subscription(deep)["errors"]
    result = parse_subscription(
        "proxies:\n  - {type: vmess, uuid: x, server: s, port: 1, alterId: .inf}\n  - " + to_inline_yaml(NODE)
    )
    assert result["nodes"] == [NODE] and result["errors"]


def test_v2ray_tls_and_reality():
    base = {
        "protocol": "vless",
        "settings": {"vnext": [{"address": "example.org", "port": 443, "users": [{"id": "u"}]}]},
    }
    reality = {"publicKey": KEY, "shortId": "0012", "serverName": "sni.test", "fingerprint": "firefox"}
    streams = [
        {"security": "tls", "tlsSettings": {"allowInsecure": "false"}},
        {"security": "reality", "realitySettings": reality},
        {"security": "tls", "tlsSettings": {"allowInsecure": "invalid"}},
        {"security": "reality"},
        {"security": "unsupported"},
    ]
    parsed = parse_subscription(json.dumps({"outbounds": [{**base, "streamSettings": stream} for stream in streams]}))
    assert parsed["totalFailed"] == 3
    tls, secure = parsed["nodes"]
    assert tls["skip-cert-verify"] is False
    result = to_outbound(secure)["tls"]
    assert result["server_name"] == "sni.test" and result["utls"]["fingerprint"] == "firefox"
    assert result["reality"] == {"enabled": True, "public_key": KEY, "short_id": "0012"}
    for security in ("reality", "reality&pbk=bad", "invalid"):
        assert not parse_subscription(f"vless://u@example.org:443?security={security}")["nodes"]


def test_platform_dialects_and_quoted_credentials():
    for line in ("a = socks5, example.org, 443, over-tls=true", "b = http, example.org, 443, tls=true"):
        assert parse_subscription(line)["nodes"][0]["tls"] is True
    line = 'a = http, example.org, 443, username=test, password="a,b", tls=true'
    assert parse_subscription(line)["nodes"][0]["password"] == "a,b"
    assert _surge_ws_headers("Host:example.org:8443|Origin:https://example.org") == {
        "Host": "example.org:8443",
        "Origin": "https://example.org",
    }
    telegram = parse_node_link("tg://socks?server=example.org&port=1080&user=%2541&pass=%2542")
    assert telegram and (telegram["username"], telegram["password"]) == ("%41", "%42")


def test_unsupported_transports_skipped_but_invalid_links_are_not_tcp():
    links = [
        "trojan://pass@example.org:443",
        "trojan://pass@example.org:443?type=kcp",
        "vless://u@example.org:443?type=mkcp",
        "vmess://u@example.org:443?type=xhttp",
    ]
    assert len(generate_proxies({"nodes": [{"link": link} for link in links]})) == 1
    assert not parse_subscription("trojan://pass@example.org:443?type=xhttp")["nodes"]
    proxy = parse_node_link("vmess1://uid@[2001:db8::1]:443?network=httpupgrade")
    assert (
        proxy
        and proxy["server"] == "2001:db8::1"
        and to_outbound(proxy)["transport"] == {"type": "httpupgrade", "path": "/"}
    )


@pytest.mark.parametrize(
    "link",
    [
        "trojan://private@example.org:443abc",
        "socks5://" + encoded("user:private@example.org:70000"),
        "socks5://user:private@example.org:0",
        "hy2://private@example.org:9000-1000",
        "hy2://private@example.org:443?ports=443,bad",
        "hy2://private@example.org:443?ports=",
        "hy2://private@example.org:0-100",
    ],
)
def test_bad_ports_and_credential_redaction(link):
    parsed = parse_subscription(link)
    assert not parsed["nodes"] and parsed["errors"]
    assert "private" not in str(parsed["errors"]) and link.split("://")[1] not in str(parsed["errors"])


def test_malformed_outbounds_isolated():
    bad = [
        {**NODE, "name": "ws", "network": "ws", "ws-opts": {"headers": [1]}},
        {**NODE, "name": "vm", "type": "vmess", "uuid": "id", "alterId": "bad"},
    ]
    for node in bad:
        with pytest.raises(UnsupportedProxy):
            to_outbound(node)
    result, warnings = render_singbox({}, [*bad, NODE])
    assert warnings and any(item["tag"] == "good" for item in json.loads(result)["outbounds"])


def test_protocol_allowlist_and_authentication():
    key = "A" * 43 + "="
    base = {"name": "a", "server": "host", "port": 42}
    wg = {**base, "type": "wireguard", "private-key": key}
    for item in (
        {"type": "unknown"},
        {"type": "tuic"},
        {"type": "tuic", "uuid": "u", "password": "p", "token": "t"},
        wg,
        {**wg, "peers": [base]},
    ):
        assert not is_supported_node({**base, **item})
    assert is_supported_node({**wg, "public-key": key})
    assert is_supported_node({**wg, "peers": [{**base, "public-key": key}]})
    assert is_supported_node({**base, "type": "tuic", "token": "t"})


def test_hysteria_authentication_and_port_roundtrip():
    hy2 = {**GOOD, "type": "hysteria2", "server_ports": ["1443:1499", "2000:2000"]}
    for outbound in (
        hy2,
        *(
            {**GOOD, "type": "hysteria", "up_mbps": 10, "down_mbps": 20, field: value}
            for field, value in (("auth", "cHc="), ("auth_str", "pw"))
        ),
    ):
        node = parse_subscription(json.dumps({"outbounds": [outbound]}))["nodes"][0]
        converted = to_outbound(node)
        for field in ("auth", "auth_str", "server_ports"):
            assert converted.get(field) == outbound.get(field)
        again = parse_subscription(json.dumps({"outbounds": [converted]}))["nodes"][0]
        assert again.get("ports") == node.get("ports")
        if node["type"] == "hysteria":
            with pytest.raises(UnsupportedProxy):
                to_outbound({**node, "ports": "1443-1499"})
