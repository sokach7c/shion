"""Offline Clash core contracts; databases and network responses are isolated."""

import base64
import hashlib
import itertools
import json
import warnings
from pathlib import Path
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

import pytest
import yaml
from sqlalchemy import Table, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.common import regex as user_regex
from app.common.errors import RateLimited, ServiceError
from app.core import ids, vault
from app.core.database import Database
from app.models.clash import ClashSubscription, ClashTemplate
from app.models.infrastructure import Setting
from app.models.subscription_links import SubscriptionLink
from app.parsers import parse_subscription
from app.schemas.config import DatabaseConfig
from app.services.clash import editor, editor_api, publishing, subscriptions
from app.services.clash.builder.defaults import default_template_config
from app.services.clash.service import ClashState
from app.services.identity.security import SecurityState

# Starlette currently emits this dependency migration notice at import time.
# The project freezes httpx; do not alter dependencies in this isolated batch.
with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore", message="Using `httpx` with `starlette.testclient` is deprecated.*", category=UserWarning
    )

UUID = "12345678-1234-4234-8234-123456789abc"
NODE = {"name": "Tokyo", "type": "trojan", "server": "proxy.example.com", "port": 443, "password": "test-password"}
LINK = "trojan://test-password@proxy.example.com:443#Tokyo"


def b64(value: str) -> str:
    return base64.urlsafe_b64encode(value.encode()).decode().rstrip("=")


PROTOCOLS = [
    (f"vless://{UUID}@proxy.example.com:443?security=tls&type=ws&path=%2Fws#VLESS", "vless"),
    (f"vless://{UUID}@proxy.example.com:443?security=tls&type=xhttp&path=%2Fx&mode=auto#XHTTP", "vless"),
    (
        "vmess://"
        + b64(
            json.dumps(
                {
                    "v": "2",
                    "ps": "VMess",
                    "add": "proxy.example.com",
                    "port": "443",
                    "id": UUID,
                    "aid": "0",
                    "net": "ws",
                    "tls": "tls",
                }
            )
        ),
        "vmess",
    ),
    (LINK, "trojan"),
    ("ss://" + b64("aes-128-gcm:test-password") + "@proxy.example.com:443#SS", "ss"),
    (
        "ssr://"
        + b64("proxy.example.com:443:origin:aes-256-cfb:plain:" + b64("test-password") + "/?remarks=" + b64("SSR")),
        "ssr",
    ),
    ("hysteria://proxy.example.com:443?auth=test-password&upmbps=100&downmbps=100#HY", "hysteria"),
    ("hy2://test-password@proxy.example.com:443#HY2", "hysteria2"),
    (f"tuic://{UUID}:test-password@proxy.example.com:443#TUIC", "tuic"),
    (
        "wg://" + b64("a" * 32) + "@proxy.example.com:443?publickey=" + b64("b" * 32) + "&address=10.0.0.2/32#WG",
        "wireguard",
    ),
    ("anytls://test-password@proxy.example.com:443#AnyTLS", "anytls"),
    ("snell://test-password@proxy.example.com:443?version=3#Snell", "snell"),
    (
        "netch://"
        + b64(
            json.dumps(
                {
                    "Type": "SS",
                    "Hostname": "proxy.example.com",
                    "Port": 443,
                    "Password": "test-password",
                    "EncryptMethod": "aes-128-gcm",
                }
            )
        ),
        "ss",
    ),
    ("socks5://username:password@proxy.example.com:443#SOCKS", "socks5"),
    ("http://username:password@proxy.example.com:443#HTTP", "http"),
]


@pytest.mark.parametrize(("content", "expected_type"), PROTOCOLS)
def test_protocol_links(content, expected_type):
    result = parse_subscription(content)
    assert result["totalParsed"] == 1, result["errors"]
    assert result["totalFailed"] == 0
    assert result["nodes"][0]["type"] == expected_type
    assert result["nodes"][0]["server"] == "proxy.example.com"
    assert result["nodes"][0]["port"] == 443


@pytest.mark.parametrize(
    "content", [LINK, b64(LINK), yaml.safe_dump({"proxies": [NODE]}), json.dumps({"proxies": [NODE]})]
)
def test_local_import_formats(content):
    result = parse_subscription(content)
    assert result["totalParsed"] == 1
    assert result["nodes"][0]["password"] == "test-password"


