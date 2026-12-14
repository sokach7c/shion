"""HTTP contracts: route auth order, body limits, envelopes, frozen routes, headers."""

import asyncio
import subprocess
import sys
from pathlib import Path
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import Mock, patch

import httpx
from fastapi import FastAPI, Request
from fastapi.routing import APIRoute

from app import main
from app.api import audit
from app.api.session import require_same_origin
from app.api.v1 import clients as clients_api
from app.api.v1 import (
    deps,
    infrastructure,
    system_settings,
)
from app.schemas.config import AppConfig
from app.schemas.xray_resources import ResourceChoices
from app.services.fleet.transport import (
    AgentResponseError,
    MigrationRejected,
    StreamState,
    TransportState,
)
from app.services.identity.audit import ACTIONS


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
        public = {"/auth/login", "/auth/login-options", "/setup/status", "/setup/initialize", "/setup/restore"}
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
                if route.path in {"/auth/login", "/setup/initialize", "/setup/restore"}:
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
        self.assertGreater(audited_count, 200)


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


class ContractTests(TestCase):
    def test_console_openapi_declares_response_models_and_tags(self):
        config = AppConfig.model_validate({"auth": {"secret_key": "offline-contract-root-" * 4}})
        with patch.object(main, "setup_logger"), patch.object(main, "configure"), patch.object(main, "mount_frontend"):
            schema = main.create_app(config).openapi()
        operations = [
            (path, method, value)
            for path, methods in schema["paths"].items()
            for method, value in methods.items()
            if method in {"get", "post", "put", "patch", "delete"}
        ]
        self.assertTrue(operations)
        for path, method, operation in operations:
            binary = (
                path.endswith("/download/{kind}")
                or path.endswith("/download")
                or "/fake-sites/covers/" in path
                or "/fake-site-download/" in path
            )
            if not path.startswith("/api/v1/") or "/remote/" in path or binary:
                continue
            with self.subTest(path=path, method=method):
                self.assertTrue(operation["tags"])
                status = next(key for key in operation["responses"] if key.startswith("2"))
                response = operation["responses"][status]["content"]["application/json"]["schema"]
                model = schema["components"]["schemas"][response["$ref"].split("/")[-1]]
                self.assertEqual(set(model["properties"]), {"data"})
                self.assertTrue(model["properties"]["data"].keys() - {"title"})

    def test_moved_routes_have_one_owner_and_authorization_before_audit(self):
        paths = {"/settings/storage", "/settings/notifications", "/settings/notifications/test"}
        moved = []
        for module in (clients_api, infrastructure, system_settings):
            for route in module.router.routes:
                if not isinstance(route, audit.AuditedRoute) or route.path not in paths:
                    continue
                self.assertIs(module, system_settings)
                calls = [dependency.call for dependency in route.dependant.dependencies]
                self.assertEqual(calls.count(audit.audit_intent), 1)
                self.assertLess(calls.index(deps.require_admin), calls.index(audit.audit_intent))
                moved.append((route.path, route.methods))
        self.assertEqual(len(moved), 5)

    def test_modules_import_in_isolation_and_in_either_order(self):
        for modules in (
            ["app.services.fleet.upgrades", "app.services.fleet.clients"],
            ["app.services.fleet.clients", "app.services.fleet.upgrades"],
            [
                "app.services.xray._commands",
                "app.services.xray._synchronization",
                "app.services.xray._observations",
                "app.services.xray._versions",
                "app.services.xray.service",
            ],
        ):
            with self.subTest(modules=modules):
                # Fresh interpreters catch import-order bugs hidden by pytest's module cache.
                result = subprocess.run(
                    [sys.executable, "-B", "-c", ";".join("import " + name for name in modules)],
                    cwd=Path(__file__).resolve().parents[1],
                    capture_output=True,
                    text=True,
                    timeout=20,
                )
                self.assertEqual(result.returncode, 0, result.stderr)


