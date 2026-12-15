import asyncio
import json
from unittest.mock import AsyncMock

import pytest

from app.parsers.yaml_io import load_yaml
from app.services.clash import editor
from app.services.clash.builder.defaults import default_template_config
from app.services.clash.builder.names import resolve_module_name
from app.services.clash.builder.rules import BUILTIN_PROVIDER_IDS
from app.services.clash.builder.singbox import to_singbox
from app.services.clash.builder.template_config import validate_template_config
from app.services.clash.publishing import render_singbox, render_yaml
from app.services.clash.sources.fetcher import FetchResult
from app.services.clash.sources.source_import import import_from_url
from app.services.subscription.settings import apply_clash_template, apply_singbox_template

NODE = {"name": "Tokyo", "type": "trojan", "server": "example.org", "port": 443, "password": "pw"}
UNSUPPORTED = {
    "name": "unsupported",
    "type": "vless",
    "server": "example.org",
    "port": 443,
    "uuid": "u",
    "network": "xhttp",
}
TRANSIT = {"id": "relay", "name": "transit", "type": "select", "relayNodes": ["Tokyo"], "targetNodes": ["target"]}


def test_import_error_redacts_raw_content():
    fetch = AsyncMock(return_value=FetchResult(ok=True, content="trojan://private@example.org:99999"))
    result = asyncio.run(import_from_url("https://one.example/sub", fetch, user_agents=("test",)))
    assert not result["ok"] and "private" not in str(result)


@pytest.mark.parametrize("template", ["minimal", "standard", "full"])
def test_default_template_and_loopback(template):
    config = editor.apply_template({}, default_template_config(template))
    for text in (apply_clash_template([NODE], template).decode(), render_yaml(config, [NODE])):
        result = load_yaml(text)
        assert result["mixed-port"] == 7897 and result["mode"] == "rule"
        assert result["dns"]["enable"] and result["sniffer"]["enable"]
    assert "dns" not in load_yaml(render_yaml({"dnsYaml": ""}, [NODE]))
    output, _ = apply_singbox_template([NODE], template)
    assert json.loads(output)["inbounds"][1]["listen"] == "127.0.0.1"
    assert json.loads(render_singbox({"allowLan": True}, [NODE])[0])["inbounds"][1]["listen"] == "0.0.0.0"


def test_namespaces_rewrite_typed_references_and_preserve_policies():
    select = resolve_module_name("select")
    nodes = [{**NODE, "name": name} for name in (select, "DIRECT", "REJECT", "transit", "Tokyo")]
    config = {
        "listenerPorts": {"DIRECT": 8999},
        "dialerProxyGroups": [{**TRANSIT, "targetNodes": [select]}],
        "proxyGroupAdvanced": {"select": {"extraMembers": [{"kind": "node", "name": "DIRECT"}]}},
    }
    result = load_yaml(render_yaml(config, nodes))
    names = {node["name"] for node in result["proxies"]}
    assert not names.intersection({select, "DIRECT", "REJECT", "transit"})
    assert result["listeners"][0]["proxy"] == "DIRECT (2)"
    assert result["proxies"][0]["dialer-proxy"] == "transit"
    translated, warnings = render_singbox(config, nodes)
    outbounds = json.loads(translated)["outbounds"]
    assert len({item["tag"] for item in outbounds}) == len(outbounds) and not warnings
    assert next(item for item in outbounds if item["tag"] == select + " (2)")["detour"] == "transit"
    with pytest.raises(ValueError):
        to_singbox({"proxies": [NODE, NODE]})


def test_group_graph_validation_and_unavailable_detour():
    custom = {"name": "group", "groupType": "select", "id": "one"}
    target = {**NODE, "name": "target"}
    for config in (
        {"customProxyGroups": [custom, {**custom, "id": "two"}]},
        {"proxyGroupAdvanced": {"auto": {"includeRegex": "no-match"}}},
        {
            "enabledGroups": ["select"],
            "proxyGroupAdvanced": {"select": {"extraMembers": [{"kind": "module", "id": "auto"}]}},
        },
        {"proxyGroupAdvanced": {"select": {"extraMembers": [{"kind": "custom", "id": "missing"}]}}},
        {"dialerProxyGroups": [{**TRANSIT, "relayNodes": ["missing"]}]},
    ):
        with pytest.raises(ValueError):
            render_yaml(config, [NODE, target])
    for config in (
        {"proxyGroupAdvanced": {"auto": {"extraMembers": [{"kind": "module", "id": "select"}]}}},
        {"dialerProxyGroups": [{**TRANSIT, "relayNodes": [resolve_module_name("select")]}]},
    ):
        with pytest.raises(ValueError):
            render_yaml(config, [NODE, target])
    config = {"dialerProxyGroups": [{**TRANSIT, "relayNodes": ["unsupported"]}]}
    result, warnings = render_singbox(config, [NODE, target, UNSUPPORTED])
    assert any("中转" in warning and "target" in warning for warning in warnings)
    assert not {"target", "transit"}.intersection(item["tag"] for item in json.loads(result)["outbounds"])
    filtered_config = {**config, "nodeNameFilter": {"enabled": True, "excludeRegexes": ["unsupported"]}}
    translated, warnings = render_singbox(filtered_config, [NODE, target, UNSUPPORTED])
    assert any("中转" in warning and "target" in warning for warning in warnings)
    assert not {"target", "transit"}.intersection(item["tag"] for item in json.loads(translated)["outbounds"])


def test_unconvertible_policy_never_falls_back_to_direct():
    translated, warnings = render_singbox(
        {"proxyGroupAdvanced": {"auto": {"includeRegex": "unsupported"}}}, [NODE, UNSUPPORTED]
    )
    select = next(
        group for group in json.loads(translated)["outbounds"] if group["tag"] == resolve_module_name("select")
    )
    assert warnings and select["default"] == NODE["name"]
    config = {
        "proxies": [NODE, UNSUPPORTED],
        "proxy-groups": [
            {"name": "child", "type": "url-test", "proxies": ["unsupported"]},
            {"name": "parent", "type": "select", "proxies": ["child"]},
        ],
    }
    result, warnings = to_singbox(config)
    assert warnings and {item["tag"] for item in result["outbounds"]} == {"Tokyo", "DIRECT"}
    with pytest.raises(ValueError):
        to_singbox({**config, "rules": ["MATCH,parent"]})


def test_reject_unsafe_rule_sets_and_duplicate_ids_before_render():
    rule_set = {
        "name": "test",
        "id": "one",
        "path": "https://example.org/rules.yaml",
        "format": "yaml",
        "behavior": "domain",
        "target": "DIRECT",
    }
    rule = {"id": "rule", "type": "DOMAIN", "value": "example.org", "target": "DIRECT"}
    invalid = [
        {"customRuleSets": [{**rule_set, "id": rid}]}
        for rid in ("../outside", "id,evil", "x" * 65, next(iter(BUILTIN_PROVIDER_IDS)))
    ]
    invalid.extend(
        [
            {"customRules": [rule, {**rule, "value": "other.test"}]},
            {"customRuleSets": [rule_set, rule_set]},
            {"customRules": [{**rule, "target": "bad,REJECT"}]},
            {"customRuleSets": [{**rule_set, "target": "bad\nname"}]},
        ]
    )
    for config in invalid:
        with pytest.raises(ValueError):
            validate_template_config({**default_template_config("minimal"), **config})
        with pytest.raises(ValueError):
            render_yaml(config, [NODE])
