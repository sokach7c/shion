"""HTTP authentication order, request size limits and response security headers."""

import asyncio
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import patch

import httpx
from fastapi import FastAPI, Request
from fastapi.routing import APIRoute

from app import main
from app.api import audit
from app.api.session import require_same_origin
from app.api.v1 import deps
from app.schemas.config import AppConfig


def mounted_routes(routes):
    """Expand lazy FastAPI 0.140 includes and regular Starlette mounts recursively."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        elif hasattr(route, "original_router"):
            yield from mounted_routes(route.original_router.routes)
        elif hasattr(route, "routes"):
            yield from mounted_routes(route.routes)


class RouteAuthorizationTests(TestCase):
    def test_every_audited_route_has_explicit_auth_dependencies(self):
        public = {"/auth/login", "/auth/login-options"}
        audited_count = 0
        config = AppConfig.model_validate({"auth": {"secret_key": "offline-contract-root-" * 4}})
        with patch.object(main, "setup_logger"), patch.object(main, "configure"), patch.object(main, "mount_frontend"):
            app = main.create_app(config)
        for route in mounted_routes(app.routes):
            if not isinstance(route, audit.AuditedRoute):
                continue
            audited_count += 1
            calls = [dep.call for dep in route.dependant.dependencies]
            self.assertEqual(calls.count(audit.audit_intent), 1)
            if route.path in public:
                if route.path == "/auth/login":
                    self.assertLess(calls.index(require_same_origin), calls.index(audit.audit_intent))
                continue
            if route.path == "/auth/logout":
                expected = deps.logout_claims
            elif route.path == "/auth/session":
                self.assertIn(deps.authenticate, calls)
                continue
            elif route.path.startswith("/my/subscription"):
                expected = deps.authenticate
            elif route.path.startswith("/profile"):
                expected = deps.require_profile
            elif route.path.startswith("/users"):
                expected = deps.require_users_manage
            else:
                expected = deps.require_admin
            self.assertLess(calls.index(expected), calls.index(audit.audit_intent), route.path)
        self.assertGreater(audited_count, 0)


class BodyLimitTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from app.api.body_limit import BodyLimitMiddleware

        self.reached = []
        app = FastAPI()

        @app.post("/echo")
        async def echo(request: Request):
            body = await request.body()
            self.reached.append(len(body))
            return {"size": len(body)}

        app.add_middleware(BodyLimitMiddleware, limit=10, timeout=0.05)
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        )

    async def test_bodies_within_limit_pass_through(self):
        response = await self.client.post("/echo", content=b"x" * 10)
        self.assertEqual(response.json(), {"size": 10})

    async def test_declared_and_streamed_oversize_are_rejected_before_the_handler(self):
        async def streamed():
            for _ in range(3):
                yield b"x" * 5

        for content in (b"x" * 11, streamed()):
            response = await self.client.post("/echo", content=content)
            self.assertEqual(response.status_code, 413, response.text)
            self.assertEqual(response.json()["error_code"], "payload_too_large")
        self.assertEqual(self.reached, [])

    async def test_slow_body_times_out(self):
        async def slow():
            await asyncio.Event().wait()
            yield b""

        response = await self.client.post("/echo", content=slow())
        self.assertEqual(response.status_code, 408)
        self.assertEqual(response.json()["error_code"], "payload_timeout")
        self.assertEqual(self.reached, [])


class ResponseHeaderTests(IsolatedAsyncioTestCase):
    async def test_main_middleware_keeps_headers_for_script_and_json(self):
        config = AppConfig.model_validate({"auth": {"secret_key": "offline-test-root-" * 4}})
        with patch.object(main, "setup_logger"), patch.object(main, "configure"), patch.object(main, "mount_frontend"):
            app = main.create_app(config)
        app.dependency_overrides[deps.origin] = lambda: "https://shion.example"
        # ASGITransport does not enter lifespan: no service startup or real DB.
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://shion.example") as http:
            for path in ("/api/v1/remote/agent.sh", "/_shion_health"):
                response = await http.get(path)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers.get_list("cache-control"), ["no-store"])
                self.assertEqual(response.headers.get_list("referrer-policy"), ["no-referrer"])
