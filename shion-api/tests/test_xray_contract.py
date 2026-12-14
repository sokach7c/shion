import json
from unittest.mock import patch

import pytest
from pydantic import ValidationError
from test_xray_editor import editor_payload, inbound_payload

from app.common.errors import Invalid
from app.schemas.external_nodes import Proxy
from app.schemas.xray_editor import Editor, Inbound
from app.services.fleet.transport import pack
from app.services.subscription.links import share_links
from app.services.xray import config, geodata, resources
from app.services.xray._versions import check_payload
from app.services.xray.policies import route_credential


def editor():
    return Editor.model_validate(editor_payload()).model_dump(by_alias=True)


def test_reality_derives_required_public_key():
    item = Inbound.model_validate(inbound_payload(protocol="vless", security="reality")).model_dump(by_alias=True)
    item["reality"].update(target="example.org:443", serverNames=["example.org"], shortIds=[""], privateKey="A" * 43)
    with pytest.raises(ValueError):
        share_links(item, {"id": "test"}, "example.org", {"vless": "test"})
    config.validate_item(item, True)
    assert len(item["reality"]["publicKey"]) == 43
    assert (
        "pbk=" + item["reality"]["publicKey"]
        in share_links(item, {"id": "test"}, "example.org", {"vless": "test"})[0][2]
    )


@pytest.mark.parametrize(
    "host",
    [
        "cloudflare.com",
        "www.CloudFlare.COM.",
        "foo.workers.dev",
        "one.one.one.one",
        "1.1.1.1",
        "104.16.1.1",
        "[2606:4700:4700::1111]",
        "[2a06:98c7:ffff::1]",
        "[::ffff:104.16.0.1]",
        "[::ffff:6810:1]",
    ],
)
def test_reality_rejects_cloudflare_targets_and_server_names(host):
    item = Inbound.model_validate(inbound_payload(protocol="vless", security="reality")).model_dump(by_alias=True)
    for target, name in [(host, "example.org"), ("example.org", host), ("example.org", host.strip("[]"))]:
        item["reality"].update(
            target=f"{target}:443", serverNames=["example.org", name], shortIds=[""], privateKey="A" * 43
        )
        with pytest.raises(Invalid, match="REALITY 目标禁止使用 Cloudflare 地址"):
            config.validate_item(item, True)


@pytest.mark.parametrize("host", ["notcloudflare.com", "104.28.0.1", "[2a06:98c8::1]", "[2001:db8::1]"])
def test_reality_allows_unrelated_addresses(host):
    item = Inbound.model_validate(inbound_payload(protocol="vless", security="reality")).model_dump(by_alias=True)
    item["reality"].update(
        target=f"{host}:443", serverNames=["cloudflare.com.example.org"], shortIds=[""], privateKey="A" * 43
    )
    config.validate_item(item, True)


@pytest.mark.parametrize("address", ["example.org", "8.8.8.8", "192.0.2.1", "2001:4860::1", "::ffff:8.8.8.8"])
def test_public_vless_requires_tls_or_reality(address):
    outbound = editor()["outbounds"][0]
    outbound.update(protocol="vless", address=address, secret="550e8400-e29b-41d4-a716-446655440000")
    node = {"type": "vless", "server": address, "port": 443, "uuid": outbound["secret"]}
    with pytest.raises(Invalid, match="TLS 或 REALITY"):
        config.validate_item(outbound, False)
    with pytest.raises(Invalid, match="TLS 或 REALITY"):
        resources.external_proxy(node)
    outbound["security"] = "tls"
    config.validate_item(outbound, False)
    assert resources.external_proxy({**node, "tls": True})["streamSettings"]["security"] == "tls"
    outbound["security"] = "reality"
    outbound["reality"]["publicKey"] = "A" * 43
    config.validate_item(outbound, False)
    proxy = resources.external_proxy({**node, "reality-opts": {"public-key": "A" * 43}})
    assert proxy["streamSettings"]["security"] == "reality"


@pytest.mark.parametrize(
    "address",
    [
        "localhost",
        "router",
        "a.local",
        "a.LAN.",
        "a.internal",
        "a.home.arpa",
        "10.0.0.1",
        "192.168.1.1",
        "172.31.0.1",
        "127.0.0.1",
        "169.254.1.2",
        "::1",
        "[fd00::1]",
        "fe80::1",
        "::ffff:10.0.0.1",
    ],
)
def test_private_vless_allows_plaintext(address):
    outbound = editor()["outbounds"][0]
    outbound.update(protocol="vless", address=address, secret="550e8400-e29b-41d4-a716-446655440000")
    config.validate_item(outbound, False)
    node = {"type": "vless", "server": address, "port": 443, "uuid": outbound["secret"]}
    assert resources.external_proxy(node)["streamSettings"]["security"] == "none"


