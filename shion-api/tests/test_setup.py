"""First-boot setup wizard, encrypted .shionbak backups, and online backup restore tests."""

from __future__ import annotations

import asyncio
import io
import json
import tarfile
from pathlib import Path
from unittest.mock import patch

import httpx
import yaml
from sqlalchemy import select
from support import SQLiteCase

from app import lifecycle, main
from app.common.errors import Conflict, Unavailable
from app.core.database import Database
from app.core.vault import VAULT_KEY_FILENAME, StorageCipher, configure, persist_secret_key, resolve_secret_key
from app.models import Client, User
from app.schemas.config import AppConfig, AuthConfig, DatabaseConfig, ServerConfig
from app.schemas.persistent_settings import AccessSetting
from app.services.system import access, backups, setup
from app.services.system.settings import write_setting

PASSPHRASE = "Unique-Backup-Test-42"
_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _offline_client(**kwargs):
    def unexpected(request):
        raise AssertionError("setup/restore tests must not issue external requests")

    return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(unexpected), **kwargs)


class SetupAndOnlineRestoreTests(SQLiteCase):
    def test_restored_vault_key_preserves_whitespace_and_newlines_on_restart(self):
        configured = "configured-key-" * 3
        secret = AuthConfig(secret_key=" \t" + "恢复密钥" * 9 + " \r\n").secret_key
        sealed = StorageCipher(secret, "restore").encrypt(b"roundtrip")
        persist_secret_key(self.root, secret, configured)
        restored = resolve_secret_key(self.root, configured)
        self.assertEqual(restored, secret)
        self.assertEqual(StorageCipher(restored, "restore").decrypt(sealed), b"roundtrip")

    async def _boot_instance(self, directory: Path, secret_key: str):
        directory.mkdir(parents=True, exist_ok=True)
        config = AppConfig(
            auth=AuthConfig(secret_key=secret_key),
            server=ServerConfig(data_dir=str(directory / "data")),
            database=DatabaseConfig(type="sqlite", path="shion.db"),
        )
        configure(secret_key)
        db = Database(config.database, config.server.data_dir)
        await db.initialize()
        resources = lifecycle.build_resources(config, db, configured_secret_key=secret_key)
        with patch.object(httpx, "AsyncClient", side_effect=_offline_client):
            initialized = await lifecycle.start_resources(resources)
        with patch.object(main, "setup_logger"), patch.object(main, "mount_frontend"):
            app = main.create_app(config)
        app.state.resources = resources
        return config, db, resources, app, initialized

    async def test_first_boot_setup_initialize_and_session_flow(self):
        _, db, resources, app, initialized = await self._boot_instance(
            self.root / "fresh", "fresh-instance-secret-key-0123456789"
        )
        self.assertFalse(initialized)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://127.0.0.1:29880",
                headers={"X-Shion-Request": "1"},
            ) as client:
                # Uninitialized /auth/session signals setup_required
                sess = await client.get("/api/v1/auth/session")
                self.assertEqual(sess.status_code, 401)
                self.assertEqual(sess.json()["error_code"], "setup_required")

                status = await client.get("/api/v1/setup/status")
                self.assertEqual(status.status_code, 200)
                status_data = status.json()["data"]
                self.assertFalse(status_data["initialized"])
                self.assertEqual(status_data["default_public_url"], "http://127.0.0.1:29880")
                self.assertEqual(status_data["database_type"], "sqlite")
                self.assertEqual(status_data["max_backup_bytes"], backups.LIMIT)

                token = setup.read_token(db.data_dir)
                self.assertEqual((db.data_dir / "setup.token").stat().st_mode & 0o777, 0o600)
                self.assertNotIn(token, status.text)
                for bad_token in ("invalid", "错误"):
                    invalid = await client.post(
                        "/api/v1/setup/initialize",
                        json={
                            "setup_token": bad_token,
                            "public_url": "https://example.com",
                            "password": "LongPassword!",
                        },
                    )
                    self.assertEqual(invalid.status_code, 403)
                for invalid_url in ("https://bad..example", "https://-bad.example"):
                    invalid = await client.post(
                        "/api/v1/setup/initialize",
                        json={"setup_token": token, "public_url": invalid_url, "password": "LongPassword!"},
                    )
                    self.assertEqual(invalid.status_code, 422)
                # Invalid URL rejected
                bad = await client.post(
                    "/api/v1/setup/initialize",
                    json={
                        "setup_token": token,
                        "public_url": "https://panel.example.com/subpath",
                        "username": "rootadmin",
                        "password": "StrongPassword123!",
                    },
                )
                self.assertEqual(bad.status_code, 422)

                with (
                    patch.object(setup.auth_service, "public_user", side_effect=RuntimeError("session failure")),
                    self.assertRaises(RuntimeError),
                ):
                    await setup.initialize_system(
                        resources,
                        setup.SetupInitializeRequest(
                            setup_token=token, public_url="http://rejected.example", password="LongPassword!"
                        ),
                    )
                self.assertEqual(await access.public_url(db), status_data["default_public_url"])
                self.assertEqual(setup.read_token(db.data_dir), token)
                self.assertFalse(await setup.auth_service.is_initialized(db))
                # Valid initialization creates builtin admin, saves public_url, and signs in
                init = await client.post(
                    "/api/v1/setup/initialize",
                    json={
                        "setup_token": token,
                        "public_url": "https://panel.example.com",
                        "username": "rootadmin",
                        "nickname": "站长",
                        "email": "boss@example.com",
                        "phone": "+8613800138000",
                        "password": "StrongPassword123!",
                    },
                )
                self.assertEqual(init.status_code, 200, init.text)
                self.assertFalse((db.data_dir / "setup.token").exists())
                session_data = init.json()["data"]
                self.assertEqual(session_data["user"]["username"], "rootadmin")
                self.assertEqual(session_data["user"]["nickname"], "站长")
                self.assertEqual(session_data["user"]["email"], "boss@example.com")
                self.assertEqual(session_data["user"]["phone"], "+8613800138000")
                self.assertTrue(session_data["user"]["builtin"])
                self.assertEqual(resources.listener.public_url, "https://panel.example.com")
                self.assertEqual(await access.public_url(db), "https://panel.example.com")

                # Session cookie works immediately
                authed = await client.get("/api/v1/auth/session")
                self.assertEqual(authed.status_code, 200)
                self.assertEqual(authed.json()["data"]["user"]["username"], "rootadmin")

                # Status is now initialized and second initialize is rejected
                status_after = await client.get("/api/v1/setup/status")
                self.assertTrue(status_after.json()["data"]["initialized"])
                self.assertEqual(status_after.json()["data"]["default_public_url"], "")

                again = await client.post(
                    "/api/v1/setup/initialize",
                    json={
                        "setup_token": token,
                        "public_url": "https://other.example.com",
                        "username": "other",
                        "password": "StrongPassword123!",
                    },
                )
                self.assertEqual(again.status_code, 409)
                self.assertEqual(again.json()["error_code"], "already_initialized")
        finally:
            await lifecycle.close_resources(resources)
            await db.close()

    async def test_online_restore_preserves_secret_key_data_and_pauses_https(self):
        # 1. Boot source Instance A with secret A, create encrypted data, fake site, ACME vault, and HTTPS access setting
        secret_a = "source-instance-secret-key-aaaaaaaaaa"
        _, db_a, res_a, app_a, _ = await self._boot_instance(self.root / "source", secret_a)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app_a),
                base_url="http://127.0.0.1:29880",
                headers={"X-Shion-Request": "1"},
            ) as client_a:
                token = setup.read_token(db_a.data_dir)
                init_a = await client_a.post(
                    "/api/v1/setup/initialize",
                    json={
                        "setup_token": token,
                        "public_url": "https://old.example.com",
                        "username": "owner",
                        "nickname": "原站长",
                        "email": "owner@example.com",
                        "password": "OwnerPassword123!",
                    },
                )
                self.assertEqual(init_a.status_code, 200, init_a.text)
                csrf_a = init_a.json()["data"]["csrf_token"]

                # Persist an encrypted client row, fake-site asset, ACME vault, and https_enabled=True
                async with db_a.session(write=True) as session:
                    session.add(
                        Client(
                            id="1001",
                            name="tokyo-edge",
                            token_hash="a" * 64,
                            token_ciphertext="super-secret-agent-token",
                        )
                    )
                await write_setting(
                    db_a,
                    access.KEY,
                    AccessSetting(public_url="https://old.example.com", https_enabled=True),
                )
                site_file = db_a.data_dir / "fake-sites" / "repo" / "demo" / "index.html"
                site_file.parent.mkdir(parents=True, exist_ok=True)
                site_file.write_text("<h1>Restored</h1>", encoding="utf-8")
                acme_file = db_a.data_dir / "acme" / "42" / "production.vault"
                acme_file.parent.mkdir(parents=True, exist_ok=True)
                acme_file.write_bytes(b"acme-vault-payload")

                refused = await client_a.post(
                    "/api/v1/backups", json={"passphrase": "a" * 20}, headers={"X-CSRF-Token": csrf_a}
                )
                self.assertEqual(refused.status_code, 422)
                created = await client_a.post(
                    "/api/v1/backups", json={"passphrase": PASSPHRASE}, headers={"X-CSRF-Token": csrf_a}
                )
                self.assertEqual(created.status_code, 200, created.text)
                backup_id = created.json()["data"]["id"]
                downloaded = await client_a.get(f"/api/v1/backups/{backup_id}/download")
                self.assertEqual(downloaded.status_code, 200)
                self.assertIn(f"{backup_id}.shionbak", downloaded.headers["content-disposition"])
                archive_bytes = downloaded.content
                self.assertFalse(tarfile.is_tarfile(io.BytesIO(archive_bytes)))
                self.assertTrue(archive_bytes.startswith(backups.MAGIC))
        finally:
            await lifecycle.close_resources(res_a)
            await db_a.close()

        # 2. Boot fresh Instance B with DIFFERENT secret B and upload Instance A's backup on /setup/restore
        secret_b = "target-instance-secret-key-bbbbbbbbbb"
        _, db_b, res_b, app_b, initialized_b = await self._boot_instance(self.root / "target", secret_b)
        self.assertFalse(initialized_b)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app_b),
                base_url="http://127.0.0.1:29880",
                headers={"X-Shion-Request": "1"},
            ) as client_b:
                client_b.headers.update(
                    {"X-Shion-Setup-Token": setup.read_token(db_b.data_dir), "X-Shion-Backup-Passphrase": PASSPHRASE}
                )
                for data in (archive_bytes[:-1], archive_bytes[:-1] + bytes([archive_bytes[-1] ^ 1])):
                    failure = await client_b.post("/api/v1/setup/restore", content=data)
                    self.assertEqual(failure.status_code, 422)
                failure = await client_b.post(
                    "/api/v1/setup/restore",
                    content=archive_bytes,
                    headers={"X-Shion-Backup-Passphrase": "wrong-very-long!"},
                )
                self.assertEqual(failure.status_code, 422)
                for name in ("fake-sites", "acme"):
                    original = db_b.data_dir / name
                    original.mkdir(exist_ok=True)
                    (original / "sentinel").touch()
                upload = self.root / "failure.shionbak"
                upload.write_bytes(archive_bytes)
                for step in ("_snapshot", "persist_secret_key"):
                    with (
                        patch.object(httpx, "AsyncClient", side_effect=_offline_client),
                        patch.object(setup, step, side_effect=OSError("disk failure")),
                        self.assertRaises(OSError),
                    ):
                        await setup.restore_from_backup(
                            res_b, upload, setup_token=setup.read_token(db_b.data_dir), passphrase=PASSPHRASE
                        )
                    self.assertFalse(await setup.auth_service.is_initialized(db_b))
                    self.assertFalse(db_b.maintenance)
                    for name in ("fake-sites", "acme"):
                        self.assertTrue((db_b.data_dir / name / "sentinel").exists())
                with patch.object(httpx, "AsyncClient", side_effect=_offline_client):
                    restored = await client_b.post(
                        "/api/v1/setup/restore",
                        params={"public_url": "http://new-panel.example.com:29880"},
                        content=archive_bytes,
                        headers={"Content-Type": "application/octet-stream"},
                    )
                self.assertEqual(restored.status_code, 200, restored.text)
                self.assertFalse(setup.read_token(db_b.data_dir))
                body = restored.json()["data"]
                self.assertTrue(body["restored"])
                self.assertEqual(body["engine"], "sqlite")
                self.assertEqual(body["public_url"], "http://new-panel.example.com:29880")
                self.assertTrue(body["https_disabled"])
                self.assertTrue(body["backup_created_at"])

                # Restored vault root secret is persisted in data_dir/vault.key and active in memory
                self.assertTrue((db_b.data_dir / VAULT_KEY_FILENAME).is_file())
                self.assertEqual(resolve_secret_key(db_b.data_dir, secret_b), secret_a)
                self.assertEqual(res_b.listener.public_url, "http://new-panel.example.com:29880")
                self.assertEqual(res_b.listener.tls_map, {})

                # Encrypted DB columns and data files are intact & readable
                async with db_b.session() as session:
                    restored_client = await session.get(Client, "1001")
                    assert restored_client is not None
                    self.assertEqual(restored_client.token_ciphertext, "super-secret-agent-token")
                    restored_admin = await session.scalar(select(User).where(User.builtin.is_(True)))
                    assert restored_admin is not None
                    self.assertEqual(restored_admin.username, "owner")
                self.assertEqual(
                    (db_b.data_dir / "fake-sites" / "repo" / "demo" / "index.html").read_text(encoding="utf-8"),
                    "<h1>Restored</h1>",
                )
                self.assertEqual(
                    (db_b.data_dir / "acme" / "42" / "production.vault").read_bytes(),
                    b"acme-vault-payload",
                )

                # Restored admin can sign in with Instance A's password
                login_resp = await client_b.post(
                    "/api/v1/auth/login",
                    json={"username": "owner", "password": "OwnerPassword123!"},
                )
                self.assertEqual(login_resp.status_code, 200, login_resp.text)
                self.assertEqual(login_resp.json()["data"]["user"]["username"], "owner")

                # Subsequent restore is rejected once initialized
                blocked = await client_b.post(
                    "/api/v1/setup/restore",
                    content=archive_bytes,
                    headers={"Content-Type": "application/octet-stream"},
                )
                self.assertEqual(blocked.status_code, 409)
                self.assertEqual(blocked.json()["error_code"], "already_initialized")
        finally:
            await lifecycle.close_resources(res_b)
            await db_b.close()

    async def test_restore_rejects_invalid_and_mismatched_archives_without_breaking_setup(self):
        _, db, resources, app, _ = await self._boot_instance(
            self.root / "rollback", "rollback-secret-key-0123456789abcdef"
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://127.0.0.1:29880",
                headers={"X-Shion-Request": "1"},
            ) as client:
                token = setup.read_token(db.data_dir)
                client.headers.update({"X-Shion-Setup-Token": token, "X-Shion-Backup-Passphrase": PASSPHRASE})
                rejected = await client.post(
                    "/api/v1/setup/restore", content=b"no", headers={"X-Shion-Setup-Token": "bad"}
                )
                self.assertEqual(rejected.status_code, 403)
                # Empty payload
                empty = await client.post("/api/v1/setup/restore", content=b"")
                self.assertEqual(empty.status_code, 422)

                # Non-tar.gz payload
                garbage = await client.post("/api/v1/setup/restore", content=b"not a tar gz archive")
                self.assertEqual(garbage.status_code, 422)
                self.assertEqual(garbage.json()["error_code"], "invalid_backup")

                # PostgreSQL archive uploaded to SQLite instance
                pg_buf = io.BytesIO()
                with tarfile.open(fileobj=pg_buf, mode="w:gz") as tar:
                    backups.add_bytes(
                        tar,
                        "manifest.json",
                        json.dumps(
                            {
                                "version": backups.BACKUP_VERSION,
                                "engine": "postgresql",
                                "source_worker_id": 0,
                                "created_at": "2026-01-01T00:00:00Z",
                            }
                        ).encode(),
                    )
                    backups.add_bytes(
                        tar,
                        "config.yml",
                        yaml.safe_dump({"auth": {"secret_key": "a" * 36}}).encode(),
                    )
                    backups.add_bytes(tar, "data/0.json", b"legacy reservation")
                    backups.add_bytes(tar, "postgresql.dump", b"PGDMPdummy")
                encrypted = io.BytesIO()
                writer = backups.EncryptedWriter(encrypted, PASSPHRASE)
                writer.write(pg_buf.getvalue())
                writer.finish()
                legacy = self.root / "legacy.shionbak"
                legacy.write_bytes(encrypted.getvalue())
                restored = backups.restore(legacy, self.root / "legacy", 0, PASSPHRASE)
                self.assertFalse((restored / "data/0.json").exists())
                mismatch = await client.post("/api/v1/setup/restore", content=encrypted.getvalue())
                self.assertEqual(mismatch.status_code, 422)
                self.assertEqual(mismatch.json()["error_code"], "backup_engine_mismatch")

                # Instance is still cleanly uninitialized and can be initialized normally
                status = await client.get("/api/v1/setup/status")
                self.assertFalse(status.json()["data"]["initialized"])
                init = await client.post(
                    "/api/v1/setup/initialize",
                    json={
                        "setup_token": token,
                        "public_url": "http://127.0.0.1:29880",
                        "username": "admin",
                        "password": "StrongPassword123!",
                    },
                )
                self.assertEqual(init.status_code, 200, init.text)
                self.assertFalse((db.data_dir / "setup.token").exists())
        finally:
            await lifecycle.close_resources(resources)
            await db.close()

    async def test_postgresql_requires_offline_restore(self):
        _, db, resources, _, _ = await self._boot_instance(self.root / "pg", "pg-test-" * 6)
        try:
            with (
                patch.object(db.config, "type", "postgresql"),
                patch.object(setup.auth_service, "is_initialized", return_value=False),
            ):
                with self.assertRaises(Conflict) as error:
                    await setup.restore_from_backup(
                        resources, self.root / "test", setup_token=setup.read_token(db.data_dir), passphrase=PASSPHRASE
                    )
                self.assertEqual(error.exception.code, "offline_restore_required")
        finally:
            await lifecycle.close_resources(resources)
            await db.close()

    async def test_maintenance_drains_readers_and_denies_new_sessions(self):
        entered = asyncio.Event()

        async def maintain():
            async with self.db.exclusive():
                entered.set()

        async with self.db.session():
            worker = asyncio.create_task(maintain())
            await asyncio.sleep(0)
            self.assertFalse(entered.is_set())
            with self.assertRaises(Unavailable):
                async with self.db.session():
                    pass
        await worker
        self.assertTrue(entered.is_set())
