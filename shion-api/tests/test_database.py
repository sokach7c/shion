"""Real temporary SQLite databases; PostgreSQL configuration/locking without a server."""

import asyncio
import os
import sqlite3
import stat
import time
import warnings
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, Mock, patch

import httpx
import yaml
from alembic import command
from psycopg.errors import InvalidPassword, LockNotAvailable
from pydantic import ValidationError
from sqlalchemy import inspect, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError, SAWarning
from support import SQLiteCase, application_table_names

from app import lifecycle
from app.core import database
from app.core.config import ConfigError, load_config
from app.core.database import Database, advisory_key
from app.core.database_errors import SchemaMismatchError, startup_error_reason
from app.models import Client, ClientRuntime, Schedule, Setting, User
from app.schemas.config import AppConfig, DatabaseConfig
from app.services.fleet import transport
from app.services.identity import auth as auth_service


class ConfigurationTests(TestCase):
    def load(self, database_config=None, env=None):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            path = Path(directory) / "config.yml"
            value = {"auth": {"secret_key": "database-test-secret-" * 4}, "server": {"data_dir": "state"}}
            if database_config is not None:
                value["database"] = database_config
            path.write_text(yaml.safe_dump(value))
            with patch.dict(os.environ, env or {}, clear=True), patch("app.core.config.configure_timezone"):
                config = load_config(path)
            self.assertEqual(config.server.data_dir, str(path.parent / "state"))
            return config.database

    def test_default_is_sqlite_and_pg_fields_have_defaults(self):
        config = self.load()
        self.assertEqual((config.type, config.path), ("sqlite", "shion.db"))
        self.assertEqual(
            (config.host, config.port, config.database, config.user), ("127.0.0.1", 5432, "shion", "shion")
        )

    def test_environment_precedence_and_legacy_postgres_selection(self):
        cases = (
            ({}, {"POSTGRES_PASSWORD": "private"}, "postgresql"),
            ({}, {"POSTGRES_UNRELATED_TOOL_OPTION": "1"}, "sqlite"),
            ({}, {"POSTGRES_HOST": "db", "POSTGRES_PORT": "5433"}, "postgresql"),
            ({"type": "sqlite"}, {"POSTGRES_DB": "legacy"}, "sqlite"),
            ({"type": "postgresql"}, {}, "postgresql"),
            ({"type": "postgresql"}, {"SHION_DATABASE_TYPE": "sqlite", "POSTGRES_HOST": "db"}, "sqlite"),
            ({"type": "sqlite"}, {"SHION_DATABASE_TYPE": "postgresql"}, "postgresql"),
        )
        for config, env, expected in cases:
            with self.subTest(config=config, env_keys=list(env)):
                self.assertEqual(self.load(config, env).type, expected)
        config = self.load(env={"POSTGRES_HOST": "db", "POSTGRES_PORT": "5433", "POSTGRES_SSLMODE": "require"})
        self.assertEqual((config.host, config.port, config.sslmode), ("db", 5433, "require"))
        self.assertEqual(self.load(env={"SHION_SQLITE_PATH": "nested/custom.db"}).path, "nested/custom.db")

    def test_rejects_invalid_paths_and_validates_pg_required_fields(self):
        for path in ("", "  ", "db\nfile", "db\0file", "db\x7ffile"):
            with self.subTest(path=repr(path)), self.assertRaises(ValidationError):
                DatabaseConfig(path=path)
        for field in ("host", "database", "user"):
            with self.subTest(field=field), self.assertRaises(ValidationError):
                DatabaseConfig.model_validate({"type": "postgresql", field: ""})
        self.assertEqual(DatabaseConfig(host="", database="", user="").type, "sqlite")


