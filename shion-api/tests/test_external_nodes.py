"""External node API: authorization, audit and payload validation."""

import json
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI, Request

from app.api import audit
from app.api.exceptions import register_exception_handlers
from app.api.v1 import (
    deps,
    external_nodes,
)
from app.common.errors import Unauthorized


class ExternalNodeTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(external_nodes.router, prefix="/api/v1")
        self.app.dependency_overrides[deps.external_nodes_state] = lambda: None
        self.app.dependency_overrides[deps.clash_state] = lambda: None
        self.events = []

        async def authorized(request: Request):
            self.events.append("auth")
            request.state.authenticated_claims = {"sub": "1", "user": {"username": "admin"}}

        self.app.dependency_overrides[deps.require_admin] = authorized

        async def intent(*args, **kwargs):
            self.events.append("intent")
            return "99"

        self.record = AsyncMock(side_effect=intent)
        self.complete = AsyncMock()
        self.enterContext(patch.object(audit, "get_database", return_value=None))
        self.enterContext(patch.object(audit, "record_intent", self.record))
        self.enterContext(patch.object(audit, "complete", self.complete))
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")
        )

    async def test_unauthorized_requests_never_write_audit_or_mutate(self):
        async def deny():
            raise Unauthorized("需要登录")

        self.app.dependency_overrides[deps.require_admin] = deny
        with patch.object(external_nodes._nodes_service, "remove") as remove:
            for method, path in (("POST", "/import"), ("PATCH", "/1"), ("DELETE", "")):
                response = await self.client.request(method, "/api/v1/external-nodes" + path, json={"ids": ["1"]})
                self.assertEqual(response.status_code, 401)
        remove.assert_not_called()
        self.record.assert_not_awaited()
        self.complete.assert_not_awaited()

    async def test_parse_singbox_deduplicates_without_writing_audit(self):
        node = {"type": "trojan", "tag": "Tokyo", "server": "example.com", "server_port": 443, "password": "test"}
        response = await self.client.post(
            "/api/v1/external-nodes/parse",
            json={"content": json.dumps({"outbounds": [node, {**node, "tag": "Duplicate"}]})},
        )
        self.assertEqual(response.status_code, 200, response.text)
        parsed = response.json()["data"]
        self.assertEqual(parsed["totalParsed"], 1)
        self.assertEqual(parsed["totalFailed"], 0)
        self.assertEqual(parsed["nodes"][0]["name"], "Tokyo")
        self.assertEqual(self.events, ["auth"])
        self.record.assert_not_awaited()

    async def test_source_import_uses_shared_service_and_preserves_envelope(self):
        result = {
            "ok": True,
            "parsedNodes": [{"name": "Tokyo", "type": "trojan", "server": "example.com", "port": 443}],
            "parseErrors": [],
            "headers": {"subscription-userinfo": "total=1024"},
        }
        with patch.object(external_nodes.editor_api, "import_source", return_value=result) as source:
            response = await self.client.post(
                "/api/v1/external-nodes/source-import", json={"url": "https://example.com/sub"}
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["data"]["headers"], result["headers"])
        self.assertEqual(response.json()["data"]["parseResult"]["totalParsed"], 1)
        source.assert_awaited_once_with(None, "https://example.com/sub", None, None, None)
        self.record.assert_not_awaited()

    async def test_parse_and_source_import_require_admin(self):
        async def deny():
            raise Unauthorized("需要登录")

        self.app.dependency_overrides[deps.require_admin] = deny
        with patch.object(external_nodes.editor_api, "import_source") as source:
            for path, payload in (
                ("parse", {"content": "trojan://test@example.com:443#test"}),
                ("source-import", {"url": "https://example.com/sub"}),
            ):
                response = await self.client.post("/api/v1/external-nodes/" + path, json=payload)
                self.assertEqual(response.status_code, 401)
        source.assert_not_awaited()

    async def test_authorization_and_audit_precede_business(self):
        async def remove(*args):
            self.events.append("mutation")

        with patch.object(external_nodes._nodes_service, "remove", side_effect=remove):
            response = await self.client.request("DELETE", "/api/v1/external-nodes", json={"ids": ["1"]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.events, ["auth", "intent", "mutation"])
        self.record.assert_awaited_once()
        self.complete.assert_awaited_once()
        self.assertEqual(self.record.call_args.kwargs["actor_id"], "1")
        self.assertEqual(self.complete.call_args.args[2], "succeeded")

    async def test_invalid_bodies_never_mutate_nodes(self):
        for data in (b"{invalid", b'{"ids":[]}'):
            with self.subTest(data=data), patch.object(external_nodes._nodes_service, "remove") as remove:
                response = await self.client.request(
                    "DELETE", "/api/v1/external-nodes", content=data, headers={"content-type": "application/json"}
                )
                self.assertEqual(response.status_code, 422, response.text)
                remove.assert_not_called()

    def test_openapi_preserves_body_contracts(self):
        paths = self.app.openapi()["paths"]
        for path, method, field in (
            ("/import", "post", "items"),
            ("/{node_id}", "patch", "config"),
            ("", "delete", "ids"),
        ):
            body = paths["/api/v1/external-nodes" + path][method]["requestBody"]
            self.assertTrue(body["required"])
            ref = body["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
            self.assertIn(field, self.app.openapi()["components"]["schemas"][ref]["properties"])
