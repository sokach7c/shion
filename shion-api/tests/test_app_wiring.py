"""Full application wiring with real resources."""

from __future__ import annotations

import glob
import os
import re
from pathlib import Path
from unittest.mock import patch

import httpx
from support import SQLiteCase

from app.core.version import controller_revision, controller_version
from app.lifecycle import build_resources, close_resources, start_resources
from app.main import create_app
from app.models.enums import UserRole
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.schemas.users import UserCreate, UserUpdate
from app.services.identity import users as users_service
from app.services.plans.authorization import PlansAuthorizationProvider
from app.services.subscription import portal as portal_auth
from app.services.system.settings import write_setting


def _literal_end(text: str, start: int) -> int:
    """Skip JS strings without confusing a nested template with its outer delimiter."""
    quote, pos = text[start], start + 1
    while pos < len(text):
        if text[pos] == "\\":
            pos += 2
        elif text[pos] == quote:
            return pos
        elif quote == "`" and text.startswith("${", pos):
            pos = _expression_end(text, pos + 2) + 1
        else:
            pos += 1
    raise AssertionError("Unterminated frontend URL literal")


def _expression_end(text: str, start: int) -> int:
    depth, pos = 1, start
    while pos < len(text):
        if text[pos] in "'\"`":
            pos = _literal_end(text, pos) + 1
            continue
        if text[pos] == "{":
            depth += 1
        elif text[pos] == "}":
            depth -= 1
            if not depth:
                return pos
        pos += 1
    raise AssertionError("Unterminated frontend URL expression")


def _extract_ui_calls(text: str, *, record_paths: list[str] | None = None) -> list[tuple[str, str]]:
    result: list[tuple[str, str]] = []
    for match in re.finditer(r"requestClient\s*\.\s*(get|post|put|patch|del|download|upload)\b", text):
        method = {"del": "DELETE", "download": "GET", "upload": "POST"}.get(match.group(1), match.group(1).upper())
        pos = match.end()
        if pos < len(text) and text[pos] == "<":
            depth = 1
            pos += 1
            while pos < len(text) and depth:
                if text[pos] == "<":
                    depth += 1
                elif text[pos] == ">":
                    depth -= 1
                pos += 1
        while text[pos].isspace():
            pos += 1
        assert text[pos] == "(", text[match.start() : pos + 30]
        pos += 1
        while text[pos].isspace():
            pos += 1
        if text[pos] in "'\"`":
            end = _literal_end(text, pos)
            result.append((method, text[pos + 1 : end]))
        elif re.match(r"path\s*,", text[pos:]):
            # listRecordsApi forwards its URL parameter; resolve its actual UI callers.
            assert "export function listRecordsApi<T>" in text and record_paths
            result.extend((method, path) for path in record_paths)
        else:
            # The Xray module also calls its local path(id) helper directly.
            helper = re.match(r"path\([^)]*\)", text[pos:])
            assert helper is not None, f"Unrecognized frontend URL argument: {text[pos : pos + 80]}"
            result.append((method, "${" + helper.group() + "}"))
    return result


def _expand_url(raw: str, *, has_xray_prefix: bool) -> list[str]:
    start = raw.find("${")
    if start < 0:
        return [raw]
    end = _expression_end(raw, start + 2)
    expression = raw[start + 2 : end]
    conditional = re.fullmatch(r"[\w.]+\s*\?\s*(.+)\s*:\s*(.+)", expression)
    if conditional:
        choices = []
        for branch in conditional.groups():
            branch = branch.strip()
            assert branch[0] in "'\"`" and _literal_end(branch, 0) == len(branch) - 1
            choices.extend(_expand_url(branch[1:-1], has_xray_prefix=has_xray_prefix))
    elif re.fullmatch(r"path\([^)]*\)", expression):
        assert has_xray_prefix, "Unknown URL helper"
        choices = ["/clients/{param}/xray"]
    else:
        assert re.fullmatch(r"(?:[\w.]+|encodeURIComponent\([\w.]+\))", expression), (
            f"Unrecognized frontend URL expression: {expression}"
        )
        choices = ["{param}"]
    return [
        raw[:start] + choice + suffix
        for choice in choices
        for suffix in _expand_url(raw[end + 1 :], has_xray_prefix=has_xray_prefix)
    ]


def _normalize_ui_paths(raw: str, *, has_xray_prefix: bool) -> list[str]:
    return [
        path if path.startswith("/api/v1") else "/api/v1" + path
        for candidate in _expand_url(raw, has_xray_prefix=has_xray_prefix)
        for path in [candidate.split("?")[0]]
    ]