class SQLiteMigrationTests(SQLiteCase):
    async def test_client_unique_index_survives_downgrade_and_upgrade(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "base")
            self.assertEqual(set(inspect(connection).get_table_names()), {"alembic_version"})
            command.upgrade(config, "head")
            ddl = connection.scalar(text("SELECT sql FROM sqlite_schema WHERE name='uq_clients_name_ci'"))
            self.assertIn("UNIQUE INDEX", ddl)
            self.assertIn("lower(name)", ddl)
            database.verify_schema(connection)

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)
        async with self.db.session(write=True) as session:
            await session.execute(text("DROP INDEX uq_clients_name_ci"))
        with self.assertRaisesRegex(ConfigError, "缺少唯一索引：uq_clients_name_ci"):
            await self.db.initialize()

    async def test_real_migrations_are_idempotent_and_parents_private(self):
        await self.seed_setting()
        await self.db.initialize()
        async with self.db.engine.connect() as connection:
            tables = await connection.run_sync(lambda conn: inspect(conn).get_table_names())
            self.assertEqual(set(tables), application_table_names() | {"alembic_version"})
            self.assertEqual(
                await connection.scalar(text("SELECT version_num FROM alembic_version")),
                "0001_initial_schema",
            )
        async with self.db.session() as session:
            self.assertEqual((await session.scalars(select(Setting))).one().value, {"count": 0})
        self.assertEqual(self.db.sqlite_path, self.root / "data/nested/shion.db")
        for directory in (self.root / "data", self.root / "data/nested"):
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)

    async def test_initialize_rejects_schema_missing_table_or_column(self):
        async with self.db.session(write=True) as session:
            await session.execute(text("ALTER TABLE schedules DROP COLUMN last_run_at"))
        with self.assertRaises(ConfigError) as missing_col:
            await self.db.initialize()
        self.assertIn("数据库结构与当前迁移基线不一致", str(missing_col.exception))
        self.assertIn("schedules.last_run_at", str(missing_col.exception))

        async with self.db.session(write=True) as session:
            await session.execute(text("DROP TABLE schedules"))
        with self.assertRaises(ConfigError) as missing_table:
            await self.db.initialize()
        self.assertIn("数据库结构与当前迁移基线不一致", str(missing_table.exception))
        self.assertIn("schedules", str(missing_table.exception))

    async def test_absolute_sqlite_path_and_all_new_ancestors(self):
        other = Database(DatabaseConfig(path=str(self.root / "outside/a/b/absolute.db")), str(self.root / "other-data"))
        try:
            await other.initialize()
            self.assertEqual(other.sqlite_path, self.root / "outside/a/b/absolute.db")
            for part in ("outside", "outside/a", "outside/a/b"):
                self.assertEqual(stat.S_IMODE((self.root / part).stat().st_mode), 0o700)
        finally:
            await other.close()

    async def test_pragmas_and_explicit_transactions_on_each_connection(self):
        statements = self.trace()

        def isolation_level(connection):
            driver = connection.connection.dbapi_connection
            assert driver is not None
            return driver.isolation_level

        async with self.db.engine.connect() as first, self.db.engine.connect() as second:
            for connection in (first, second):
                for pragma, expected in (
                    ("journal_mode", "wal"),
                    ("synchronous", 1),
                    ("busy_timeout", 5000),
                    ("foreign_keys", 1),
                    ("temp_store", 2),
                ):
                    self.assertEqual(await connection.scalar(text("PRAGMA " + pragma)), expected)
                level = await connection.run_sync(isolation_level)
                self.assertIsNone(level)
        statements.clear()
        async with self.db.session(write=True) as session:
            await session.scalar(text("SELECT 1"))
        self.assertEqual(statements[0], "BEGIN IMMEDIATE")
        statements.clear()
        async with self.db.session() as session:
            await session.scalar(text("SELECT 1"))
        self.assertEqual(statements[0], "BEGIN")

    async def test_partial_builtin_and_case_insensitive_unique_indexes(self):
        async with self.db.session(write=True) as session:
            session.add_all(
                [
                    User(username="Admin", password_hash="test", role="admin", builtin=True),
                    User(username="Alice", password_hash="test"),
                    User(username="Bob", password_hash="test"),
                    Client(name="Node", token_hash="a" * 64, token_ciphertext="secret", runtime=ClientRuntime()),
                ]
            )
        for row in (
            User(username="OtherAdmin", password_hash="test", role="admin", builtin=True),
            User(username="aLiCe", password_hash="test"),
            Client(name="nOdE", token_hash="b" * 64, token_ciphertext="secret", runtime=ClientRuntime()),
        ):
            with self.subTest(row=type(row).__name__), self.assertRaises(IntegrityError):
                async with self.db.session(write=True) as session:
                    session.add(row)
        async with self.db.session() as session:
            self.assertEqual(len(list(await session.scalars(select(User)))), 3)

    async def test_encryption_and_decimal_roundtrip_without_warnings(self):
        prices = ("0.00", "0.01", "0.10", "1234.56", "999999999999.99", "1000000000000.00")
        with warnings.catch_warnings():
            warnings.simplefilter("error", SAWarning)
            async with self.db.session(write=True) as session:
                for index, price in enumerate(prices):
                    session.add(
                        Client(
                            name=f"Decimal {index}",
                            token_hash=str(index) * 64,
                            token_ciphertext="secret-token",
                            price_amount=Decimal(price),
                            runtime=ClientRuntime(
                                latitude=12.345,
                                longitude=-179.995,
                                authorization_receipt={"generation": "secret-generation"},
                            ),
                        )
                    )
                session.add(Setting(key="encrypted", value={"nested": {"secret": "secret-value"}}))
            async with self.db.session() as session:
                rows = list(await session.scalars(select(Client).order_by(Client.name)))
                self.assertEqual([row.price_amount for row in rows], [Decimal(value) for value in prices])
                for row in rows:
                    self.assertEqual(row.token_ciphertext, "secret-token")
                    self.assertEqual((row.runtime.latitude, row.runtime.longitude), (12.35, -180.0))
                    self.assertEqual(row.runtime.authorization_receipt, {"generation": "secret-generation"})
                self.assertEqual(
                    (await session.scalars(select(Setting))).one().value, {"nested": {"secret": "secret-value"}}
                )
                raw = await session.scalar(text("SELECT token_ciphertext FROM clients LIMIT 1"))
                self.assertTrue(raw.startswith("shion:v1:clients.token:"))
                self.assertNotIn("secret-token", raw)
                # Non-credential JSON is stored in the clear.
                for statement in (
                    "SELECT authorization_receipt FROM client_runtime LIMIT 1",
                    "SELECT value FROM settings",
                ):
                    self.assertFalse((await session.scalar(text(statement))).startswith("shion:v1:"))


