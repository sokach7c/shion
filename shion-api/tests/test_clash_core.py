"""Offline Clash core contracts; databases and network responses are isolated."""

import asyncio
import base64
import hashlib
import itertools
import json
import warnings
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

import pytest
import yaml
from fastapi import FastAPI
from sqlalchemy import Table, text
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.schema import CreateTable

from app.common import regex as user_regex
from app.common.errors import RateLimited, ServiceError
from app.core import ids, vault
from app.core.database import Database
from app.models.clash import ClashSubscription, ClashTemplate
from app.models.infrastructure import Setting
from app.models.subscription_links import SubscriptionLink
from app.parsers import parse_subscription
from app.schemas.clash import SourceSecuritySettings
from app.schemas.config import DatabaseConfig
from app.services.clash import editor, editor_api, publishing, settings, subscriptions, templates
from app.services.clash.builder.defaults import default_template_config
from app.services.clash.service import ClashState
from app.services.clash.sources import auto_update
from app.services.identity.security import SecurityState
from app.services.system.tasks import TaskFailure

# Starlette currently emits this dependency migration notice at import time.
# The project freezes httpx; do not alter dependencies in this isolated batch.
with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore", message="Using `httpx` with `starlette.testclient` is deprecated.*", category=UserWarning
    )
    from fastapi.testclient import TestClient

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


