"""Shared files: real SQLite storage, HTTP delivery, authorization and host isolation."""

import asyncio
import hashlib
import json
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, Mock

import httpx
from fastapi import FastAPI, Request
from pydantic import ValidationError
from sqlalchemy import select, text
from support import SQLiteCase

from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps, shared_files
from app.common.errors import Conflict, Invalid, Unauthorized
from app.core.portal import classify
from app.models import Log
from app.schemas import shared_files as dto
from app.schemas.persistent_settings import AccessSetting
from app.services.identity.security import PUBLIC_HEADERS
from app.services.subscription import shared_files as service
from app.services.subscription.short_links import shared_file_path, shared_file_url
from app.services.system.settings import write_setting


class SharedFileValidationTests(TestCase):
    def test_path_normalization_and_rejection(self):
        self.assertEqual(service.normalize_path(" /Rules/ai.list/ "), "Rules/ai.list")
        self.assertEqual(service.normalize_prefix(" /Rules/ "), "Rules")
        for path in (
            "",
            " / ",
            ".",
            "..",
            ".env",
            "a/../b",
            "a/.hidden/b",
            "a//b",
            "a\\b",
            "a?b",
            "a#b",
            "a%b",
            "a\x00b",
            "a\x7fb",
            "a\nb",
            "\ta",
            "/".join(["a"] * 9),
            "a" * 65,
            "/".join(["a" * 64] * 4),
            "a/中文",
            "a b",
        ):
            with self.subTest(path=path), self.assertRaises(Invalid):
                service.normalize_path(path)
        self.assertEqual(service.normalize_path("/".join(["a"] * 8)), "/".join(["a"] * 8))
        self.assertEqual(shared_file_path("rules/ai.list"), "/f/rules/ai.list")
        self.assertEqual(
            shared_file_url("https://sub.example/", "rules/ai.list"), "https://sub.example/f/rules/ai.list"
        )

    def test_strict_contracts_and_utf8(self):
        for schema, fields in (
            (dto.SharedFileCreate, {"path": "a"}),
            (dto.SharedFileUpdate, {}),
            (dto.SharedDirectoryVisibility, {"prefix": "a", "enabled": True}),
            (dto.SharedDirectoryResult, {"updated": 0}),
        ):
            with self.subTest(schema=schema), self.assertRaises(ValidationError):
                schema.model_validate(fields | {"unknown": True})
        with self.assertRaises(Invalid):
            service.content_metadata("\ud800")
        self.assertEqual(service.infer_format("json"), "plaintext")


class SharedFileTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.security = Mock()
        self.app.state.resources = SimpleNamespace(database=self.db, security=self.security)
        self.app.include_router(shared_files.router, prefix="/api/v1")
        self.app.include_router(shared_files.public_router)
        self.permissions = ["system.manage"]
        self.authenticated = True

        async def claims(request: Request):
            if not self.authenticated:
                raise Unauthorized("请登录")
            result = {"sub": "1", "permissions": self.permissions, "user": {"username": "admin"}}
            request.state.authenticated_claims = result
            return result

        self.app.dependency_overrides[deps.authenticate] = claims
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")
        )

    async def create(self, path="rules/ai.list", **fields):
        response = await self.client.post("/api/v1/shared-files", json={"path": path, **fields})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["data"]

    async def test_crud_metadata_and_origin(self):
        content = "规则内容\nDOMAIN,example.com"
        row = await self.create(" /Rules/base.YAML/ ", content=content, name=" ")
        self.assertEqual(row["path"], "Rules/base.YAML")
        self.assertEqual(row["name"], "base.YAML")
        self.assertEqual(row["format"], "yaml")
        self.assertEqual(row["size_bytes"], len(content.encode()))
        self.assertEqual(row["content_sha256"], hashlib.sha256(content.encode()).hexdigest())
        self.assertEqual(row["url"], "/f/Rules/base.YAML")
        self.assertIsNone(row["last_accessed_at"])
        self.assertTrue(row["id"].isdecimal())
        self.assertRegex(row["created_at"], r"\.\d{3}Z$")
        endpoint = f"/api/v1/shared-files/{row['id']}"
        self.assertEqual((await self.client.get(endpoint)).json()["data"], row)
        updated = await self.client.patch(
            endpoint, json={"path": "new/base.json", "name": "", "description": "备注", "content": "{}"}
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        value = updated.json()["data"]
        self.assertEqual(
            (value["name"], value["format"], value["description"], value["content"]),
            ("base.json", "json", "备注", "{}"),
        )
        self.assertEqual((await self.client.get(row["public_path"])).status_code, 404)
        await write_setting(self.db, "system.access", AccessSetting(public_url="https://panel.example"))
        self.assertEqual((await service.get_file(self.db, row["id"]))["url"], "https://panel.example/f/new/base.json")
        await write_setting(
            self.db,
            "system.access",
            AccessSetting(
                public_url="https://panel.example", subscription_enabled=True, subscription_url="https://sub.example"
            ),
        )
        self.assertEqual((await service.list_files(self.db))[0]["url"], "https://sub.example/f/new/base.json")
        self.assertEqual((await self.client.delete(endpoint)).json(), {"data": None})
        for response in (
            await self.client.get(endpoint),
            await self.client.delete(endpoint),
            await self.client.patch(endpoint, json={"enabled": True}),
        ):
            self.assertEqual(response.status_code, 404)
        self.assertEqual((await self.client.get("/api/v1/shared-files")).json(), {"data": []})

    async def test_format_inference_and_explicit_format(self):
        for path, expected in (("a.yml", "yaml"), ("b.json", "json"), ("c.ini", "plaintext"), ("json", "plaintext")):
            self.assertEqual((await self.create(path))["format"], expected)
        self.assertEqual((await self.create("explicit.json", format="plaintext"))["format"], "plaintext")

    async def test_path_conflicts_create_and_update(self):
        first = await self.create("rules/clash/base.yaml")
        for path in ("RULES/CLASH/BASE.YAML", "rules", "RULES/clash", "rules/clash/base.yaml/child"):
            response = await self.client.post("/api/v1/shared-files", json={"path": path})
            self.assertEqual(response.status_code, 409, path)
        second = await self.create("other/file")
        for path in ("rules", "rules/clash/base.yaml/child", first["path"]):
            response = await self.client.patch(f"/api/v1/shared-files/{second['id']}", json={"path": path})
            self.assertEqual(response.status_code, 409)
        response = await self.client.patch(
            f"/api/v1/shared-files/{first['id']}", json={"path": "RULES/clash/base.yaml"}
        )
        self.assertEqual(response.status_code, 200)
        # Underscores must be literal in SQL prefix matching.
        await self.create("a_b")
        await self.create("axb/child")
        await self.create("x_y/child")
        await self.create("xay")

    async def test_concurrent_path_writes_are_serialized(self):
        for paths in (("same", "SAME"), ("parent", "parent/child")):
            outcomes = await asyncio.gather(
                *(service.create_file(self.db, dto.SharedFileCreate(path=path)) for path in paths),
                return_exceptions=True,
            )
            self.assertEqual(sum(isinstance(item, dict) for item in outcomes), 1)
            self.assertEqual(sum(isinstance(item, Conflict) for item in outcomes), 1)

    async def test_invalid_paths_and_content_are_rejected(self):
        for path in ("a/../b", ".env", "a//b", "/".join(["a"] * 9), "a\x00b"):
            response = await self.client.post("/api/v1/shared-files", json={"path": path})
            self.assertEqual(response.status_code, 422)
        row = await self.create()
        for content, expected in (("a\x00b", 422), ("x" * (2 * 1024 * 1024 + 1), 413), ("中" * (1024 * 1024), 413)):
            response = await self.client.post("/api/v1/shared-files", json={"path": "invalid", "content": content})
            self.assertEqual(response.status_code, expected)
            response = await self.client.patch(f"/api/v1/shared-files/{row['id']}", json={"content": content})
            self.assertEqual(response.status_code, expected)
        limit = "x" * (2 * 1024 * 1024)
        self.assertEqual((await self.create("limit", content=limit))["size_bytes"], len(limit))
        self.assertEqual((await service.get_file(self.db, row["id"]))["content"], "")

    async def test_encrypted_storage_and_list_does_not_load_body(self):
        content = "secret-shared-content-独有正文"
        row = await self.create(content=content)
        async with self.db.session() as session:
            stored = await session.scalar(text("SELECT content_secret FROM shared_files"))
            self.assertTrue(stored.startswith("shion:v1:"))
            self.assertNotIn(content, stored)
        statements = self.trace()
        response = await self.client.get("/api/v1/shared-files")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("content", response.json()["data"][0])
        selects = [sql for sql in statements if "FROM shared_files" in sql]
        self.assertEqual(len(selects), 1)
        self.assertNotIn("content_secret", selects[0])
        self.assertEqual((await service.get_file(self.db, row["id"]))["content"], content)

    async def test_visibility_and_directory_boundaries(self):
        rows = [
            await self.create(path)
            for path in ("rules/one", "Rules/deep/two", "rules2/three", "r_les/four", "rxles/five")
        ]
        response = await self.client.patch(
            "/api/v1/shared-files/directory", json={"prefix": " /RULES/ ", "enabled": False}
        )
        self.assertEqual(response.json(), {"data": {"updated": 2}})
        for index, row in enumerate(rows):
            self.assertEqual((await self.client.get(row["public_path"])).status_code, 404 if index < 2 else 200)
        response = await self.client.patch("/api/v1/shared-files/directory", json={"prefix": "r_les", "enabled": False})
        self.assertEqual(response.json(), {"data": {"updated": 1}})
        self.assertEqual((await self.client.get(rows[-1]["public_path"])).status_code, 200)
        response = await self.client.patch(
            "/api/v1/shared-files/directory", json={"prefix": "absent", "enabled": False}
        )
        self.assertEqual(response.json(), {"data": {"updated": 0}})
        await self.client.patch("/api/v1/shared-files/directory", json={"prefix": "rules", "enabled": True})
        self.assertEqual((await self.client.get(rows[0]["public_path"])).status_code, 200)
        endpoint = f"/api/v1/shared-files/{rows[0]['id']}"
        await self.client.patch(endpoint, json={"enabled": False})
        hidden = await self.client.get(rows[0]["public_path"], headers={"If-None-Match": "*"})
        missing = await self.client.get("/f/missing")
        invalid = await self.client.get("/f/.env")
        self.assertEqual(hidden.json(), missing.json())
        self.assertEqual(invalid.json(), missing.json())
        for response in (hidden, missing, invalid):
            self.assertEqual(response.status_code, 404)
            for key, value in PUBLIC_HEADERS.items():
                self.assertEqual(response.headers[key], value)
        await self.client.patch(endpoint, json={"enabled": True})
        self.assertEqual((await self.client.get(rows[0]["public_path"])).status_code, 200)

    async def test_http_etag_head_download_and_access_time(self):
        content = "中文\ncontent"
        row = await self.create(content=content)
        response = await self.client.get("/f/RULES/ai.list?download=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, content.encode())
        self.assertEqual(response.headers["Content-Disposition"], 'attachment; filename="ai.list"')
        self.assertEqual(response.headers["ETag"], f'"{row["content_sha256"]}"')
        self.security.external.assert_called_with("127.0.0.1", "shared_file", "rules/ai.list")
        accessed = await service.get_file(self.db, row["id"])
        self.assertIsNotNone(accessed["last_accessed_at"])
        self.assertEqual(accessed["updated_at"], row["updated_at"])
        for etag in (
            response.headers["ETag"],
            "W/" + response.headers["ETag"],
            '"other", ' + response.headers["ETag"],
            "*",
        ):
            cached = await self.client.get(row["public_path"], headers={"If-None-Match": etag})
            self.assertEqual(cached.status_code, 304)
            self.assertEqual(cached.content, b"")
            self.assertEqual(cached.headers["ETag"], response.headers["ETag"])
            for key, value in PUBLIC_HEADERS.items():
                self.assertEqual(cached.headers[key], value)
        self.assertEqual((await service.get_file(self.db, row["id"]))["last_accessed_at"], accessed["last_accessed_at"])
        head_row = await self.create("head.txt", content=content)
        statements = self.trace()
        head = await self.client.head(head_row["public_path"])
        self.assertEqual(head.status_code, 200)
        self.assertEqual(head.content, b"")
        self.assertEqual(int(head.headers["Content-Length"]), len(content.encode()))
        self.assertFalse(any("content_secret" in sql for sql in statements))
        self.assertIsNotNone((await service.get_file(self.db, head_row["id"]))["last_accessed_at"])
        await self.client.patch(f"/api/v1/shared-files/{row['id']}", json={"content": "changed"})
        changed = await self.client.get(row["public_path"], headers={"If-None-Match": response.headers["ETag"]})
        self.assertEqual(changed.status_code, 200)
        self.assertNotEqual(changed.headers["ETag"], response.headers["ETag"])

    async def test_safe_mime_and_headers(self):
        for suffix in ("html", "svg", "js", "yaml", "yml", "ini", "list", "json", "JSON"):
            row = await self.create(f"file.{suffix}", content="<script>alert(1)</script>", format="json")
            response = await self.client.get(row["public_path"])
            expected = "application/json" if suffix.lower() == "json" else "text/plain"
            self.assertEqual(response.headers["Content-Type"], expected + "; charset=utf-8")
            for key, value in PUBLIC_HEADERS.items():
                self.assertEqual(response.headers[key], value)
            await self.client.delete(f"/api/v1/shared-files/{row['id']}")

    async def test_permissions_and_audit_never_records_content(self):
        secret = "private-body-never-in-audit"
        row = await self.create(content=secret)
        endpoint = f"/api/v1/shared-files/{row['id']}"
        await self.client.patch(endpoint, json={"content": secret + "-edited"})
        await self.client.patch("/api/v1/shared-files/directory", json={"prefix": "rules", "enabled": False})
        await self.client.delete(endpoint)
        async with self.db.session() as session:
            logs = list(await session.scalars(select(Log).order_by(Log.id)))
            self.assertEqual(
                [log.action for log in logs],
                ["shared_files.create", "shared_files.update", "shared_files.directory.update", "shared_files.delete"],
            )
            self.assertTrue(all(log.status == "succeeded" for log in logs))
            self.assertEqual(logs[1].target_id, row["id"])
            self.assertEqual(logs[3].target_id, row["id"])
            self.assertNotIn(secret, json.dumps([log.details for log in logs]))
            self.assertTrue(all(set(log.details) == {"route"} for log in logs))
        for authenticated, permissions, status in ((False, [], 401), (True, ["profile.view"], 403)):
            self.authenticated, self.permissions = authenticated, permissions
            for method, path, payload in (
                ("GET", "", None),
                ("POST", "", {"path": "denied"}),
                ("GET", "/1", None),
                ("PATCH", "/1", {"enabled": False}),
                ("DELETE", "/1", None),
                ("PATCH", "/directory", {"prefix": "rules", "enabled": False}),
            ):
                response = await self.client.request(method, "/api/v1/shared-files" + path, json=payload)
                self.assertEqual(response.status_code, status, response.text)
        async with self.db.session() as session:
            self.assertEqual(len(list(await session.scalars(select(Log)))), 4)


class SharedFileHostTests(IsolatedAsyncioTestCase):
    async def test_subscription_host_isolation_and_single_host_fallback(self):
        listener = SimpleNamespace(public_url="https://panel.example", subscription_url="https://sub.example")

        async def allowed(host, kind="http"):
            scope = {
                "type": kind,
                "path": "/f/rules/ai.list",
                "headers": [(b"host", host.encode())],
                "state": {"tls_hostname": host},
                "client": ("203.0.113.1", 1000),
            }
            return await classify(listener, True, scope, AsyncMock())

        self.assertTrue(await allowed("sub.example"))
        self.assertFalse(await allowed("panel.example"))
        self.assertFalse(await allowed("evil.example"))
        self.assertFalse(await allowed("sub.example", "websocket"))
        listener.subscription_url = ""
        self.assertTrue(await allowed("panel.example"))
        self.assertFalse(await allowed("sub.example"))
        self.assertFalse(await allowed("panel.example", "websocket"))
