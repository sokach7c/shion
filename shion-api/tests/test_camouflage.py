"""Master camouflage: OpenAI-style decoy API, secret console prefix, anti-probe portal and strict 404."""

from __future__ import annotations

from unittest.mock import patch

import httpx
from pydantic import ValidationError
from support import SQLiteCase

from app.lifecycle import build_resources, close_resources, start_resources
from app.main import create_app
from app.models.enums import UserRole
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.schemas.users import UserCreate
from app.services.fleet import master_migration, transport
from app.services.identity import users as users_service
from app.services.system.settings import write_setting

_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _offline_client(**kwargs):
    def unexpected(request):
        raise AssertionError("camouflage tests must not issue external requests")

    return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(unexpected), **kwargs)


class CamouflageConfigTests(SQLiteCase):
    def test_server_config_port_default_and_route_prefix_validation(self):
        cfg = ServerConfig()
        self.assertEqual(cfg.port, 29880)
        self.assertEqual(cfg.route_prefix, "")
        self.assertEqual(cfg.base_path, "")

        self.assertEqual(ServerConfig(route_prefix="abcdefghijk1").route_prefix, "abcdefghijk1")
        normalized = ServerConfig(route_prefix="/k9x4m2p8q1w7/")
        self.assertEqual(normalized.route_prefix, "k9x4m2p8q1w7")
        self.assertEqual(normalized.base_path, "/k9x4m2p8q1w7")

        for invalid in (
            "abc",
            "admin",
            "admin12345",
            "a/b/c",
            "api",
            "V1",
            "portal",
            "assets",
            "_shion_health",
            "bad.name",
            "bad space",
        ):
            with self.subTest(prefix=invalid), self.assertRaises(ValidationError):
                ServerConfig(route_prefix=invalid)