def test_models_compile_for_both_databases():
    for model in (ClashTemplate, ClashSubscription):
        table = model.__table__
        assert isinstance(table, Table)
        for dialect in (sqlite.dialect(), postgresql.dialect()):
            ddl = str(CreateTable(table).compile(dialect=dialect))
            assert "CREATE TABLE" in ddl
            assert ("JSONB" in ddl) is (dialect.name == "postgresql" and model is ClashSubscription)
        assert list(table.columns)[0].name == "id"
        assert [column.name for column in list(table.columns)[-2:]] == ["created_at", "updated_at"]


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

    async def test_template_crud_and_builtin_protection(self):
        builtins = await templates.list_templates(self.state, "builtin")
        self.assertEqual(len(builtins), 3)
        for item in builtins:
            self.assertTrue(item["builtin"])
            detail = await templates.get_template(self.state, item["id"])
            self.assertIn("schema", detail["config"])
        created = await templates.create_template(
            self.state, {"name": "Custom", "description": "Offline", "config": default_template_config("minimal")}
        )
        self.assertFalse(created["builtin"])
        self.assertEqual((await templates.list_templates(self.state, "mine"))[0]["id"], created["id"])
        updated = await templates.update_template(
            self.state, created["id"], {"name": "Renamed", "expectedVersion": created["version"]}
        )
        self.assertEqual(updated["name"], "Renamed")
        with self.assertRaises(ServiceError):
            await templates.create_template(
                self.state, {"name": "renamed", "config": default_template_config("minimal")}
            )
        for operation in (
            templates.delete_template(self.state, builtins[0]["id"]),
            templates.update_template(self.state, builtins[0]["id"], {"name": "Changed"}),
        ):
            with self.assertRaises(ServiceError):
                await operation
        await templates.delete_template(self.state, created["id"])
        with self.assertRaises(ServiceError):
            await templates.get_template(self.state, created["id"])

    async def test_subscription_listing_batches_links_and_skips_unused_ciphertexts(self):
        from sqlalchemy import event

        for name in ("First", "Second", "Third"):
            await subscriptions.create_subscription(self.state, {"name": name, "nodes": [NODE]})
        statements, purposes = [], []
        decrypt = vault.StorageCipher.decrypt

        def traced_decrypt(cipher, value):
            purposes.append(cipher.prefix)
            return decrypt(cipher, value)

        def query(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        event.listen(self.db.engine.sync_engine, "before_cursor_execute", query)
        try:
            with patch.object(vault.StorageCipher, "decrypt", autospec=True, side_effect=traced_decrypt):
                rows = await subscriptions.list_subscriptions(self.state)
        finally:
            event.remove(self.db.engine.sync_engine, "before_cursor_execute", query)
        self.assertEqual(len(rows), 3)
        self.assertEqual(len(statements), 2)
        self.assertTrue(all(row["nodeCount"] == 1 for row in rows))
        self.assertNotIn(b"shion:v1:clash.urls:", purposes)
        self.assertNotIn(b"shion:v1:clash.failure_source_state:", purposes)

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

    async def test_subscription_local_refresh(self):
        created = await subscriptions.create_subscription(
            self.state,
            {
                "name": "Refresh",
                "config": {"template": "minimal", "sources": [{"id": "local", "type": "nodes", "content": LINK}]},
            },
        )
        refreshed = await subscriptions.refresh(self.state, created["id"])
        self.assertEqual(refreshed["subscriptionId"], created["id"])
        self.assertEqual(refreshed["nodeCount"], 1)
        self.assertEqual(refreshed["failedSourceCount"], 0)
        detail = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(detail["nodes"][0]["name"], "Tokyo")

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

    async def test_file_database_survives_reopen(self):
        directory_root = Path(__file__).resolve().parents[1] / "app/services/clash"
        with TemporaryDirectory(prefix=".clash-test-", dir=directory_root) as directory:
            db = Database(DatabaseConfig(path="clash.db"), directory)
            try:
                async with db.engine.begin() as connection:
                    for model in (ClashTemplate, ClashSubscription, SubscriptionLink, Setting):
                        table = model.__table__
                        assert isinstance(table, Table)
                        await connection.run_sync(table.create)
                saved = await subscriptions.create_subscription(ClashState(db), {"name": "Persisted", "nodes": [NODE]})
            finally:
                await db.close()
            reopened = Database(DatabaseConfig(path="clash.db"), directory)
            try:
                loaded = await subscriptions.get_subscription(ClashState(reopened), saved["id"])
                self.assertEqual(loaded["nodes"][0]["password"], "test-password")
                self.assertEqual(loaded["token"], saved["token"])
            finally:
                await reopened.close()

    async def test_router_contract_and_public_endpoint(self):
        from app.api.audit import audit_intent
        from app.api.exceptions import register_exception_handlers
        from app.api.v1.clash import router
        from app.api.v1.deps import require_admin
        from app.api.v1.links import router as public_router
        from app.services.identity.security import SecurityState

        app = FastAPI()
        register_exception_handlers(app)
        app.state.resources = SimpleNamespace(
            clash=self.state, database=self.db, subscription=None, security=SecurityState(self.db)
        )
        app.dependency_overrides[require_admin] = lambda: {"sub": "1", "user": {"username": "admin"}}
        app.dependency_overrides[audit_intent] = lambda: None
        app.include_router(router, prefix="/api/v1")
        app.include_router(public_router)
        with TestClient(app) as client:
            schema = client.get("/openapi.json").json()
            operations = [
                (path, method)
                for path, methods in schema["paths"].items()
                if path.startswith("/api/v1/clash/")
                for method in methods
                if method in {"get", "post", "patch", "put", "delete"}
            ]
            self.assertTrue(operations)
            self.assertNotIn("/api/v1/clash/rules/cn-candidates", schema["paths"])
            meta = client.get("/api/v1/clash/meta")
            self.assertEqual(meta.status_code, 200, meta.text)
            self.assertTrue(meta.json()["data"]["modules"])
            self.assertEqual(
                [item["prefix"] for item in meta.json()["data"]["cdnPresets"]],
                [
                    "https://gh-proxy.org/",
                    "https://ghfast.top/",
                    "https://v4.gh-proxy.org/",
                    "https://v6.gh-proxy.org/",
                    "https://cdn.gh-proxy.org/",
                ],
            )
            self.assertEqual(set(meta.json()), {"data"})
            parsed = client.post("/api/v1/clash/parse", json={"content": LINK})
            self.assertEqual(parsed.status_code, 200, parsed.text)
            self.assertEqual(parsed.json()["data"]["totalParsed"], 1)
            created = client.post("/api/v1/clash/subscriptions", json={"name": "Router", "nodes": [NODE]})
            self.assertEqual(created.status_code, 201, created.text)
            saved = created.json()["data"]
            detail = client.get("/api/v1/clash/subscriptions/" + saved["id"])
            self.assertEqual(detail.status_code, 200, detail.text)
            public = client.get(saved["path"])
            self.assertEqual(public.status_code, 200, public.text)
            self.assertTrue(yaml.safe_load(public.text)["proxies"])
            head = client.head(saved["path"])
            self.assertEqual(head.status_code, 200)
            self.assertEqual(head.content, b"")
            self.assertEqual(head.headers["cache-control"], "no-store")
            for suffix, body in (
                ("import", {"config": {"sources": [{"id": "one", "type": "nodes", "content": LINK}]}, "nodes": []}),
                ("preview", {"config": {"template": "minimal"}, "nodes": [NODE]}),
                ("rules", {"config": {"template": "minimal"}}),
                ("listener-ports", {"config": {"mixedPort": 7890}}),
                ("apply-template", {"config": {}, "templateId": "builtin-minimal"}),
                ("my-inbounds/export", {"keys": ["one"]}),
            ):
                response = client.post("/api/v1/clash/editor/" + suffix, json=body)
                self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(client.get("/api/v1/clash/editor/my-inbounds").json()["data"]["items"], [])
            config = default_template_config("minimal")
            self.assertEqual(client.post("/api/v1/clash/templates/validate", json={"config": config}).status_code, 200)
            template = client.post("/api/v1/clash/templates", json={"name": "Router template", "config": config})
            self.assertEqual(template.status_code, 201, template.text)
            tid = template.json()["data"]["id"]
            self.assertEqual(client.get("/api/v1/clash/templates?tab=mine").status_code, 200)
            self.assertEqual(client.get("/api/v1/clash/templates/" + tid).status_code, 200)
            self.assertEqual(
                client.patch(
                    "/api/v1/clash/templates/" + tid,
                    json={"description": "updated", "expectedVersion": template.json()["data"]["version"]},
                ).status_code,
                200,
            )
            self.assertEqual(
                client.patch(
                    "/api/v1/clash/templates/" + tid, json={"description": "old", "expectedVersion": 1}
                ).status_code,
                409,
            )
            self.assertEqual(
                client.patch("/api/v1/clash/templates/" + tid, json={"description": "old"}).status_code, 422
            )
            self.assertEqual(client.delete("/api/v1/clash/templates/" + tid).status_code, 200)
            source_result = {"ok": True, "parsedNodes": [NODE], "parseErrors": [], "headers": {}}
            with patch.object(editor_api, "import_source", AsyncMock(return_value=source_result)):
                imported = client.post(
                    "/api/v1/clash/source-import", json={"url": "https://subscription.example.com/nodes"}
                )
                self.assertEqual(imported.status_code, 200, imported.text)
                self.assertEqual(imported.json()["data"]["parseResult"]["totalParsed"], 1)
            search_result = {
                "items": [],
                "keyword": "test",
                "page": 1,
                "size": 20,
                "totalMatched": 0,
                "totalRules": 0,
                "source": "remote",
            }
            with patch.object(self.state.rules, "search", AsyncMock(return_value=search_result)):
                searched = client.get("/api/v1/clash/rules/search?keyword=test")
                self.assertEqual(searched.status_code, 200, searched.text)
                self.assertEqual(searched.json()["data"]["source"], "remote")
            with patch.object(
                editor_api, "fetch_rule_content", AsyncMock(return_value="payload:\n  - '+.example.com'\n")
            ):
                detected = client.post(
                    "/api/v1/clash/rules/detect", json={"url": "https://rules.example.com/domains.yaml"}
                )
                self.assertEqual(detected.status_code, 200, detected.text)
                self.assertEqual(detected.json()["data"]["format"], "yaml")
            sid = saved["id"]
            updated = client.patch(
                "/api/v1/clash/subscriptions/" + sid,
                json={
                    "name": "Updated router",
                    "cdn": {"enabled": True, "baseUrl": "https://v6.gh-proxy.org", "directDownload": True},
                    "expectedVersion": saved["version"],
                },
            )
            self.assertEqual(updated.status_code, 200, updated.text)
            self.assertEqual(updated.json()["data"]["version"], saved["version"] + 1)
            self.assertEqual(
                updated.json()["data"]["cdn"],
                {"enabled": True, "baseUrl": "https://v6.gh-proxy.org/", "directDownload": True},
            )
            proxied = client.get(saved["path"])
            self.assertEqual(proxied.status_code, 200, proxied.text)
            proxied_yaml = yaml.safe_load(proxied.text)
            self.assertTrue(
                all(
                    provider["url"].startswith("https://v6.gh-proxy.org/https://github.com/")
                    and provider.get("proxy") == "DIRECT"
                    for provider in proxied_yaml["rule-providers"].values()
                )
            )
            self.assertEqual(
                client.patch(
                    "/api/v1/clash/subscriptions/" + sid, json={"name": "old", "expectedVersion": saved["version"]}
                ).status_code,
                409,
            )
            self.assertEqual(client.patch("/api/v1/clash/subscriptions/" + sid, json={"name": "old"}).status_code, 422)
            refreshed = client.post("/api/v1/clash/subscriptions/" + sid + "/refresh")
            self.assertEqual(refreshed.status_code, 200, refreshed.text)
            reset = client.post("/api/v1/clash/subscriptions/" + sid + "/reset-link", json={"token": saved["token"]})
            self.assertEqual(reset.status_code, 200, reset.text)
            self.assertEqual(client.get(saved["path"]).status_code, 404)
            self.assertEqual(client.get("/api/v1/clash/subscriptions").status_code, 200)
            self.assertEqual(client.delete("/api/v1/clash/subscriptions/" + sid).status_code, 200)
            invalid = client.post("/api/v1/clash/parse", json={"content": 1})
            self.assertEqual(invalid.status_code, 422)
            denied = client.post(
                "/api/v1/clash/parse",
                content=b" " * (16 * 1024 * 1024 + 1),
                headers={"content-type": "application/json", "content-length": str(16 * 1024 * 1024 + 1)},
            )
            self.assertEqual(denied.status_code, 413)
            original_timeout = asyncio.timeout

            async def slow_import(*args, **kwargs):
                await asyncio.sleep(0.1)
                raise AssertionError("request timeout should cancel the import")

            with (
                patch.object(asyncio, "timeout", lambda delay: original_timeout(0.01 if delay == 170 else delay)),
                patch.object(editor_api, "editor_import", slow_import),
            ):
                timed_out = client.post("/api/v1/clash/editor/import", json={"config": {}, "nodes": []})
                self.assertEqual(timed_out.status_code, 504, timed_out.text)

    async def test_settings_and_optional_providers(self):
        self.assertFalse((await settings.source_settings(self.db)).allowUnsafeSubscriptionSources)
        await settings.update_source_settings(self.db, SourceSecuritySettings(allowUnsafeSubscriptionSources=True))
        self.assertTrue((await settings.source_settings(self.db)).allowUnsafeSubscriptionSources)
        self.assertEqual(await self.state.origin(), "")
        self.assertEqual((await self.state.my_inbounds("1"))["items"], [])
        self.assertEqual(await self.state.export_my_inbounds("1", ["key"]), [])
        provider = Mock()
        provider.list_inbounds = AsyncMock(return_value={"items": [{"key": "one"}], "warnings": []})
        provider.export_inbounds = AsyncMock(return_value=[{"key": "one", "content": LINK}])
        origin = AsyncMock(return_value="https://portal.example.com/")
        state = ClashState(self.db, my_inbounds_provider=provider, origin_provider=origin)
        self.assertEqual(await state.origin(), "https://portal.example.com")
        self.assertEqual((await state.my_inbounds("2"))["items"][0]["key"], "one")
        self.assertEqual((await state.export_my_inbounds("2", ["one"]))[0]["content"], LINK)
        provider.list_inbounds.assert_awaited_once_with("2")
        provider.export_inbounds.assert_awaited_once_with("2", ["one"])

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

    async def test_dirty_traffic_does_not_block_listing_delivery_or_repair(self):
        created = await subscriptions.create_subscription(self.state, {"name": "dirty", "nodes": [NODE]})
        async with self.db.session(write=True) as session:
            row = await session.get(ClashSubscription, created["id"])
            assert row is not None
            row.subscription_info = {"total": 10**309, "download": 15}
            row.config = {
                "sources": [
                    {"id": "source", "type": "nodes", "content": LINK, "subscriptionUserInfo": {"total": 10**309}}
                ]
            }
        self.assertEqual((await subscriptions.list_subscriptions(self.state))[0]["subscriptionInfo"], {"download": 15})
        result = await subscriptions.generate_public_yaml(self.state, created["id"], created["token"])
        assert result is not None
        self.assertEqual(result[1]["subscription-userinfo"], "download=15")
        await subscriptions.refresh(self.state, created["id"])
        self.assertEqual((await subscriptions.get_subscription(self.state, created["id"]))["subscriptionInfo"], {})

    async def test_scan_isolates_bad_config_but_propagates_cancellation(self):
        ids = []
        for name in ("bad", "good"):
            created = await subscriptions.create_subscription(
                self.state, {"name": name, "nodes": [NODE], "autoUpdateInterval": 360}
            )
            ids.append(created["id"])
            async with self.db.session(write=True) as session:
                row = await session.get(ClashSubscription, created["id"])
                assert row is not None
                row.created_at = "2020-01-01T00:00:00.000Z"
                if name == "bad":
                    row.config = {"dnsYaml": "dns: ["}
        with (
            patch.object(self.state.repository, "auto_update_ids", AsyncMock(return_value=ids)),
            patch.object(auto_update, "record_intent", AsyncMock(return_value="7000")),
            patch.object(auto_update, "complete", AsyncMock()),
            self.assertRaises(TaskFailure),
        ):
            await auto_update.scan(self.state)
        good = await subscriptions.get_subscription(self.state, ids[1])
        self.assertIsNotNone(good["lastUpdatedAt"])
        with (
            patch.object(auto_update, "_auto_update", AsyncMock(side_effect=asyncio.CancelledError)),
            self.assertRaises(asyncio.CancelledError),
        ):
            await auto_update.scan(self.state)

    async def test_auto_update_persists_attempt_and_failure_without_replacing_nodes(self):
        created = await subscriptions.create_subscription(
            self.state,
            {
                "name": "Scheduled",
                "nodes": [NODE],
                "autoUpdateInterval": 360,
                "config": {
                    "sources": [{"id": "remote", "type": "url", "content": "https://subscription.example.com/nodes"}]
                },
            },
        )
        async with self.db.session(write=True) as session:
            row = await session.get(ClashSubscription, created["id"])
            assert row is not None
            row.created_at = "2020-01-01T00:00:00.000Z"
        failure = {
            "ok": False,
            "nodes": [],
            "error": "offline",
            "errorInfo": {"category": "network", "message": "offline", "suggestedActions": []},
            "responseStatus": 403,
        }
        with (
            patch.object(subscriptions, "_fetch_source_nodes", AsyncMock(return_value=failure)),
            patch.object(auto_update, "record_intent", AsyncMock(return_value="7000")) as intent,
            patch.object(auto_update, "complete", AsyncMock()) as complete,
        ):
            outcome = await auto_update._auto_update(self.state, created["id"])
            self.assertEqual(outcome, "failed")
            intent.assert_awaited_once()
            complete.assert_awaited_once()
            self.assertIsNone(await auto_update._auto_update(self.state, created["id"]))
            intent.assert_awaited_once()
        detail = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(detail["nodes"][0]["password"], "test-password")
        self.assertIsNotNone(detail["autoUpdateState"]["lastAttemptedAt"])
        self.assertEqual(detail["autoUpdateState"]["externalFailureCount"], 1)

    async def test_subscription_cdn_rewrites_github_urls_dynamically_on_delivery_only(self):
        prefix = "https://cdn.gh-proxy.org/"
        raw_ui = "https://github.com/MetaCubeX/metacubexd/archive/refs/heads/gh-pages.zip"
        raw_asn = "https://github.com/xishang0128/geoip/releases/download/latest/GeoLite2-ASN.mmdb"
        raw_jsdelivr = "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat"
        raw_custom_rule = "https://raw.githubusercontent.com/example/rules/main/custom.yaml"
        already_proxied = "https://gh-proxy.org/https://raw.githubusercontent.com/example/rules/main/proxied.yaml"
        raw_gh_provider = "https://raw.githubusercontent.com/example/subs/main/nodes.yaml"
        raw_direct_provider = "https://sub.example.com/feed.yaml"
        dns_yaml = (
            f"mixed-port: 7897\nexternal-ui-url: {raw_ui}\ngeox-url:\n  geoip: {raw_jsdelivr}\n  asn: {raw_asn}\n"
        )
        created = await subscriptions.create_subscription(
            self.state,
            {
                "name": "CDN Sub",
                "nodes": [NODE],
                "config": {
                    "template": "minimal",
                    "dnsYaml": dns_yaml,
                    "customRuleSets": [
                        {
                            "id": "custom_gh",
                            "name": "Custom GH",
                            "behavior": "domain",
                            "format": "yaml",
                            "path": raw_custom_rule,
                            "target": "DIRECT",
                        },
                        {
                            "id": "custom_proxied",
                            "name": "Already Proxied",
                            "behavior": "domain",
                            "format": "yaml",
                            "path": already_proxied,
                            "target": "DIRECT",
                        },
                    ],
                    "sources": [
                        {
                            "id": "src_gh",
                            "type": "url",
                            "content": raw_gh_provider,
                            "useProxyProviders": True,
                            "providerFileName": "gh_provider",
                        },
                        {
                            "id": "src_other",
                            "type": "url",
                            "content": raw_direct_provider,
                            "useProxyProviders": True,
                            "providerFileName": "other_provider",
                        },
                    ],
                    "cdn": {"enabled": True, "baseUrl": "https://cdn.gh-proxy.org", "directDownload": True},
                },
            },
        )
        self.assertEqual(created["cdn"], {"enabled": True, "baseUrl": prefix, "directDownload": True})

        # Storage keeps original GitHub URLs untouched.
        detail = await subscriptions.get_subscription(self.state, created["id"])
        self.assertEqual(detail["config"]["cdn"], {"enabled": True, "baseUrl": prefix, "directDownload": True})
        self.assertIn(f"external-ui-url: {raw_ui}", detail["config"]["dnsYaml"])
        self.assertEqual(detail["config"]["customRuleSets"][0]["path"], raw_custom_rule)
        self.assertEqual(detail["config"]["sources"][0]["content"], raw_gh_provider)

        # Preview directly reflects CDN prefix and rule-providers proxy: DIRECT (WYSIWYG with delivered YAML).
        preview_data = editor.preview(detail["config"], detail["nodes"])
        preview_clash = yaml.safe_load(preview_data["yaml"])
        self.assertEqual(preview_clash["external-ui-url"], prefix + raw_ui)
        self.assertEqual(preview_clash["geox-url"]["asn"], prefix + raw_asn)
        self.assertEqual(preview_clash["geox-url"]["geoip"], raw_jsdelivr)
        self.assertEqual(preview_clash["rule-providers"]["custom_gh"]["url"], prefix + raw_custom_rule)
        self.assertEqual(preview_clash["rule-providers"]["custom_proxied"]["url"], already_proxied)
        self.assertEqual(preview_clash["proxy-providers"]["gh_provider"]["url"], prefix + raw_gh_provider)
        self.assertEqual(preview_clash["proxy-providers"]["other_provider"]["url"], raw_direct_provider)
        for name, provider in preview_clash["rule-providers"].items():
            self.assertEqual(provider.get("proxy"), "DIRECT", name)
            if name not in ("custom_gh", "custom_proxied"):
                self.assertTrue(provider["url"].startswith(prefix + "https://github.com/"), name)

        # Template export omits CDN; applying a template preserves existing CDN setting.
        exported_tpl = editor.config_to_template(detail["config"])
        self.assertNotIn("cdn", exported_tpl)
        reapplied = editor.apply_template(detail["config"], exported_tpl)
        self.assertEqual(reapplied["cdn"], {"enabled": True, "baseUrl": prefix, "directDownload": True})

        # Public config fetch dynamically prefixes all GitHub download URLs and adds proxy: DIRECT to rule-providers.
        delivered = await subscriptions.generate_public_yaml(self.state, created["id"], created["token"])
        self.assertIsNotNone(delivered)
        assert delivered is not None
        delivered_yaml, _ = delivered
        delivered_clash = yaml.safe_load(delivered_yaml)
        self.assertEqual(delivered_clash["external-ui-url"], prefix + raw_ui)
        self.assertEqual(delivered_clash["geox-url"]["asn"], prefix + raw_asn)
        self.assertEqual(delivered_clash["geox-url"]["geoip"], raw_jsdelivr)
        self.assertEqual(delivered_clash["rule-providers"]["custom_gh"]["url"], prefix + raw_custom_rule)
        self.assertEqual(delivered_clash["rule-providers"]["custom_proxied"]["url"], already_proxied)
        for name, provider in delivered_clash["rule-providers"].items():
            self.assertEqual(provider.get("proxy"), "DIRECT", name)
        builtin_providers = {
            name: provider
            for name, provider in delivered_clash["rule-providers"].items()
            if name not in ("custom_gh", "custom_proxied")
        }
        self.assertTrue(builtin_providers)
        for name, provider in builtin_providers.items():
            self.assertTrue(provider["url"].startswith(prefix + "https://github.com/"), name)
        self.assertEqual(delivered_clash["proxy-providers"]["gh_provider"]["url"], prefix + raw_gh_provider)
        self.assertEqual(delivered_clash["proxy-providers"]["other_provider"]["url"], raw_direct_provider)
        self.assertEqual(
            delivered_clash["proxy-providers"]["gh_provider"]["health-check"]["url"],
            "https://www.gstatic.com/generate_204",
        )
        self.assertEqual(delivered_clash["proxies"][0]["server"], NODE["server"])

        # Disabling CDN prefix while keeping directDownload=True keeps raw URLs and still adds proxy: DIRECT.
        direct_only = await subscriptions.update_subscription(
            self.state,
            created["id"],
            {
                "expectedVersion": created["version"],
                "cdn": {"enabled": False, "baseUrl": prefix, "directDownload": True},
            },
        )
        self.assertEqual(direct_only["cdn"], {"enabled": False, "baseUrl": prefix, "directDownload": True})
        direct_only_yaml = await subscriptions.generate_public_yaml(self.state, created["id"], created["token"])
        assert direct_only_yaml is not None
        direct_only_clash = yaml.safe_load(direct_only_yaml[0])
        self.assertEqual(direct_only_clash["external-ui-url"], raw_ui)
        self.assertEqual(direct_only_clash["rule-providers"]["custom_gh"]["url"], raw_custom_rule)
        self.assertTrue(all(p.get("proxy") == "DIRECT" for p in direct_only_clash["rule-providers"].values()))

        # Disabling both removes proxy: DIRECT and reverts delivery to raw URLs.
        updated = await subscriptions.update_subscription(
            self.state,
            created["id"],
            {
                "expectedVersion": direct_only["version"],
                "cdn": {"enabled": False, "baseUrl": prefix, "directDownload": False},
            },
        )
        self.assertEqual(updated["cdn"], {"enabled": False, "baseUrl": prefix, "directDownload": False})
        direct = await subscriptions.generate_public_yaml(self.state, created["id"], created["token"])
        assert direct is not None
        direct_clash = yaml.safe_load(direct[0])
        self.assertEqual(direct_clash["external-ui-url"], raw_ui)
        self.assertEqual(direct_clash["rule-providers"]["custom_gh"]["url"], raw_custom_rule)
        self.assertEqual(direct_clash["proxy-providers"]["gh_provider"]["url"], raw_gh_provider)
        self.assertTrue(all("proxy" not in p for p in direct_clash["rule-providers"].values()))

        # Invalid CDN prefix values are rejected cleanly in both save and editor preview.
        for bad_cdn in (
            {"enabled": True, "baseUrl": ""},
            {"enabled": True, "baseUrl": "http://gh-proxy.org/"},
            {"enabled": True, "baseUrl": "https://gh-proxy.org/?q=1"},
            {"enabled": True, "baseUrl": "https://user:pass@gh-proxy.org/"},
            {"enabled": False, "baseUrl": "http://gh-proxy.org/", "directDownload": True},
        ):
            with self.subTest(bad_cdn=bad_cdn):
                with self.assertRaises(ServiceError):
                    await subscriptions.update_subscription(
                        self.state,
                        created["id"],
                        {"expectedVersion": updated["version"], "cdn": bad_cdn},
                    )
                bad_preview = editor.preview({**detail["config"], "cdn": bad_cdn}, detail["nodes"])
                self.assertEqual(bad_preview["yaml"], "")
                self.assertTrue(bad_preview["error"])

        # apply_github_cdn only adds proxy: DIRECT to http rule-providers and only rewrites known asset keys.
        from app.services.clash.builder.generator import apply_github_cdn

        non_http_and_custom = apply_github_cdn(
            {
                "rule-providers": {
                    "remote": {"type": "http", "url": raw_custom_rule},
                    "local": {"type": "file", "path": "./local.yaml"},
                    "inline_set": {"type": "inline", "payload": ["DOMAIN,example.com"]},
                },
                "custom-note": "https://github.com/example/repo",
                "geox-url": {"asn": raw_asn},
                "external-ui-url": raw_ui,
            },
            {"enabled": True, "baseUrl": prefix, "directDownload": True},
        )
        self.assertEqual(non_http_and_custom["rule-providers"]["remote"]["proxy"], "DIRECT")
        self.assertEqual(non_http_and_custom["rule-providers"]["remote"]["url"], prefix + raw_custom_rule)
        self.assertNotIn("proxy", non_http_and_custom["rule-providers"]["local"])
        self.assertNotIn("proxy", non_http_and_custom["rule-providers"]["inline_set"])
        self.assertEqual(non_http_and_custom["custom-note"], "https://github.com/example/repo")
        self.assertEqual(non_http_and_custom["geox-url"]["asn"], prefix + raw_asn)
        self.assertEqual(non_http_and_custom["external-ui-url"], prefix + raw_ui)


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
