"""Shared file management and public delivery through the origin and camouflage gates."""

import time
from unittest.mock import patch

import httpx
from sqlalchemy import select, text
from support import SQLiteCase

from app.core.portal import classify
from app.lifecycle import build_resources, close_resources
from app.main import create_app
from app.models import AuthSession, Log, User
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.schemas.system_settings import SecuritySettings
from app.services.identity import auth
from app.services.system.settings import write_setting

MASTER = "https://panel.example.com"
SUB = "https://sub.example.com"
PREFIX = "/hidden-console"
API = PREFIX + "/api/v1/shared-files"
BODY = "secret: 测试正文"


class SharedFilesTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(data_dir=str(self.db.data_dir), route_prefix=PREFIX),
        )
        self.resources = build_resources(config, self.db)
        self.addAsyncCleanup(close_resources, self.resources)
        with patch("app.main.setup_logger"), patch("app.main.mount_frontend"):
            app = create_app(config)
        app.state.resources = self.resources
        self.access = AccessSetting(public_url=MASTER)
        await write_setting(self.db, "system.access", self.access)

        async def listener(scope, receive, send):
            scope["state"] = {"tls_hostname": scope["server"][0]}
            if await classify(self.access, True, scope, send):
                await app(scope, receive, send)

        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(listener), base_url=MASTER)
        self.addAsyncCleanup(self.http.aclose)
        self.admin = await self.login("1", "admin")

    async def login(self, uid, role):
        token = "ss1_" + uid * 43
        async with self.db.session(write=True) as session:
            session.add(User(id=uid, username=role, password_hash="unused", role=role, login_enabled=True))
            session.add(AuthSession(user_id=uid, token=token, scope="console", expires_at=int(time.time()) + 3600))
        claims = await auth.verify(self.resources.auth, token, "console")
        return {"Cookie": f"shion_session={token}", "X-Shion-Request": "1", "X-CSRF-Token": claims["csrf_token"]}

    async def create(self, path):
        response = await self.http.post(API, headers=self.admin, json={"path": path, "content": BODY})
        self.assertEqual(response.status_code, 201)
        return response.json()["data"]

    async def test_paths_reject_traversal_and_ambiguous_directories(self):
        file = await self.create(" /Dir/Rules.yaml/ ")
        self.assertEqual(file["path"], "Dir/Rules.yaml")
        for path, status in [
            ("../x", 422),
            ("a/%2e%2e/x", 422),
            ("DIR", 409),
            ("dir/rules.yaml", 409),
            ("dir/rules.yaml/x", 409),
        ]:
            response = await self.http.post(API, headers=self.admin, json={"path": path})
            self.assertEqual(response.status_code, status, path)

    async def test_only_admin_can_manage_private_contents(self):
        file = await self.create("rules.yaml")
        url = API + "/" + file["id"]
        user = await self.login("2", "user")
        self.assertEqual((await self.http.get(API)).status_code, 401)
        self.assertEqual((await self.http.get(url, headers=user)).status_code, 403)
        self.assertEqual((await self.http.delete(url, headers=user)).status_code, 403)
        self.assertNotIn(BODY, (await self.http.get(API, headers=self.admin)).text)
        self.assertEqual((await self.http.get(url, headers=self.admin)).json()["data"]["content"], BODY)
        async with self.db.session() as session:
            stored = await session.scalar(text("SELECT content_secret FROM shared_files"))
            self.assertTrue(stored.startswith("shion:v1:"))
            self.assertNotIn(BODY, stored)
            audit = (await session.scalars(select(Log.details).where(Log.action == "shared_files.create"))).one()
            self.assertNotIn(BODY, str(audit))
        self.assertEqual((await self.http.delete(url, headers=self.admin)).status_code, 200)
        self.assertEqual((await self.http.get(file["url"])).status_code, 404)

    async def test_directory_visibility_is_recursive_and_prefix_is_literal(self):
        paths = ["a_b/x", "a_b/sub/y", "axb/x", "a_b2/x"]
        files = [await self.create(path) for path in paths]
        for enabled in (False, True):
            response = await self.http.patch(
                API + "/directory", headers=self.admin, json={"prefix": "A_B", "enabled": enabled}
            )
            self.assertEqual(response.json()["data"]["updated"], 2)
            statuses = [(await self.http.get(file["url"])).status_code for file in files]
            self.assertEqual(statuses, [200 if enabled else 404] * 2 + [200, 200])

    async def test_public_cache_validators_follow_edits_and_revocation(self):
        file = await self.create("dir/Rules.yaml")
        url = file["url"]
        response = await self.http.get(url + "?download=true")
        self.assertEqual(response.text, BODY)
        self.assertIn('filename="Rules.yaml"', response.headers["content-disposition"])
        head = await self.http.head(url)
        self.assertEqual((head.content, int(head.headers["content-length"])), (b"", len(BODY.encode())))
        conditional = {"If-None-Match": "W/" + response.headers["etag"]}
        self.assertEqual((await self.http.get(url, headers=conditional)).status_code, 304)
        endpoint = API + "/" + file["id"]
        await self.http.patch(endpoint, headers=self.admin, json={"content": "changed"})
        self.assertEqual((await self.http.get(url, headers=conditional)).text, "changed")
        await self.http.patch(endpoint, headers=self.admin, json={"enabled": False})
        self.assertEqual((await self.http.get(url, headers={"If-None-Match": "*"})).status_code, 404)

    async def test_subscription_origin_isolation_and_masked_throttling(self):
        file = await self.create("sub/file")
        path = file["public_path"]
        self.assertEqual((await self.http.get(PREFIX + path)).status_code, 404)
        self.access = AccessSetting(public_url=MASTER, subscription_enabled=True, subscription_url=SUB)
        await write_setting(self.db, "system.access", self.access)
        listed = (await self.http.get(API, headers=self.admin)).json()["data"]
        self.assertEqual(listed[0]["url"], SUB + path)
        self.assertEqual((await self.http.get(path)).status_code, 404)
        self.assertEqual((await self.http.get(SUB + API, headers=self.admin)).status_code, 404)
        await self.resources.security.update(SecuritySettings(external_link_requests=1))
        self.assertEqual((await self.http.get(SUB + path)).text, BODY)
        self.assertEqual((await self.http.get(SUB + "/f/SUB/FILE")).status_code, 404)
