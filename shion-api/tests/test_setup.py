"""First-boot credentials, session revocation and offline recovery of the existing administrator."""

import asyncio
import io
import os
from unittest.mock import patch

from loguru import logger
from sqlalchemy import select
from support import SQLiteCase

from app.common.errors import Unauthorized
from app.core.config import ConfigError, load_config
from app.core.database import Database
from app.lifecycle import build_resources, close_resources
from app.models import AuthSession, User
from app.schemas.config import AppConfig, AuthConfig, ServerConfig
from app.services.identity import auth, turnstile
from app.services.system import backups


class AdminStartupTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        config = AppConfig(
            auth=AuthConfig(secret_key="database-test-secret-" * 4),
            server=ServerConfig(data_dir=str(self.db.data_dir)),
            database=self.db.config,
        )
        self.resources = build_resources(config, self.db)
        self.addAsyncCleanup(close_resources, self.resources)
        self.auth = self.resources.auth
        await turnstile.initialize(self.db)
        self.output = io.StringIO()
        self.addCleanup(logger.remove, logger.add(self.output, format="{message}"))

    async def test_concurrent_first_boot_prints_one_usable_password(self):
        password = auth.strong_password()
        with patch.object(auth, "strong_password", return_value=password):
            await asyncio.gather(auth.initialize(self.auth), auth.initialize(self.auth))
            await auth.initialize(self.auth)
        self.assertEqual(self.output.getvalue().count(password), 1)
        self.assertIn("admin", self.output.getvalue())
        async with self.db.session() as session:
            admin = (await session.scalars(select(User))).one()
            self.assertEqual((admin.username, admin.nickname, admin.role), ("admin", "超级管理员", "admin"))
            self.assertTrue(admin.builtin and admin.enabled and admin.login_enabled)
            self.assertIsNone(await session.scalar(select(AuthSession.id)))
        token, _ = await auth.login(self.auth, "admin", password, "127.0.0.1")
        self.assertEqual((await auth.verify(self.auth, token))["sub"], admin.id)

    async def test_reset_revokes_existing_sessions_and_replaces_credentials(self):
        with self.assertRaises(ConfigError):
            await auth.reset_admin(self.db)
        old, new = auth.strong_password(), auth.strong_password()
        with patch.object(auth, "strong_password", return_value=old):
            await auth.initialize(self.auth)
        token, _ = await auth.login(self.auth, "admin", old, "127.0.0.1")
        with patch.object(auth, "strong_password", return_value=new):
            await auth.reset_admin(self.db)
        self.assertIn(new, self.output.getvalue())
        with self.assertRaises(Unauthorized):
            await auth.verify(self.auth, token)
        with self.assertRaises(Unauthorized):
            await auth.login(self.auth, "admin", old, "127.0.0.1")
        await auth.login(self.auth, "admin", new, "127.0.0.1")

    async def test_offline_restore_preserves_admin_and_rejects_wrong_passphrase(self):
        password = auth.strong_password()
        with patch.object(auth, "strong_password", return_value=password):
            await auth.initialize(self.auth)
        passphrase = "Unique-Backup-Test-42"
        backup = await backups.create(self.resources.backups, None, None, passphrase)
        archive = backups.get_path(self.resources.backups, backup["id"])
        destination = self.root / "restored"
        with self.assertRaises(ValueError):
            await asyncio.to_thread(backups.restore, archive, destination, passphrase="invalid-passphrase")
        await asyncio.to_thread(backups.restore, archive, destination, passphrase=passphrase)
        with patch.dict(os.environ, {}, clear=True):
            config = load_config(destination / ".env")
        db = Database(config.database, config.server.data_dir)
        self.addAsyncCleanup(db.close)
        await db.initialize()
        restored = build_resources(config, db)
        self.addAsyncCleanup(close_resources, restored)
        await auth.initialize(restored.auth)
        await auth.login(restored.auth, "admin", password, "127.0.0.1")