class SQLiteConcurrencyTests(SQLiteCase):
    async def test_concurrent_read_then_update_writers_are_serialized(self):
        await self.seed_setting()
        statements = self.trace()
        active, maximum = 0, 0

        async def increment(index):
            nonlocal active, maximum
            async with self.db.session(write=True, lock_key=f"client:{index}") as session:
                active += 1
                maximum = max(maximum, active)
                row = (await session.scalars(select(Setting))).one()
                await asyncio.sleep(0.005)
                assert row.value is not None
                row.value = {"count": row.value["count"] + 1}
                active -= 1

        await asyncio.gather(*(increment(i) for i in range(12)))
        async with self.db.session() as session:
            self.assertEqual((await session.scalars(select(Setting))).one().value, {"count": 12})
        self.assertEqual(maximum, 1)
        self.assertEqual(statements.count("BEGIN IMMEDIATE"), 12)

    async def test_reader_snapshot_does_not_block_writer_or_other_readers(self):
        await self.seed_setting()
        async with self.db.session() as reader:
            before = (await reader.scalars(select(Setting))).one().value
            async with self.db.session(write=True) as writer:
                row = (await writer.scalars(select(Setting))).one()
                row.value = {"count": 1}
                await writer.flush()

                async def read():
                    async with self.db.session() as session:
                        return (await session.scalars(select(Setting))).one().value

                self.assertEqual(await asyncio.wait_for(asyncio.gather(read(), read()), 1), [before, before])
            # Force an actual SELECT rather than the ORM identity-map value.
            self.assertEqual(await reader.scalar(select(Setting.value)), before)
        async with self.db.session() as session:
            self.assertEqual(await session.scalar(select(Setting.value)), {"count": 1})

    async def test_local_writer_lock_times_out_after_five_seconds_and_recovers(self):
        entered = asyncio.Event()
        async with self.db.session(write=True):

            async def blocked():
                entered.set()
                async with self.db.session(write=True):
                    self.fail("second writer entered while lock held")

            task = asyncio.create_task(blocked())
            await entered.wait()
            started = time.monotonic()
            with self.assertRaises(TimeoutError):
                await asyncio.wait_for(task, 7)
            self.assertGreaterEqual(time.monotonic() - started, 4.8)
        async with self.db.session(write=True) as session:
            self.assertEqual(await session.scalar(text("SELECT 1")), 1)

    async def test_other_database_instance_respects_sqlite_busy_timeout(self):
        other = Database(self.db.config, str(self.db.data_dir))
        try:
            # Warm up so this test isolates BEGIN IMMEDIATE's file-lock timeout.
            async with other.session() as session:
                await session.scalar(text("SELECT 1"))
            async with self.db.session(write=True):
                started = time.monotonic()
                with self.assertRaises(OperationalError) as failure:
                    async with other.session(write=True):
                        self.fail("file lock was bypassed")
                self.assertGreaterEqual(time.monotonic() - started, 4.8)
                self.assertIn("锁", startup_error_reason(failure.exception))
            async with other.session(write=True) as session:
                self.assertEqual(await session.scalar(text("SELECT 1")), 1)
        finally:
            await other.close()

    async def test_rollback_cancellation_and_invalid_scopes_release_writer(self):
        await self.seed_setting()
        with self.assertRaises(asyncio.CancelledError):
            async with self.db.session(write=True) as session:
                row = (await session.scalars(select(Setting))).one()
                row.value = {"count": 99}
                await session.flush()
                raise asyncio.CancelledError()
        for scope in ("", (), ("default", ""), "x" * 257):
            with self.subTest(scope=scope), self.assertRaises(ValueError):
                async with self.db.session(write=True, lock_key=scope):
                    self.fail("invalid scope accepted")
        async with self.db.session(write=True, lock_key=("client:1", "default")) as session:
            self.assertEqual(await session.scalar(select(Setting.value)), {"count": 0})


