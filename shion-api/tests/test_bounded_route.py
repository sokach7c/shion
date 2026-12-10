"""HTTP request bounds run before audit parsing and preserve public timeout codes."""

import asyncio
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import APIRouter, FastAPI, Request

from app.api import audit
from app.api.exceptions import register_exception_handlers
from app.api.v1 import clash, deps
from app.services.identity.security import PUBLIC_HEADERS


class BoundedRouteTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")
        )

    async def test_stream_limit_precedes_audit_and_accepts_exact_limit(self):
        router = APIRouter(route_class=audit.bounded_audited_route(max_body_bytes=8))

        @router.post("/bounded")
        async def endpoint(request: Request):
            return {"body": (await request.body()).decode()}

        intent = AsyncMock()

        # Explicit callable signature prevents FastAPI treating mock args as query fields.
        async def record():
            await intent()

        self.app.dependency_overrides[audit.audit_intent] = record
        self.app.include_router(router)

        async def content():
            yield b"12345"
            yield b"6789"

        response = await self.client.post("/bounded", content=content())
        self.assertEqual(response.status_code, 413)
        intent.assert_not_awaited()
        response = await self.client.post("/bounded", content=b"12345678")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"body": "12345678"})
        intent.assert_awaited_once()

    async def test_timeout_covers_slow_upload_with_public_headers(self):
        router = APIRouter(route_class=audit.bounded_audited_route(timeout_seconds=0.01, timeout_code="test_timeout"))

        @router.post("/bounded")
        async def endpoint():
            return {}

        self.app.include_router(router)

        async def content():
            yield b"first"
            await asyncio.Event().wait()

        response = await self.client.post("/bounded", content=content())
        self.assertEqual(response.status_code, 504)
        self.assertEqual(response.json()["error_code"], "test_timeout")
        for key, value in PUBLIC_HEADERS.items():
            self.assertEqual(response.headers[key], value)

    async def test_clash_route_has_body_limit_and_recursion_guard(self):
        self.app.include_router(clash.router)
        self.app.dependency_overrides[deps.require_admin] = lambda: None
        self.app.dependency_overrides[deps.clash_state] = lambda: None
        with patch.object(audit, "record_intent") as intent:
            response = await self.client.post("/clash/parse", content=b"x" * (16 * 1024 * 1024 + 1))
        self.assertEqual(response.status_code, 413)
        intent.assert_not_awaited()
        self.app.dependency_overrides[audit.audit_intent] = lambda: None
        with patch.object(clash, "parse_subscription", side_effect=RecursionError):
            response = await self.client.post("/clash/parse", json={"content": "test"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("配置嵌套过深", response.text)