def test_parser_partial_failure_and_invalid_yaml():
    result = parse_subscription(LINK + "\nunknown://invalid")
    assert result["totalParsed"] == 1
    assert result["totalFailed"] >= 1
    assert result["errors"]
    invalid = parse_subscription("proxies: [unterminated")
    assert invalid["totalParsed"] == 0
    assert invalid["errors"]


class ClashCoreCase(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        counter = itertools.count(1000)
        generator = Mock(spec=ids.Snowflake)
        generator.next.side_effect = lambda: str(next(counter))
        self.enterContext(patch.object(ids, "_generator", generator))
        self.enterContext(patch.object(vault, "_root", "clash-offline-test-secret-" * 3))
        vault.cipher.cache_clear()
        self.addCleanup(vault.cipher.cache_clear)
        self.db = Database(
            DatabaseConfig(path="unused.db"), str(Path(__file__).resolve().parents[1] / "app/services/clash")
        )
        await self.db.engine.dispose()
        self.db.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(self.db.close)
        async with self.db.engine.begin() as connection:
            for model in (ClashTemplate, ClashSubscription, SubscriptionLink, Setting):
                table = model.__table__
                assert isinstance(table, Table)
                await connection.run_sync(table.create)
        self.state = ClashState(self.db)

    async def test_subscription_crud_reset_and_public_render(self):
        created = await subscriptions.create_subscription(
            self.state, {"name": "Offline", "nodes": [NODE], "config": {"template": "minimal"}}
        )
        sid, token = created["id"], created["token"]
        self.assertEqual(created["nodeCount"], 1)
        self.assertEqual(len(await subscriptions.list_subscriptions(self.state)), 1)
        detail = await subscriptions.get_subscription(self.state, sid)
        self.assertEqual(detail["nodes"][0]["password"], "test-password")
        self.assertEqual(
            (
                await subscriptions.update_subscription(
                    self.state, sid, {"name": "Changed", "expectedVersion": detail["version"]}
                )
            )["name"],
            "Changed",
        )
        rendered = await subscriptions.generate_public_yaml(self.state, sid, token)
        self.assertIsNotNone(rendered)
        assert rendered is not None
        output, headers = rendered
        self.assertTrue(yaml.safe_load(output)["proxies"])
        self.assertIn("content-disposition", {key.lower() for key in headers})
        reset = await subscriptions.reset_link(self.state, sid, token)
        self.assertNotEqual(reset["token"], token)
        self.assertIsNone(await subscriptions.generate_public_yaml(self.state, sid, token))
        with self.assertRaises(ServiceError):
            await subscriptions.reset_link(self.state, sid, token)
        await subscriptions.delete_subscription(self.state, sid)
        self.assertEqual(await subscriptions.list_subscriptions(self.state), [])
        with self.assertRaises(ServiceError):
            await subscriptions.get_subscription(self.state, sid)

    async def test_editor_import_preview_rules_ports_and_template(self):
        config = {"template": "minimal", "sources": [{"id": "source1", "type": "nodes", "content": LINK}]}
        imported = await editor_api.editor_import(self.state, {"config": config, "nodes": []})
        self.assertEqual(imported["refreshedSourceCount"], 1)
        self.assertEqual(imported["failedSourceCount"], 0)
        self.assertEqual(imported["nodes"][0]["name"], "Tokyo")
        preview = editor.preview(imported["config"], imported["nodes"])
        self.assertIsNone(preview["error"])
        self.assertTrue(yaml.safe_load(preview["yaml"])["proxy-groups"])
        self.assertTrue(editor.rule_entries(config)["entries"])
        ports = editor.base_listener_ports(
            {"dnsYaml": "mixed-port: 7890\nlisteners:\n  - name: local\n    port: 9000\n"}
        )
        self.assertEqual({item["port"] for item in ports}, {7890, 9000})
        applied = editor.apply_template(config, default_template_config("full"))
        self.assertEqual(applied["sources"], config["sources"])
        self.assertGreater(len(applied["enabledGroups"]), 1)

    async def test_encrypted_storage_and_transaction_rollback(self):
        created = await subscriptions.create_subscription(self.state, {"name": "Encrypted", "nodes": [NODE]})
        async with self.db.engine.connect() as connection:
            row = (await connection.execute(text("SELECT * FROM clash_subscriptions"))).first()
            assert row is not None
            stored = repr(tuple(row))
            self.assertNotIn("test-password", stored)
            self.assertNotIn("proxy.example.com", stored)
            self.assertIn("shion:v1:", stored)
        with self.assertRaises(RuntimeError):
            async with self.db.session(write=True) as session:
                row = await session.get(ClashSubscription, created["id"])
                assert row is not None
                row.name = "Rolled back"
                raise RuntimeError("abort transaction")
        self.assertEqual((await subscriptions.get_subscription(self.state, created["id"]))["name"], "Encrypted")

    async def test_remote_refresh_success_and_failure_preserves_snapshot(self):
        created = await subscriptions.create_subscription(
            self.state,
            {
                "name": "Remote",
                "nodes": [NODE],
                "config": {
                    "sources": [{"id": "remote", "type": "url", "content": "https://subscription.example.com/nodes"}]
                },
            },
        )
        success = {"ok": True, "nodes": [{**NODE, "name": "Updated"}], "errors": [], "headers": {}}
        with patch.object(subscriptions, "_fetch_source_nodes", AsyncMock(return_value=success)) as fetch:
            refreshed = await subscriptions.refresh(self.state, created["id"])
        self.assertEqual(refreshed["failedSourceCount"], 0)
        fetch.assert_awaited_once()
        before = await subscriptions.get_subscription(self.state, created["id"])
        failure = {
            "ok": False,
            "nodes": [],
            "error": "network unavailable",
            "errorInfo": {"category": "network", "message": "network unavailable", "suggestedActions": []},
            "responseStatus": 503,
        }
        with patch.object(subscriptions, "_fetch_source_nodes", AsyncMock(return_value=failure)):
            with self.assertRaises(ServiceError):
                await subscriptions.refresh(self.state, created["id"])
        after = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(after["nodes"], before["nodes"])

    async def test_refresh_concurrent_edit_conflict_preserves_new_config(self):
        created = await subscriptions.create_subscription(
            self.state,
            {
                "name": "Concurrent",
                "nodes": [NODE],
                "config": {
                    "sources": [{"id": "remote", "type": "url", "content": "https://subscription.example.com/nodes"}]
                },
            },
        )

        async def fetching(state, source):
            await subscriptions.update_subscription(
                state,
                created["id"],
                {"name": "New edit", "expectedVersion": created["version"], "config": {"mixedPort": 12345}},
            )
            return {"ok": True, "nodes": [{**NODE, "name": "Stale network result"}], "errors": [], "headers": {}}

        with patch.object(subscriptions, "_fetch_source_nodes", fetching):
            with self.assertRaises(ServiceError) as caught:
                await subscriptions.refresh(self.state, created["id"])
        self.assertEqual(caught.exception.status_code, 409)
        detail = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(detail["name"], "New edit")
        self.assertEqual(detail["config"]["mixedPort"], 12345)
        self.assertEqual(detail["nodes"][0]["name"], "Tokyo")

    async def test_public_render_token_rotation_prevents_delivery(self):
        created = await subscriptions.create_subscription(self.state, {"name": "Rotate", "nodes": [NODE]})
        original = publishing.render_yaml

        async def render_and_rotate(fn, *args, **kwargs):
            await subscriptions.reset_link(self.state, created["id"], created["token"])
            return original(*args, **kwargs)

        with patch.object(publishing.asyncio, "to_thread", render_and_rotate):
            self.assertIsNone(await publishing.generate_public_yaml(self.state, created["id"], created["token"]))

    async def test_personal_subscription_render_interface(self):
        output, headers = await publishing.render_subscription(
            {"template": "minimal"},
            [NODE],
            name="Personal",
            subscription_info={"upload": 100, "download": 200, "total": 10000},
            auto_update_interval=3600,
            attachment=True,
        )
        self.assertEqual(yaml.safe_load(output)["proxies"][0]["password"], "test-password")
        self.assertIn("attachment", headers["content-disposition"])
        self.assertIn("upload=100", headers["subscription-userinfo"])

    async def test_invalid_delivery_cannot_replace_snapshot(self):
        created = await subscriptions.create_subscription(self.state, {"name": "valid", "nodes": [NODE]})
        for change in (
            {"config": {"dnsYaml": "dns: ["}},
            {"nodes": [{**NODE, "type": "unknown"}]},
            {"config": {"dnsYaml": "mixed-port: 8001", "listenerPorts": {"Tokyo": 8001}}},
            {"nodes": [], "urls": ["https://example.org/sub"]},
        ):
            with self.assertRaises(ServiceError):
                await subscriptions.update_subscription(
                    self.state, created["id"], {**change, "expectedVersion": created["version"]}
                )
        with self.assertRaises(ServiceError):
            await subscriptions.create_subscription(
                self.state, {"name": "invalid", "nodes": [NODE], "config": {"dnsYaml": "proxies: []"}}
            )
        draft = await subscriptions.create_subscription(
            self.state, {"name": "draft", "urls": ["https://example.org/sub"]}
        )
        self.assertEqual(draft["nodeCount"], 0)
        saved = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(saved["version"], created["version"])
        self.assertIsNotNone(await subscriptions.generate_public_yaml(self.state, saved["id"], saved["token"]))


def test_public_rate_limit_expires_and_does_not_store_tokens():
    limiter = SecurityState(Mock(spec=Database))
    limiter.config.external_link_requests = 10
    with patch("app.services.identity.security.time.monotonic", return_value=100):
        for _ in range(10):
            limiter.external("192.0.2.1", "clash", "sensitive-token")
        with pytest.raises(RateLimited) as caught:
            limiter.external("192.0.2.2", "clash", "sensitive-token")
        assert caught.value.headers is not None
        assert caught.value.headers["Retry-After"] == "60"
        assert "sensitive-token" not in repr(limiter.hits)
    with patch("app.services.identity.security.time.monotonic", return_value=161):
        limiter.external("192.0.2.1", "clash", "sensitive-token")


def test_regex_named_groups_and_redos_rejection():
    pattern = user_regex.compile_user_regex(r"(?<region>Tokyo|Osaka)")
    assert pattern is not None
    assert user_regex.regex_test(pattern, "Tokyo-01")
    assert pattern.search("Tokyo").group("region") == "Tokyo"
    for dangerous in (r"(a+)+$", r"(a|aa)+$", r"(a*)*$"):
        assert user_regex.compile_user_regex(dangerous) is None
    assert user_regex.compile_user_regex("[") is None


def test_proxy_provider_name_matches_cache_file_name():
    sources = [
        {
            "id": "src_205329177547",
            "type": "url",
            "content": "http://192.168.2.250:9090/sub",
            "useProxyProviders": True,
            "providerFileName": "0a601c04e514adca01df6f16ab1a22d6",
        },
        {"id": "src_default", "type": "url", "content": "https://example.com/sub", "useProxyProviders": True},
    ]
    clash = yaml.safe_load(publishing.render_yaml({"template": "minimal", "sources": sources}, []))
    providers = clash["proxy-providers"]
    default_name = hashlib.sha256(b"src_default").hexdigest()[:32]
    assert set(providers) == {"0a601c04e514adca01df6f16ab1a22d6", default_name}
    for name, provider in providers.items():
        assert provider["path"] == f"./proxy_providers/{name}.yaml"
    assert all(set(group.get("use", providers)) <= set(providers) for group in clash["proxy-groups"])
    assert any(set(group.get("use", [])) == set(providers) for group in clash["proxy-groups"])


def test_personal_defaults_preserve_legacy_ai_and_explicit_edits():
    legacy = {"enabledGroups": ["ai", "fallback"]}
    rules = yaml.safe_load(publishing.render_yaml(legacy, [NODE]))["rules"]
    assert {"RULE-SET,openai,🤖 AI 服务", "RULE-SET,anthropic,🤖 AI 服务"} <= set(rules)
    assert editor.config_to_template(legacy)["builtinRuleEdits"] == {}
    template = editor.config_to_template({"template": "personal"})
    assert template["builtinRuleEdits"] == default_template_config("personal")["builtinRuleEdits"]
    template.update(builtinRuleEdits=None, hiddenProxyGroups=["anthropic"])
    assert set(editor.apply_template({}, template)["builtinRuleEdits"]) == {"module:ai:openai"}
    template["builtinRuleEdits"] = {}
    assert editor.apply_template({}, template)["builtinRuleEdits"] == {}


def test_personal_builtin_template_groups_precedence_and_singbox():
    personal_tpl = default_template_config("personal")
    assert personal_tpl["template"] == "personal"
    assert len(personal_tpl["enabledProxyGroups"]) == 23
    assert personal_tpl["builtinRuleEdits"] == {
        "module:ai:openai": {"enabled": False},
        "module:ai:anthropic": {"enabled": False},
    }
    assert len(default_template_config("full")["enabledProxyGroups"]) == 33

    # 未指定模板时默认使用个人版
    clash = yaml.safe_load(publishing.render_yaml({}, [NODE]))
    group_names = [group["name"] for group in clash["proxy-groups"]]
    for expected in (
        "🚀 节点选择",
        "⚡ 自动选择",
        "🛑 广告拦截",
        "🤖 AI 服务",
        "✨ Gemini",
        "🔶 Anthropic",
        "🧠 ChatGPT",
        "🛸 Grok",
        "📹 油管视频",
        "🎵 Spotify",
        "🔍 谷歌服务",
        "Ⓜ️ 微软服务",
        "🍏 苹果服务",
        "📲 电报消息",
        "🐦 推特/X",
        "🐱 代码托管",
        "☁️ 云服务",
        "💳 支付平台",
        "₿ 加密货币",
        "🏠 私有网络",
        "🔒 国内服务",
        "🌍 非中国",
        "🐟 漏网之鱼",
    ):
        assert expected in group_names
    assert len(group_names) == 23

    rules = clash["rules"]
    assert rules.index("RULE-SET,google-gemini,✨ Gemini") < rules.index("RULE-SET,google,🔍 谷歌服务")
    assert rules.index("RULE-SET,xai,🛸 Grok") < rules.index("RULE-SET,twitter,🐦 推特/X")
    assert rules.index("RULE-SET,openai,🧠 ChatGPT") < rules.index("RULE-SET,category-ai-chat-!cn,🤖 AI 服务")
    assert rules.index("RULE-SET,anthropic,🔶 Anthropic") < rules.index("RULE-SET,category-ai-chat-!cn,🤖 AI 服务")
    assert "RULE-SET,openai,🤖 AI 服务" not in rules
    assert "RULE-SET,anthropic,🤖 AI 服务" not in rules
    assert rules.index("RULE-SET,youtube,📹 油管视频") < rules.index("RULE-SET,google,🔍 谷歌服务")
    assert rules.index("RULE-SET,aws,☁️ 云服务") < rules.index("RULE-SET,google,🔍 谷歌服务")
    assert "RULE-SET,spotify,🎵 Spotify" in rules
    assert "RULE-SET,paypal,💳 支付平台" in rules
    assert "RULE-SET,binance,₿ 加密货币" in rules

    sb_text, sb_warnings = publishing.render_singbox({"template": "personal"}, [NODE])
    sb = json.loads(sb_text)
    assert sb_warnings == []
    assert any(rs["tag"] == "xai" and rs["url"].endswith("/geosite/xai.srs") for rs in sb["route"]["rule_set"])


def test_merged_my_inbounds_yaml_source_normalization_and_naming():
    from app.services.clash.sources.refresh import normalize_saved_sources
    from app.services.clash.sources.source_refresh import prepare_source_nodes

    sources = normalize_saved_sources(
        [
            {
                "id": "my-inbounds:1",
                "type": "yaml",
                "tag": "我的订阅",
                "nameTemplate": "{name}",
                "content": "proxies:\n  - name: JP-1\n    type: ss\n",
                "inboundKeys": ["10:a", "10:b", "10:a", ""],
            },
            {
                "id": "src_url",
                "type": "url",
                "content": "https://example.com/sub",
                "inboundKeys": ["10:a"],
            },
        ]
    )
    assert sources[0]["tag"] == "我的订阅"
    assert sources[0]["nameTemplate"] == "{name}"
    assert sources[0]["inboundKeys"] == ["10:a", "10:b"]
    assert "inboundKeys" not in sources[1]

    prepared = prepare_source_nodes([{"name": "JP-1", "type": "ss"}], tag="我的订阅", template="{name}")
    assert prepared[0]["name"] == "JP-1"