def test_external_vmess_websocket_host_and_cipher():
    headers = {"hOsT": "ws.example.org"}
    node = {
        "type": "vmess",
        "server": "example.org",
        "port": 443,
        "uuid": "550e8400-e29b-41d4-a716-446655440000",
        "network": "ws",
        "ws-opts": {"headers": headers},
    }
    ws = {"path": "/", "host": "ws.example.org"}
    assert resources.external_proxy(node)["streamSettings"]["wsSettings"] == ws
    assert headers == {"hOsT": "ws.example.org"}
    headers["X-Test"] = "1"
    assert resources.external_proxy(node)["streamSettings"]["wsSettings"] == {**ws, "headers": {"X-Test": "1"}}
    for cipher in ("none", "zero"):
        with pytest.raises(ValueError, match="VMess cipher"):
            resources.external_proxy({**node, "cipher": cipher})
    for cipher in ("auto", "aes-128-gcm", "chacha20-poly1305"):
        assert resources.external_proxy({**node, "cipher": cipher})["settings"]["security"] == cipher


@pytest.mark.parametrize("protocol", ["http", "mixed", "shadowsocks"])
def test_tls_is_never_silently_dropped(protocol):
    with pytest.raises(ValidationError):
        Inbound.model_validate(inbound_payload(protocol=protocol, security="tls"))
    item = Inbound.model_validate(inbound_payload(protocol=protocol)).model_dump(by_alias=True)
    item["security"] = "tls"
    item["tls"].update(certFile="cert", keyFile="key")
    with pytest.raises(Invalid):
        config.validate_item(item, True)


def test_route_secrets_are_scoped_and_rotatable():
    item = {"id": "entry", "protocol": "vmess"}
    secrets = {
        route_credential(b"key", cid, {**item, **changes})["id"]
        for cid, changes in (
            ("1", {}),
            ("2", {}),
            ("1", {"id": "other"}),
            ("1", {"protocol": "vless"}),
            ("1", {"routeGeneration": 2}),
        )
    }
    assert len(secrets) == 5


@pytest.mark.parametrize("key", ["Inbounds", "inboundſ", "_SHION", "API", "unknown", "Routing", "Policy"])
def test_advanced_json_whitelist(key):
    data = editor()
    data["settings"]["advancedJson"] = json.dumps({key: {}})
    with pytest.raises(Invalid):
        config.generate(data)


@pytest.mark.parametrize("value", [42, {}, " ", {"address": 42}, None])
def test_invalid_dns_servers(value):
    data = editor()
    data["settings"]["dnsServers"] = json.dumps([value])
    with pytest.raises(Invalid):
        config.generate(data)


def test_kernel_log_and_observatory_keys():
    data = editor()
    data["settings"]["observatory"].update(enabled=True, selector=["direct"], probeUrl="https://example.org")
    _, compiled = config.generate(data)
    assert compiled["policy"]["levels"]["0"]["handshake"] == 8
    assert compiled["log"]["logLevel"] == "warning"
    assert "loglevel" not in compiled["log"]
    assert compiled["observatory"]["probeURL"] == "https://example.org"
    assert "probeUrl" not in compiled["observatory"]


@pytest.mark.parametrize("protocol", ["vless", "vmess"])
def test_mux_resolved_protocol_and_immutable_resources(protocol):
    data = editor()
    ref = {"kind": "external", "resourceId": "42"}
    item = data["outbounds"][0]
    item["mux"]["enabled"] = True
    with pytest.raises(Invalid):
        config.generate(data)
    item["target"] = ref
    proxy = {"protocol": protocol, "settings": {"address": "example.org", "port": 443}}
    resolved = {"hashes": {}, "targets": {"proxy:" + config.target_key(ref): {"proxy": proxy}}}
    _, compiled = config.generate(data, resolved)
    assert compiled["outbounds"][0]["mux"] == {"enabled": True, "concurrency": 8}
    assert "multiplex" not in compiled["outbounds"][0]["settings"]
    assert "mux" not in proxy
    assert "multiplex" not in proxy["settings"]
    proxy["protocol"] = "http"
    with pytest.raises(Invalid):
        config.generate(data, resolved)