class ResourceStartupTests(SQLiteCase):
    async def test_real_startup_initializes_admin_settings_schedules_and_is_idempotent(self):
        config = AppConfig.model_validate(
            {
                "auth": {"secret_key": "database-test-secret-" * 4},
                "server": {"data_dir": str(self.db.data_dir)},
            }
        )
        original_client = httpx.AsyncClient

        def offline_client(**kwargs):
            def unexpected(request):
                raise AssertionError("startup must not issue external requests")

            return original_client(transport=httpx.MockTransport(unexpected), **kwargs)

        with (
            patch.object(auth_service, "logger"),
            patch.object(transport.httpx, "AsyncClient", side_effect=offline_client),
        ):
            for expected in (False, True):
                state = lifecycle.build_resources(config, self.db)
                try:
                    self.assertEqual(await lifecycle.start_resources(state), expected)
                    self.assertTrue(state.scheduler.running)
                    scheduled = set(state.scheduler.jobs)
                    self.assertTrue({"monitoring.maintenance", "alerts.evaluate"} <= scheduled)
                    self.assertIsNotNone(state.transport.worker)
                    self.assertFalse(state.listener.active)
                    async with self.db.session() as session:
                        users = list(await session.scalars(select(User)))
                        self.assertEqual(len(users), 1 if expected else 0)
                        if expected:
                            self.assertEqual(
                                (users[0].username, users[0].email, users[0].builtin),
                                ("admin", "admin@shion.com", True),
                            )
                        settings = {row.key: row.value for row in await session.scalars(select(Setting))}
                        geo = settings["geodata.config"]
                        assert geo is not None
                        self.assertTrue(geo["revision"])
                        access_cfg = settings["system.access"]
                        assert access_cfg is not None
                        self.assertEqual(access_cfg["public_url"], "http://127.0.0.1:29880")
                        self.assertEqual(state.listener.public_url, "http://127.0.0.1:29880")
                        self.assertIn("security.turnstile", settings)
                        schedules = {row.key for row in await session.scalars(select(Schedule))}
                        self.assertIn("sessions.cleanup", schedules)
                    if not expected:
                        await auth_service.create_builtin_admin(
                            state.auth,
                            username="admin",
                            password="StrongPassword123!",
                            email="admin@shion.com",
                        )
                finally:
                    await lifecycle.close_resources(state)
                    await asyncio.sleep(0)