class SettingsAuditTests(IsolatedAsyncioTestCase):
    async def test_notification_test_keeps_audit_action_actor_and_success_status(self):
        app = FastAPI()
        app.include_router(system_settings.router, prefix="/api/v1")
        notifier = Mock()
        app.dependency_overrides[deps.notifications_state] = lambda: notifier
        order = []

        async def authorized(request: Request):
            order.append("auth")
            claims = {"sub": "1", "user": {"username": "admin"}}
            request.state.authenticated_claims = claims
            return claims

        async def record(*args, **kwargs):
            order.append("audit")
            return "99"

        async def send(*args):
            order.append("send")
            return {"message": "测试通知已发送"}

        app.dependency_overrides[deps.require_admin] = authorized
        with (
            patch.object(audit, "get_database", return_value=None),
            patch.object(audit, "record_intent", side_effect=record) as intent,
            patch.object(audit, "complete") as complete,
            patch.object(system_settings._system_notifications, "send_test", side_effect=send) as delivery,
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                response = await http.post("/api/v1/settings/notifications/test")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"], {"message": "测试通知已发送"})
        self.assertEqual(order, ["auth", "audit", "send"])
        self.assertEqual(intent.call_args.kwargs["action"], "settings.notifications.test.create")
        self.assertEqual(intent.call_args.kwargs["actor_id"], "1")
        delivery.assert_awaited_once_with(notifier)
        complete.assert_awaited_once_with(None, "99", "succeeded", 200, actor=None)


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


class FrozenRoutes(TestCase):
    def test_frozen_paths_statuses_audit_and_response_schemas(self):
        config = AppConfig.model_validate({"auth": {"secret_key": "offline-contract-root-" * 4}})
        with patch.object(main, "setup_logger"), patch.object(main, "configure"), patch.object(main, "mount_frontend"):
            app = main.create_app(config)
        paths = app.openapi()["paths"]
        expected = {
            "/tools": {"get"},
            "/clients/{client_id}/tools/{tool_id}/inspect": {"get"},
            "/clients/{client_id}/tools/{tool_id}/run": {"post"},
            "/clients/{client_id}/tools/executions": {"get"},
            "/clients/{client_id}/tools/executions/{execution_id}": {"get"},
            "/clients/{client_id}/tools/executions/{execution_id}/cancel": {"post"},
            "/settings/cdn": {"get", "put"},
            "/settings/geodata": {"get", "put"},
            "/geodata/files": {"get"},
            "/geodata/sync": {"post"},
            "/geodata/location": {"get"},
            "/agent-releases": {"get"},
            "/settings/agent-releases": {"put"},
            "/agent-releases/check": {"post"},
            "/clients/{client_id}/logs/files": {"get"},
            "/clients/{client_id}/logs/files/cleanup": {"post"},
            "/clients/{client_id}/xray/resources/choices": {"post"},
            "/external-nodes/{node_id}": {"patch"},
        }
        for path, methods in expected.items():
            self.assertEqual(set(paths["/api/v1" + path]), methods, path)
        for path in (
            "/remote/traffic",
            "/remote/speed",
            "/settings/geodata/settings",
            "/settings/geodata/sync",
            "/settings/geodata/location",
            "/settings/agent-updates",
            "/clients/{client_id}/xray/resources",
            "/clients/{client_id}/xray/versions/{version}/restore",
            "/clients/{client_id}/xray/publications/reconcile",
        ):
            self.assertNotIn("/api/v1" + path, paths)
        self.assertIn("201", paths["/api/v1/clients/{client_id}/xray/versions"]["post"]["responses"])
        self.assertIn("202", paths["/api/v1/geodata/sync"]["post"]["responses"])
        self.assertEqual(ACTIONS["POST", "/clients/{client_id}/logs/files/cleanup"], "clients.logs.files.create")
        self.assertEqual(ACTIONS["PUT", "/settings/cdn"], "settings.cdn.update")
        self.assertEqual(ACTIONS["PUT", "/settings/geodata"], "settings.geodata.settings.update")
        self.assertEqual(ACTIONS["PUT", "/settings/agent-releases"], "settings.agent_updates.update")
        self.assertEqual(ACTIONS["POST", "/clients/{client_id}/tools/{tool_id}/run"], "clients.tools.run")
        self.assertEqual(
            ACTIONS["POST", "/clients/{client_id}/tools/executions/{execution_id}/cancel"], "clients.tools.cancel"
        )
        for method, path in ACTIONS:
            self.assertIn(method.lower(), paths["/api/v1" + path])
        for route in mounted_routes(app.routes):
            if isinstance(route, APIRoute):
                self.assertNotIn("{item_id}", route.path)
        self.assertEqual(ResourceChoices.model_validate({}).configurations, [])

    def test_status_codes_replace_success_flag_and_migration_text_matching(self):
        self.assertEqual(TransportState.reply(200, {"valid": False}), {"valid": False})
        with self.assertRaises(AgentResponseError):
            TransportState.reply(409, {"code": "operation_conflict", "error": "safe error"})
        with self.assertRaises(MigrationRejected) as caught:
            TransportState.reply(
                409, {"code": "maintenance_busy", "error": "arbitrary translated message"}, migration=True
            )
        self.assertEqual(caught.exception.code, "maintenance_busy")
        stream = StreamState()
        stream.feed('data: {"type":"complete","message":"done"}\n')
        self.assertEqual(stream.finish(200), {"complete": True, "failed": False})