class FullWiringTests(SQLiteCase):
    async def test_openapi_matches_all_ui_apis_with_zero_dead_or_untyped_routes(self):
        with patch("app.main.setup_logger"), patch("app.main.mount_frontend"):
            app = create_app(AppConfig(auth=AuthConfig(secret_key="database-test-secret-" * 4)))
        spec = app.openapi()
        api_routes: set[tuple[str, str]] = set()
        legacy_params: list[str] = []
        untyped: list[tuple[str, str]] = []
        for path, ops in spec["paths"].items():
            if "{item_id}" in path or "{id}" in path:
                legacy_params.append(path)
            norm = re.sub(r"\{[^}]+\}", "{param}", path)
            for method, op in ops.items():
                verb = method.upper()
                if verb not in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
                    continue
                api_routes.add((verb, norm))
                if (
                    path.startswith("/api/v1/")
                    and not path.startswith("/api/v1/remote/")
                    and not path.endswith("/download")
                    and "/download/" not in path
                    and "/covers/" not in path
                    and "/fake-site-download/" not in path
                    and path != "/api/v1/health"
                ):
                    r2 = [v for k, v in op.get("responses", {}).items() if k.startswith("2")]
                    if not any(
                        "$ref" in v.get("content", {}).get("application/json", {}).get("schema", {}) for v in r2
                    ):
                        untyped.append((verb, path))

        ui_apis_dir = Path(__file__).resolve().parents[2] / "shion-ui" / "src" / "apis"
        missing: list[tuple[str, str, str]] = []
        matched = 0
        # The generated OpenAPI types (schema.d.ts) declare paths but make no calls.
        files = sorted(f for f in glob.glob(os.path.join(ui_apis_dir, "*.ts")) if not f.endswith(".d.ts"))
        self.assertTrue(files)
        record_paths = [
            match.group(2)
            for source in ui_apis_dir.parent.rglob("*.tsx")
            for match in re.finditer(
                r"""listRecordsApi(?:<[^>]+>)?\(\s*(['"])(.*?)\1""", source.read_text(encoding="utf-8")
            )
        ]
        for file_path in files:
            name = os.path.basename(file_path)
            text = Path(file_path).read_text(encoding="utf-8")
            has_xray_prefix = "const path = (id: string) => `/clients/${id}/xray`" in text
            for verb, raw in _extract_ui_calls(text, record_paths=record_paths):
                for np in _normalize_ui_paths(raw, has_xray_prefix=has_xray_prefix):
                    if (verb, np) in api_routes:
                        matched += 1
                    else:
                        missing.append((name, verb, np))

        dead_routes = [
            ("POST", "/api/v1/monitoring/latest"),
            ("POST", "/api/v1/monitoring/raw"),
            ("GET", "/api/v1/plans/settings/xray-authorization"),
            ("PUT", "/api/v1/plans/settings/xray-authorization"),
            ("GET", "/api/v1/clash/rules/cn-candidates"),
            ("POST", "/api/v1/plans/assignments/{param}/subscription"),
        ]
        self.assertGreaterEqual(matched, 187)
        self.assertEqual(missing, [])
        self.assertEqual([d for d in dead_routes if d in api_routes], [])
        self.assertEqual(
            [route for route in api_routes if route[1].startswith("/api/v1/plans/assignments/{param}/subscription")],
            [],
        )
        self.assertEqual(legacy_params, [])
        self.assertEqual(untyped, [])

    async def test_wired_runtime_security_settings_portal_short_link_and_clash_routes(self):
        with patch.dict(os.environ, SHION_VERSION=" ", SHION_REVISION="unknown"):
            self.assertEqual((controller_version(), controller_revision()), ("dev", None))
        with patch.dict(os.environ, SHION_VERSION="<bad>", SHION_REVISION="bad/hash"):
            self.assertEqual((controller_version(), controller_revision()), ("dev", None))
        self.enterContext(patch.dict(os.environ, SHION_VERSION=" v2.34.567 ", SHION_REVISION=" ABCDEF123456 "))
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(data_dir=str(self.root / "data")),
        )
        resources = build_resources(config, self.db)
        self.assertIsInstance(resources.xray.authorization.provider, PlansAuthorizationProvider)
        await start_resources(resources)
        try:
            await write_setting(self.db, "system.access", AccessSetting(public_url="https://panel.example.com"))
            user = await users_service.create_user(
                self.db,
                UserCreate(
                    **{
                        "username": "portal_user",
                        "password": "Password123!",
                        "role": "user",
                        "enabled": True,
                        "nickname": "Portal",
                        "avatar": None,
                        "email": "",
                        "phone": "",
                    }
                ),
            )
            user = user.model_dump()
            await users_service.create_user(
                self.db,
                UserCreate(username="wiring_admin", password="Password123!", role=UserRole.ADMIN, enabled=True),
            )
            # Mount a tiny SPA fixture under the test's private API-local directory.
            # No frontend build or changes to the sibling UI project are required.
            workspace = self.root / "workspace"
            fake_static = workspace / "shion-api" / "app" / "api" / "static.py"
            spa = workspace / "shion-ui" / "dist" / "index.html"
            spa.parent.mkdir(parents=True)
            spa.write_text("<html>index</html>")
            (spa.parent / "portal").mkdir()
            (spa.parent / "portal/index.html").write_bytes(spa.read_bytes())
            with patch("app.api.static.__file__", str(fake_static)), patch("app.main.setup_logger"):
                app = create_app(config)
            app.state.resources = resources
            self.assertEqual(app.version, "2.34.567")
            # ASGITransport shares the test event loop and uses the resources already initialized above.
            client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://panel.example.com")
            self.addAsyncCleanup(client.aclose)
            client.headers["X-Shion-Request"] = "1"
            for path in ("/api/v1/auth/login-options", "/openapi.json", "/portal/", "/unknown-page"):
                public = await client.get(path)
                self.assertNotIn("2.34.567", public.text)
                self.assertNotIn("abcdef123456", public.text)
            login = await client.post(
                "/api/v1/auth/login", json={"username": "wiring_admin", "password": "Password123!"}
            )
            self.assertEqual(login.status_code, 200, login.text)
            self.assertEqual(login.json()["data"]["app_version"], "2.34.567")
            self.assertEqual(login.json()["data"]["app_revision"], "abcdef123456")
            client.headers["X-CSRF-Token"] = login.json()["data"]["csrf_token"]

            sec_resp = await client.put(
                "/api/v1/settings/security",
                json={
                    "login_enabled": True,
                    "login_ip_failures": 30,
                    "login_pair_failures": 5,
                    "login_account_failures": 10,
                    "external_enabled": True,
                    "external_ip_requests": 120,
                    "external_link_requests": 60,
                },
            )
            self.assertEqual(sec_resp.status_code, 200, sec_resp.text)
            self.assertEqual(sec_resp.json()["data"]["external_ip_requests"], 120)

            clash_set = await client.put("/api/v1/settings/clash", json={"allowUnsafeSubscriptionSources": False})
            self.assertEqual(clash_set.status_code, 200, clash_set.text)
            self.assertEqual((await client.get("/api/v1/settings/clash")).status_code, 200)

            sub_set = await client.put(
                "/api/v1/settings/user-subscription",
                json={"template": "standard", "link_minutes": 10, "node_name_template": "{client}"},
            )
            self.assertEqual(sub_set.status_code, 200, sub_set.text)
            preview = await client.post(
                "/api/v1/settings/user-subscription/node-name-preview", json={"node_name_template": "{client}"}
            )
            self.assertEqual(preview.status_code, 200, preview.text)

            portal_link = await client.post(f"/api/v1/users/{user['id']}/portal-link")
            self.assertEqual(portal_link.status_code, 200, portal_link.text)
            url = portal_link.json()["data"]["url"]
            self.assertIn("/portal/?token=pt1_", url)
            token = url.split("token=")[1]

            portal_enter = await client.get(f"/portal/?token={token}", follow_redirects=False)
            self.assertEqual(portal_enter.status_code, 303, portal_enter.text)
            self.assertEqual(portal_enter.headers["location"], "/portal/")

            portal_page = await client.get("/portal/")
            self.assertEqual(portal_page.status_code, 200, portal_page.text)
            self.assertIn("index", portal_page.text)
            self.assertEqual(portal_page.headers["content-security-policy"], "frame-ancestors 'none'")
            self.assertEqual(portal_enter.headers["cache-control"], "no-store")
            self.assertEqual(portal_enter.headers["referrer-policy"], "no-referrer")
            self.assertEqual(portal_enter.headers["content-security-policy"], "frame-ancestors 'none'")
            self.assertEqual(portal_page.headers["cache-control"], "no-store")
            self.assertEqual(portal_page.headers["referrer-policy"], "no-referrer")

            console_session = await client.get("/api/v1/auth/session")
            portal_session = await client.get("/api/v1/auth/session", headers={"X-Shion-Portal": "1"})
            self.assertEqual(console_session.status_code, 200, console_session.text)
            self.assertEqual(portal_session.status_code, 200, portal_session.text)
            self.assertEqual(console_session.json()["data"]["user"]["username"], "wiring_admin")
            self.assertEqual(console_session.json()["data"]["app_version"], "2.34.567")
            self.assertIsNone(portal_session.json()["data"]["app_version"])
            self.assertIsNone(portal_session.json()["data"]["app_revision"])
            self.assertEqual(portal_session.json()["data"]["user"]["id"], user["id"])
            self.assertEqual(portal_session.json()["data"]["permissions"], ["profile.view"])
            forbidden = await client.get("/api/v1/settings/security", headers={"X-Shion-Portal": "1"})
            self.assertEqual(forbidden.status_code, 403, forbidden.text)

            # Portal session works for /api/v1/my/subscription with x-shion-portal header, never console admin routes
            my_sub = await client.get("/api/v1/my/subscription", headers={"X-Shion-Portal": "1"})
            self.assertEqual(my_sub.status_code, 200, my_sub.text)

            # Password access is independent of the existing portal session.
            self.assertFalse(user["login_enabled"])
            account = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://panel.example.com")
            self.addAsyncCleanup(account.aclose)
            account.headers["X-Shion-Request"] = "1"
            credentials = {"username": "portal_user", "password": "Password123!"}
            denied = await account.post("/api/v1/auth/login", json=credentials)
            self.assertEqual(denied.status_code, 401, denied.text)
            await users_service.update_user(self.db, user["id"], UserUpdate.model_validate({"login_enabled": True}))
            signed_in = await account.post("/api/v1/auth/login", json=credentials)
            self.assertEqual(signed_in.status_code, 200, signed_in.text)
            self.assertEqual(signed_in.json()["data"]["permissions"], ["profile.view"])
            self.assertIsNone(signed_in.json()["data"]["app_version"])
            self.assertIsNone(signed_in.json()["data"]["app_revision"])
            account.headers["X-CSRF-Token"] = signed_in.json()["data"]["csrf_token"]
            for path in ("/api/v1/my/subscription", "/api/v1/profile", "/my-subscription", "/profile"):
                response = await account.get(path)
                self.assertEqual(response.status_code, 200, response.text)
            updated = await account.patch("/api/v1/profile", json={"nickname": "Account"})
            self.assertEqual(updated.status_code, 200, updated.text)
            for path in ("/api/v1/users", "/api/v1/settings/security"):
                self.assertEqual((await account.get(path)).status_code, 403)
            await users_service.update_user(self.db, user["id"], UserUpdate.model_validate({"login_enabled": False}))
            self.assertEqual((await account.get("/api/v1/auth/session")).status_code, 401)
            self.assertEqual(
                (await client.get("/api/v1/auth/session", headers={"X-Shion-Portal": "1"})).status_code, 200
            )
            self.assertEqual((await account.post("/api/v1/auth/login", json=credentials)).status_code, 401)
            await users_service.update_user(self.db, user["id"], UserUpdate.model_validate({"login_enabled": True}))
            self.assertEqual((await account.get("/api/v1/auth/session")).status_code, 401)
            self.assertEqual((await account.post("/api/v1/auth/login", json=credentials)).status_code, 200)
            await users_service.update_user(self.db, user["id"], UserUpdate.model_validate({"enabled": False}))
            self.assertEqual((await account.get("/api/v1/auth/session")).status_code, 401)
            self.assertEqual(
                (await client.get("/api/v1/auth/session", headers={"X-Shion-Portal": "1"})).status_code, 401
            )
            self.assertEqual((await client.get(f"/portal/?token={token}")).status_code, 404)
            self.assertEqual((await account.post("/api/v1/auth/login", json=credentials)).status_code, 401)
            await users_service.update_user(self.db, user["id"], UserUpdate.model_validate({"enabled": True}))
            self.assertEqual((await account.get("/api/v1/auth/session")).status_code, 401)
            self.assertEqual(
                (await client.get("/api/v1/auth/session", headers={"X-Shion-Portal": "1"})).status_code, 401
            )
            self.assertEqual((await client.get(f"/portal/?token={token}")).status_code, 303)

            my_inbounds = await client.get("/api/v1/clash/editor/my-inbounds")
            self.assertEqual(my_inbounds.status_code, 200, my_inbounds.text)

            rotated = await client.post(f"/api/v1/users/{user['id']}/portal-link/rotate")
            self.assertEqual(rotated.status_code, 200, rotated.text)
            self.assertNotEqual(rotated.json()["data"]["url"], url)
            expired_session = await client.get("/api/v1/my/subscription", headers={"X-Shion-Portal": "1"})
            self.assertEqual(expired_session.status_code, 401, expired_session.text)
            old_link = await client.get(f"/portal/?token={token}", follow_redirects=False)
            self.assertEqual(old_link.status_code, 404, old_link.text)
            self.assertEqual((await client.get("/api/v1/clash/editor/my-inbounds")).status_code, 200)
            await portal_auth.revoke(self.db, user["id"])
        finally:
            await close_resources(resources)