class PostgreSQLTests(IsolatedAsyncioTestCase):
    def test_url_options_and_timezone_are_unchanged(self):
        config = DatabaseConfig(
            type="postgresql",
            host="db.example",
            port=5433,
            database="prod",
            user="user",
            password="a@b",
            sslmode="verify-full",
            sslrootcert="ca.pem",
        )
        with patch.object(database, "create_async_engine") as factory, patch.dict(os.environ, {"TZ": "Asia/Shanghai"}):
            Database(config, "data")
        args, kwargs = factory.call_args
        url = args[0]
        self.assertEqual(
            (url.drivername, url.host, url.port, url.database, url.username, url.password),
            ("postgresql+psycopg", "db.example", 5433, "prod", "user", "a@b"),
        )
        self.assertEqual(
            kwargs["connect_args"],
            {
                "connect_timeout": 10,
                "sslmode": "verify-full",
                "sslrootcert": str(Path("ca.pem").resolve()),
                "options": "-c timezone=Asia/Shanghai",
            },
        )
        self.assertTrue(kwargs["pool_pre_ping"])
        self.assertTrue(kwargs["hide_parameters"])

    async def test_pg_write_keeps_timeout_sorted_advisory_locks_and_rollback(self):
        connection = AsyncMock()

        @asynccontextmanager
        async def connect():
            yield connection

        engine = Mock()
        engine.connect.side_effect = connect
        orm = AsyncMock()
        orm.__aenter__.return_value = orm
        with (
            patch.object(database, "create_async_engine", return_value=engine),
            patch.object(database, "AsyncSession", return_value=orm),
        ):
            db = Database(DatabaseConfig(type="postgresql"), "data")
            async with db.session(write=True, lock_key=("client:2", "portal", "default", "client:2")) as session:
                self.assertIs(session, orm)
            calls = connection.execute.await_args_list
            self.assertEqual(str(calls[0].args[0]), "SET LOCAL lock_timeout = '5s'")
            self.assertEqual(
                [call.args[1]["key"] for call in calls[1:]],
                sorted({database.WRITE_LOCK, advisory_key("portal"), advisory_key("client:2")}),
            )
            self.assertTrue(all(str(call.args[0]) == "SELECT pg_advisory_xact_lock(:key)" for call in calls[1:]))
            connection.commit.assert_awaited_once()
            connection.execute.reset_mock()
            orm.flush.reset_mock()
            async with db.session():
                pass
            connection.execute.assert_not_awaited()
            orm.flush.assert_not_awaited()
            connection.commit.assert_awaited_once()  # Only the preceding writer committed.
            connection.rollback.assert_awaited_once()
            connection.rollback.reset_mock()
            with self.assertRaisesRegex(RuntimeError, "rollback"):
                async with db.session(write=True):
                    raise RuntimeError("rollback")
            connection.rollback.assert_awaited_once()


class StartupDiagnosticsTests(TestCase):
    def test_sqlite_diagnostics_are_safe_for_primary_and_extended_codes(self):
        for code, expected in (
            (sqlite3.SQLITE_BUSY, "锁"),
            (sqlite3.SQLITE_BUSY | (2 << 8), "锁"),
            (sqlite3.SQLITE_READONLY, "只读"),
            (sqlite3.SQLITE_PERM, "权限"),
            (sqlite3.SQLITE_FULL, "空间"),
            (sqlite3.SQLITE_CORRUPT, "损坏"),
            (sqlite3.SQLITE_NOTADB, "有效"),
            (sqlite3.SQLITE_CANTOPEN, "打开"),
        ):
            with self.subTest(code=code):
                error = sqlite3.OperationalError("private/path.db SELECT secret")
                error.sqlite_errorcode = code
                wrapped = DBAPIError("SELECT private", None, error)
                reason = startup_error_reason(wrapped)
                self.assertIn(expected, reason)
                self.assertNotIn("private", reason)
                self.assertNotIn("SELECT", reason)
        for message, expected in (("no such table: secret", "表"), ("no such column: secret", "字段")):
            reason = startup_error_reason(sqlite3.OperationalError(message))
            self.assertIn(expected, reason)
            self.assertNotIn("secret", reason)

    def test_pg_and_timeout_diagnostics_remain_safe(self):
        for error, expected in (
            (InvalidPassword("private"), "28P01"),
            (LockNotAvailable("private"), "55P03"),
            (TimeoutError("private"), "超时"),
            (SchemaMismatchError(["a", "b", "c", "d", "e", "f"], ["t.x"]), "等 6 项"),
        ):
            reason = startup_error_reason(error)
            self.assertIn(expected, reason)
            self.assertNotIn("private", reason)