@pytest.mark.parametrize("flow", ["xtls-rprx-vision", "xtls-rprx-vision-udp443"])
def test_vision_rejects_mux_on_direct_and_resolved_outbounds(flow):
    data = editor()
    item = data["outbounds"][0]
    item.update(
        protocol="vless",
        address="example.org",
        security="tls",
        secret="00000000-0000-4000-8000-000000000001",
        flow=flow,
    )
    _, compiled = config.generate(data)
    proxy = compiled["outbounds"][0]
    assert proxy["settings"]["flow"] == flow
    item["mux"]["enabled"] = True
    with pytest.raises(Invalid, match="Vision 与 Mux"):
        config.generate(data)

    ref = {"kind": "inbound", "clientId": "2", "resourceId": "42"}
    item.update(target=ref, flow="")
    resolved = {"hashes": {}, "targets": {"proxy:" + config.target_key(ref): {"proxy": proxy}}}
    with pytest.raises(Invalid, match="Vision 与 Mux"):
        config.generate(data, resolved)


def test_external_limits_short_circuit_expansion_and_utf8_envelope():
    with pytest.raises(ValidationError):
        Proxy.model_validate(
            {"name": "node", "type": "http", "server": "example.org", "port": 443, "password": "a" * 5000}
        )
    data = editor()
    ref = {"kind": "external", "resourceId": "42"}
    data["outbounds"] = [{**data["outbounds"][0], "target": ref, "tag": str(index)} for index in range(900)]
    data["settings"]["defaultOutbound"] = "0"
    proxy = {"protocol": "http", "settings": {"pass": "a" * 4000}}
    resolved = {"hashes": {}, "targets": {"proxy:" + config.target_key(ref): {"proxy": proxy}}}
    with patch.object(config, "config_size", wraps=config.config_size) as size, pytest.raises(Invalid, match="2 MiB"):
        config.generate(data, resolved)
    assert size.call_count < 550
    text = json.dumps({"name": "长" * 690000}, ensure_ascii=False)
    assert "长".encode() in pack({"config": text})
    check_payload(text, "a" * 64)
    with pytest.raises(Invalid, match="WebSocket 帧限制"):
        check_payload("\\" * config.CONFIG_LIMIT, "a" * 64)


def test_xhttp_h3_listening_networks_and_udp_conflicts():
    item = Inbound.model_validate(inbound_payload(security="tls")).model_dump(by_alias=True)
    item["transport"]["network"] = "xhttp"
    item["tls"].update(alpn=["h3"], certFile="cert", keyFile="key")
    assert config.listening_networks(item) == {"udp"}
    item["tls"]["alpn"].append("h2")
    assert config.listening_networks(item) == {"tcp"}
    peer = Inbound.model_validate(
        inbound_payload(id="hysteria", tag="hysteria", protocol="hysteria", security="tls")
    ).model_dump(by_alias=True)
    peer["tls"].update(certFile="cert", keyFile="key")
    data = editor()
    data["inbounds"] = [item, peer]
    config.generate(data)
    item["tls"]["alpn"] = ["h3"]
    with pytest.raises(Invalid, match="UDP"):
        config.generate(data)


def test_removed_tls_option_and_non_raw_reality_keys():
    outbound = editor()["outbounds"][0]
    outbound.update(
        protocol="vless", address="example.org", secret="550e8400-e29b-41d4-a716-446655440000", security="tls"
    )
    outbound["tls"]["allowInsecure"] = True
    with pytest.raises(Invalid):
        config.validate_item(outbound, False)
    outbound["tls"]["allowInsecure"] = False
    outbound["security"] = "reality"
    node = {"type": "vless", "server": "example.org", "port": 443, "uuid": outbound["secret"]}
    with pytest.raises(ValueError):
        resources.external_proxy({**node, "skip-cert-verify": True})
    for key in ("a" * 43 + "=", "+" * 43, "/" * 43):
        outbound["reality"]["publicKey"] = key
        with pytest.raises(Invalid):
            config.validate_item(outbound, False)
        with pytest.raises(ValueError):
            resources.external_proxy({**node, "reality-opts": {"public-key": key}})


def test_geo_metadata_does_not_trigger_download():
    document = {
        "routing": {"rules": [{"ruleTag": "geoip:ignore", "sourceIP": ["geoip:cn"]}]},
        "dns": {"servers": [{"tag": "geosite:ignored", "domains": ["geosite:ads"]}]},
    }
    assert geodata.requirements(document) == {"geoip": ["CN"], "geosite": ["ADS"]}
    document["routing"]["rules"].append({"ip": "geoip:!us,!geoip:jp", "domain": "geosite:cn@ads,geosite:!tw"})
    assert geodata.requirements(document) == {"geoip": ["CN", "JP", "US"], "geosite": ["ADS", "CN", "TW"]}