class CamouflageRuntimeTests(SQLiteCase):
    async def test_camouflage_decoy_429_secret_prefix_and_anti_probe_portal(self):
        prefix = "k9x4m2p8q1w7c3v5"
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(port=29880, route_prefix=prefix, data_dir=str(self.root / "data")),
        )
        resources = build_resources(config, self.db)
        with patch.object(transport.httpx, "AsyncClient", side_effect=_offline_client):
            await start_resources(resources)
        try:
            workspace = self.root / "workspace"
            dist_dir = workspace / "shion-ui" / "dist"
            (dist_dir / "assets").mkdir(parents=True, exist_ok=True)
            (dist_dir / "index.html").write_text(
                '<!doctype html><html><head><link rel="icon" href="/favicon.svg" />'
                '<script type="module" src="./assets/app-ABCDEFGH.js"></script></head>'
                "<body>unified-spa-shell</body></html>",
                encoding="utf-8",
            )
            (dist_dir / "favicon.svg").write_text("<svg>shion-icon</svg>", encoding="utf-8")
            (dist_dir / "assets" / "app-ABCDEFGH.js").write_text("console.log('app');", encoding="utf-8")
            portal = dist_dir / "portal"
            (portal / "assets").mkdir(parents=True)
            (portal / "index.html").write_bytes((dist_dir / "index.html").read_bytes())
            (portal / "favicon.svg").write_bytes((dist_dir / "favicon.svg").read_bytes())
            (portal / "assets/app-ABCDEFGH.js").write_text("portal app")
            (portal / "assets/admin-ABCDEFGH.js").write_text("/settings/geodata")
            (portal / "manifest.json").write_text(
                '{"index.html":{"file":"assets/app-ABCDEFGH.js"},"admin":{"file":"assets/admin-ABCDEFGH.js"}}'
            )

            with (
                patch("app.api.static.frontend_index", return_value=(dist_dir / "index.html").resolve()),
                patch("app.main.setup_logger"),
            ):
                app = create_app(config)
                app.state.resources = resources

                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app), base_url="https://panel.example.com:29880"
                ) as anon:
                    # 1. /v1/* answers like an OpenAI-compatible gateway whose keys are all out of quota.
                    key = {"Authorization": "Bearer sk-" + "a1B2c3D4" * 4}

                    async def decoy(method, path, headers=None):
                        resp = await anon.request(method, path, headers=headers)
                        self.assertTrue(resp.headers["x-request-id"].startswith("req_"))
                        self.assertEqual(resp.headers["access-control-allow-origin"], "*")
                        if method in {"HEAD", "OPTIONS"}:
                            self.assertEqual(resp.content, b"")
                            return resp.status_code, {}
                        error = resp.json()["error"]
                        self.assertEqual(set(error), {"message", "type", "param", "code"})
                        self.assertNotIn("error_code", resp.json())
                        return resp.status_code, error

                    for path in ("/v1/chat/completions", "/v1/models", "/v1/unknown", "/v1"):
                        status, error = await decoy("POST", path)
                        self.assertEqual(status, 401, path)
                        self.assertIn("didn't provide an API key", error["message"])
                    status, error = await decoy("POST", "/v1/chat/completions", {"Authorization": "Bearer nope"})
                    self.assertEqual((status, error["code"]), (401, "invalid_api_key"))
                    for method, path in (
                        ("POST", "/v1/chat/completions"),
                        ("POST", "/v1/responses"),
                        ("GET", "/v1/models"),
                    ):
                        status, error = await decoy(method, path, key)
                        self.assertEqual(
                            (status, error["code"], error["type"]), (429, "insufficient_quota", "insufficient_quota")
                        )
                    self.assertEqual((await decoy("HEAD", "/v1/models", key))[0], 429)
                    for method, path in (
                        ("GET", "/v1/chat/completions"),
                        ("POST", "/v1/response"),
                        ("POST", "/v1/models"),
                    ):
                        status, error = await decoy(method, path, key)
                        self.assertEqual(status, 404, (method, path))
                        self.assertEqual(error["message"], f"Invalid URL ({method} {path})")
                    preflight = await anon.options("/v1/chat/completions")
                    self.assertEqual(preflight.status_code, 204)
                    self.assertIn("authorization", preflight.headers["access-control-allow-headers"])

                    # 2. Root "/" serves ONLY the standalone single-file camouflage AI chat HTML.
                    root_page = await anon.get("/")
                    self.assertEqual(root_page.status_code, 200)
                    self.assertIn("text/html", root_page.headers["content-type"])
                    self.assertIn("Aura", root_page.text)
                    # The decoy is an API gateway site: its docs and key tester point at the decoy /v1 API,
                    # and it is fully self-contained (no third-party script, style or font requests).
                    self.assertIn("/v1/models", root_page.text)
                    self.assertNotRegex(root_page.text, r"""(?:src|href)=["']?(?:https?:)?//""")
                    self.assertNotIn("shion", root_page.text.lower())
                    self.assertNotIn("camouflag", root_page.text.lower())
                    self.assertNotIn(prefix, root_page.text)
                    self.assertEqual(root_page.headers["content-security-policy"], "frame-ancestors 'none'")

                    root_head = await anon.head("/")
                    self.assertEqual(root_head.status_code, 200)
                    self.assertEqual(root_head.content, b"")
                    self.assertEqual((await anon.post("/")).status_code, 404)

                    # Standalone camouflage needs no root static files; SPA assets are NEVER served at root.
                    self.assertEqual((await anon.get("/assets/app-ABCDEFGH.js")).status_code, 404)
                    self.assertEqual((await anon.get("/favicon.svg")).status_code, 404)

                    # 3. Every other root path (including unauthenticated /portal, /_shion_health, /api/v1/*) gets 404.
                    for probe_path in (
                        "/login",
                        "/setup",
                        "/dashboard",
                        "/admin",
                        "/_shion_health",
                        "/docs",
                        "/redoc",
                        "/openapi.json",
                        "/api/v1/setup/status",
                        "/api/v1/auth/session",
                        "/api/v1/auth/login-options",
                        "/api/v1/remote/agent.sh",
                        "/portal",
                        "/portal/",
                        "/portal/?token=pt1_invalid_token_value",
                        "/portal/favicon.svg",
                        "/portal/assets/app-ABCDEFGH.js",
                        "/s/invalid-token",
                        "/random/unknown",
                    ):
                        resp = await anon.get(probe_path)
                        self.assertEqual(resp.status_code, 404, probe_path)
                        self.assertEqual(resp.text, "Not Found", probe_path)

                    # Every refusal must be byte-identical to an unknown path (status, headers, order, body),
                    # so no probe can tell which public routes exist.
                    def shape(resp):
                        return resp.status_code, list(resp.headers.multi_items()), resp.content

                    baseline = shape(await anon.get("/random/unknown"))
                    fake_portal = {
                        "X-Shion-Portal": "1",
                        "X-Shion-Request": "1",
                        "Cookie": "shion_portal_session=forged",
                    }
                    probes = [
                        ("GET", "/portal/", {}),
                        ("GET", "/portal/?token=pt1_invalid_token_value", {}),
                        ("GET", "/portal/assets/app-ABCDEFGH.js", {}),
                        ("GET", "/s/invalid-token", {}),
                        ("GET", "/s/invalid-token?target=nonsense", {}),
                        ("GET", "/api/v1/auth/session", {"X-Shion-Portal": "1"}),
                        ("GET", "/api/v1/auth/session", fake_portal),
                        ("GET", "/api/v1/my/subscription", fake_portal),
                        ("POST", "/api/v1/auth/logout", fake_portal),
                        ("GET", "/_shion_health", {}),
                    ]
                    for method, probe_path, headers in probes:
                        resp = await anon.request(method, probe_path, headers=headers)
                        self.assertEqual(shape(resp), baseline, (method, probe_path))

                    # Public rate limiting is masked as the same 404 instead of a JSON 429.
                    link_limit = resources.security.config.external_link_requests
                    resources.security.config.external_link_requests = 1
                    try:
                        await anon.get("/s/limited")
                        self.assertEqual(shape(await anon.get("/s/limited")), baseline)
                    finally:
                        resources.security.config.external_link_requests = link_limit

                    # 4. Real master console & API live strictly under /{route_prefix}.
                    for console_path in (f"/{prefix}", f"/{prefix}/", f"/{prefix}/login", f"/{prefix}/clients/42"):
                        page = await anon.get(console_path)
                        self.assertEqual(page.status_code, 200, console_path)
                        self.assertIn(f'<meta name="shion-base" content="/{prefix}" />', page.text)
                        self.assertIn(f'src="/{prefix}/assets/app-ABCDEFGH.js"', page.text)
                        self.assertIn(f'href="/{prefix}/favicon.svg"', page.text)

                    console_asset = await anon.get(f"/{prefix}/assets/app-ABCDEFGH.js")
                    self.assertEqual(console_asset.status_code, 200)
                    self.assertEqual(console_asset.headers["cache-control"], "public, max-age=31536000, immutable")
                    self.assertIn("app", console_asset.text)

                    # Root-only/internal routes must not be exposed under /{route_prefix}.
                    for blocked_under_prefix in (
                        f"/{prefix}/_shion_health",
                        f"/{prefix}/portal/",
                        f"/{prefix}/s/abc",
                    ):
                        self.assertEqual((await anon.get(blocked_under_prefix)).status_code, 404, blocked_under_prefix)

                # 5. Full authenticated admin flow under /{route_prefix}/api/v1 + scoped session cookie.
                await write_setting(
                    self.db, "system.access", AccessSetting(public_url="https://panel.example.com:29880")
                )
                await users_service.create_user(
                    self.db,
                    UserCreate(username="camo_admin", password="StrongPassword123!", role=UserRole.ADMIN, enabled=True),
                )
                sub_user = (
                    await users_service.create_user(
                        self.db,
                        UserCreate(
                            username="sub_member", password="StrongPassword123!", role=UserRole.USER, enabled=True
                        ),
                    )
                ).model_dump()

                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app),
                    base_url="https://panel.example.com:29880",
                    headers={"X-Shion-Request": "1"},
                ) as admin_client:
                    login = await admin_client.post(
                        f"/{prefix}/api/v1/auth/login",
                        json={"username": "camo_admin", "password": "StrongPassword123!"},
                    )
                    self.assertEqual(login.status_code, 200, login.text)
                    set_cookie = login.headers["set-cookie"]
                    self.assertIn(f"Path=/{prefix}/api/v1", set_cookie)
                    csrf = login.json()["data"]["csrf_token"]
                    admin_client.headers["X-CSRF-Token"] = csrf

                    access_resp = await admin_client.get(f"/{prefix}/api/v1/settings/access")
                    self.assertEqual(access_resp.status_code, 200, access_resp.text)
                    self.assertEqual(access_resp.json()["data"]["port"], 29880)
                    self.assertEqual(access_resp.json()["data"]["route_prefix"], prefix)

                    # Agent install script & master migration target automatically include /{route_prefix}.
                    agent_sh = await admin_client.get(f"/{prefix}/api/v1/remote/agent.sh")
                    self.assertEqual(agent_sh.status_code, 200)
                    self.assertIn(f"SHION_ORIGIN=https://panel.example.com:29880/{prefix}\n", agent_sh.text)
                    self.assertEqual(
                        await master_migration._target_url(resources.migration),
                        f"https://panel.example.com:29880/{prefix}",
                    )

                    # Portal link stays at root (never leaks /{route_prefix} to subscribers).
                    portal_link_resp = await admin_client.post(f"/{prefix}/api/v1/users/{sub_user['id']}/portal-link")
                    self.assertEqual(portal_link_resp.status_code, 200, portal_link_resp.text)
                    portal_url = portal_link_resp.json()["data"]["url"]
                    self.assertTrue(portal_url.startswith("https://panel.example.com:29880/portal/?token=pt1_"))
                    self.assertNotIn(prefix, portal_url)
                    portal_token = portal_url.split("token=")[1]

                # 6. Legitimate subscriber enters /portal/?token=..., accesses /portal/ + assets + API, then logs out.
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app),
                    base_url="https://panel.example.com:29880",
                    headers={"X-Shion-Request": "1"},
                ) as portal_client:
                    enter = await portal_client.get(f"/portal/?token={portal_token}", follow_redirects=False)
                    self.assertEqual(enter.status_code, 303, enter.text)
                    self.assertEqual(enter.headers["location"], "/portal/")
                    self.assertIn("Path=/", enter.headers["set-cookie"])

                    page = await portal_client.get("/portal/")
                    self.assertEqual(page.status_code, 200, page.text)
                    self.assertIn("unified-spa-shell", page.text)
                    self.assertIn('src="/portal/assets/app-ABCDEFGH.js"', page.text)
                    self.assertIn('href="/portal/favicon.svg"', page.text)
                    self.assertNotIn("shion-base", page.text)
                    self.assertNotIn(prefix, page.text)

                    portal_asset = await portal_client.get("/portal/assets/app-ABCDEFGH.js")
                    self.assertEqual(portal_asset.status_code, 200)
                    self.assertEqual(portal_asset.headers["cache-control"], "private, max-age=31536000, immutable")
                    self.assertIn("app", portal_asset.text)
                    denied = await portal_client.get("/portal/assets/admin-ABCDEFGH.js")
                    self.assertEqual((denied.status_code, denied.text), (404, "Not Found"))

                    portal_icon = await portal_client.get("/portal/favicon.svg")
                    self.assertEqual(portal_icon.status_code, 200)
                    self.assertIn("<svg>shion-icon</svg>", portal_icon.text)

                    portal_sess = await portal_client.get("/api/v1/auth/session", headers={"X-Shion-Portal": "1"})
                    self.assertEqual(portal_sess.status_code, 200, portal_sess.text)
                    self.assertEqual(portal_sess.json()["data"]["user"]["id"], sub_user["id"])

                    logout = await portal_client.post("/api/v1/auth/logout", headers={"X-Shion-Portal": "1"})
                    self.assertEqual(logout.status_code, 200, logout.text)

                    # After logout, /portal/, /portal/assets/... and /portal/favicon.svg return 404 again.
                    self.assertEqual((await portal_client.get("/portal/")).status_code, 404)
                    self.assertEqual((await portal_client.get("/portal/assets/app-ABCDEFGH.js")).status_code, 404)
                    self.assertEqual((await portal_client.get("/portal/favicon.svg")).status_code, 404)
        finally:
            await close_resources(resources)


class SubscriptionDomainMaskingTests(SQLiteCase):
    async def test_independent_subscription_domain_masks_errors_without_route_prefix(self):
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(port=29880, data_dir=str(self.root / "data")),
        )
        resources = build_resources(config, self.db)
        with patch.object(transport.httpx, "AsyncClient", side_effect=_offline_client):
            await start_resources(resources)
        try:
            with patch("app.main.setup_logger"):
                app = create_app(config)
                app.state.resources = resources

            async def on_subscription_domain(scope, receive, send):
                # classify() marks requests that arrived on the independent subscription host.
                await app({**scope, "shion.on_sub": True}, receive, send)

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(on_subscription_domain), base_url="https://sub.example.com"
            ) as client:
                baseline = await client.get("/random/unknown")
                self.assertEqual((baseline.status_code, baseline.text), (404, "Not Found"))
                expected = (404, list(baseline.headers.multi_items()), baseline.content)
                for probe_path in ("/s/invalid-token", "/portal/", "/v1/models", "/"):
                    resp = await client.get(probe_path)
                    self.assertEqual(
                        (resp.status_code, list(resp.headers.multi_items()), resp.content), expected, probe_path
                    )
        finally:
            await close_resources(resources)
