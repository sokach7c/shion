"""Real temporary SQLite databases; PostgreSQL configuration/locking without a server."""

import asyncio
import json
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
from app.services.identity import auth as auth_service


class ConfigurationTests(TestCase):
    def load(self, dotenv_values=None, env=None):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            path = Path(directory) / ".env"
            lines = [
                f"SHION_SECRET_KEY={'database-test-secret-' * 4}",
                "SHION_DATA_DIR=state",
            ]
            for key, value in (dotenv_values or {}).items():
                lines.append(f"{key}={value}")
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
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
            ({"SHION_DATABASE_TYPE": "sqlite"}, {"POSTGRES_DB": "legacy"}, "sqlite"),
            ({"SHION_DATABASE_TYPE": "postgresql"}, {}, "postgresql"),
            ({"SHION_DATABASE_TYPE": "postgresql"}, {"SHION_DATABASE_TYPE": "sqlite", "POSTGRES_HOST": "db"}, "sqlite"),
            ({"SHION_DATABASE_TYPE": "sqlite"}, {"SHION_DATABASE_TYPE": "postgresql"}, "postgresql"),
            ({"POSTGRES_PASSWORD": ""}, {}, "sqlite"),
        )
        for dotenv_values, env, expected in cases:
            with self.subTest(dotenv_values=dotenv_values, env_keys=list(env)):
                self.assertEqual(self.load(dotenv_values, env).type, expected)
        config = self.load(env={"POSTGRES_HOST": "db", "POSTGRES_PORT": "5433", "POSTGRES_SSLMODE": "require"})
        self.assertEqual((config.host, config.port, config.sslmode), ("db", 5433, "require"))
        self.assertEqual(self.load(env={"SHION_SQLITE_PATH": "nested/custom.db"}).path, "nested/custom.db")

    def test_dotenv_parsing_pure_env_and_trusted_proxies(self):
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            path = Path(directory) / ".env"
            path.write_text(
                "\n".join(
                    [
                        "COMPOSE_FILE=compose.yaml",
                        "SHION_PORT=18080",
                        f"SHION_SECRET_KEY={'env-test-secret-' * 4}",
                        "SHION_SERVER_LISTEN=0.0.0.0",
                        "SHION_SERVER_PORT=29880",
                        "SHION_ROUTE_PREFIX=custom_panel_01",
                        "SHION_TRUSTED_PROXIES=127.0.0.1, 10.0.0.0/8",
                        "SHION_LOG_ACCESS_LOG=false",
                        "SHION_LOG_FILE=",
                        "SHION_WORKER_ID=7",
                        "POSTGRES_PORT=",
                        "POSTGRES_SSLMODE=",
                        "POSTGRES_SSLROOTCERT=",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            with patch.dict(os.environ, {}, clear=True), patch("app.core.config.configure_timezone"):
                loaded = load_config(path)
            self.assertEqual(loaded.server.listen, "0.0.0.0")
            self.assertEqual(loaded.server.port, 29880)
            self.assertEqual(loaded.server.route_prefix, "custom_panel_01")
            self.assertEqual(loaded.server.trusted_proxies, ["127.0.0.1/32", "10.0.0.0/8"])
            self.assertFalse(loaded.logging.access_log)
            self.assertEqual(loaded.logging.file, str(path.parent / "logs/shion.log"))
            self.assertEqual(loaded.ids.worker_id, 7)
            self.assertEqual(loaded.database.type, "sqlite")
            self.assertIsNone(loaded.database.sslrootcert)

        # Pure environment variables mode (no .env file on disk).
        with TemporaryDirectory() as empty_dir:
            pure_env = {
                "SHION_SECRET_KEY": "pure-env-secret-" * 4,
                "SHION_TRUSTED_PROXIES": '["192.168.1.0/24"]',
                "SHION_DATA_DIR": "runtime-data",
            }
            with (
                patch.dict(os.environ, pure_env, clear=True),
                patch("app.core.config.default_env_file", return_value=None),
                patch("app.core.config.configure_timezone"),
                patch("pathlib.Path.cwd", return_value=Path(empty_dir)),
            ):
                loaded = load_config()
            self.assertEqual(loaded.server.trusted_proxies, ["192.168.1.0/24"])
            self.assertEqual(loaded.server.data_dir, str((Path(empty_dir) / "runtime-data").resolve()))

    def test_rejects_invalid_paths_and_validates_pg_required_fields(self):
        for path in ("", "  ", "db\nfile", "db\0file", "db\x7ffile"):
            with self.subTest(path=repr(path)), self.assertRaises(ValidationError):
                DatabaseConfig(path=path)
        for field in ("host", "database", "user"):
            with self.subTest(field=field), self.assertRaises(ValidationError):
                DatabaseConfig.model_validate({"type": "postgresql", field: ""})
        self.assertEqual(DatabaseConfig(host="", database="", user="").type, "sqlite")


class SQLiteMigrationTests(SQLiteCase):
    async def test_relay_forward_migration_roundtrip(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0001_initial_schema")
            for table, owner, extra in (
                ("plan_inbounds", "plan_id", ""),
                ("user_inbounds", "user_id", ",enabled,starts_at,expires_at,is_reset,reset_day"),
            ):
                period = ",1,'2025','2026',0,1" if extra else ""
                connection.exec_driver_sql(f"""INSERT INTO {table}
                    (id,{owner},inbound_id,traffic_mode,traffic_limit_bytes,speed_limit_mbps,connection_limit,
                    ip_limit,ip_filter,multiplier,traffic_direction,created_at,updated_at{extra})
                    VALUES (1,2,3,'oneway',123,0,0,0,'{{}}',1,'total','created','updated'{period})""")
            connection.commit()
            for step in range(2):
                if step:
                    command.downgrade(config, "0006_simplify_notifications")
                    for table in ("plan_inbounds", "user_inbounds"):
                        self.assertNotIn("relay_forwards", {c["name"] for c in inspect(connection).get_columns(table)})
                    connection.commit()
                command.upgrade(config, "head")
                database.verify_schema(connection)
                for table in ("plan_inbounds", "user_inbounds"):
                    self.assertEqual(
                        connection.exec_driver_sql(f"SELECT traffic_limit_bytes,relay_forwards FROM {table}").one(),
                        (123, "[]"),
                    )
                    column = next(c for c in inspect(connection).get_columns(table) if c["name"] == "relay_forwards")
                    self.assertFalse(column["nullable"])
                    self.assertEqual(column["default"], "'[]'")
                connection.commit()

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_notification_delivery_migration_roundtrip(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0001_initial_schema")
            connection.exec_driver_sql(
                """INSERT INTO notifications
                    (id,event_key,dedupe_key,channel,level,title,body,task_id,sent_at,suppressed_reason,created_at,updated_at)
                    VALUES (?, 'event', ?, 'bark', 'warning', 'title', 'body', 42, ?, ?, 'created', 'updated')""",
                [(1, "one", "sent", None), (2, "two", None, "channel_disabled"), (3, "three", None, None)],
            )
            connection.commit()
            for step in range(2):
                if step:
                    command.downgrade(config, "0005_simplify_probe_ingest")
                    schema = inspect(connection)
                    columns = {c["name"] for c in schema.get_columns("notifications")}
                    self.assertIn("task_id", columns)
                    self.assertTrue(columns.isdisjoint({"delivery_status", "delivery_error"}))
                    self.assertIn("ix_notifications_task_id", {i["name"] for i in schema.get_indexes("notifications")})
                    self.assertNotIn(
                        "ck_notifications_delivery_status",
                        {c["name"] for c in schema.get_check_constraints("notifications")},
                    )
                    connection.commit()
                command.upgrade(config, "head")
                database.verify_schema(connection)
                self.assertEqual(
                    connection.exec_driver_sql(
                        "SELECT id,delivery_status,delivery_error FROM notifications ORDER BY id"
                    ).all(),
                    [(1, "sent", None), (2, "suppressed", None), (3, "failed", None)],
                )
                schema = inspect(connection)
                self.assertEqual(schema.get_pk_constraint("notifications")["constrained_columns"], ["id"])
                self.assertEqual(schema.get_unique_constraints("notifications")[0]["column_names"], ["dedupe_key"])
                self.assertEqual(
                    {i["name"] for i in schema.get_indexes("notifications")},
                    {"ix_notifications_channel_created_at", "ix_notifications_event_key"},
                )
                self.assertEqual(
                    {c["name"] for c in schema.get_check_constraints("notifications")},
                    {"ck_notifications_channel", "ck_notifications_level", "ck_notifications_delivery_status"},
                )
                connection.commit()

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_probe_ingest_migration_preserves_config_and_status(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0001_initial_schema")
            connection.exec_driver_sql(
                """INSERT INTO metric_ingest_states
                (client_id,config_revision,applied_revision,report_epoch,last_sequence,payload_hash,
                 committed_at,group_status,label_window,created_at,updated_at)
                VALUES (1,42,41,'epoch',9,?,'now','{"apply":"applied"}','{"key":1}','start','now')""",
                ("a" * 64,),
            )
            for step in range(2):
                if step:
                    command.downgrade(config, "0004_simplify_transport")
                    self.assertEqual(
                        connection.exec_driver_sql("SELECT last_sequence,payload_hash FROM metric_ingest_states").one(),
                        (None, None),
                    )
                    self.assertIn(
                        "ck_metric_ingest_sequence",
                        {c["name"] for c in inspect(connection).get_check_constraints("metric_ingest_states")},
                    )
                command.upgrade(config, "head")
                database.verify_schema(connection)
                table = inspect(connection)
                self.assertFalse(
                    {"last_sequence", "payload_hash"} & {c["name"] for c in table.get_columns("metric_ingest_states")}
                )
                self.assertFalse(table.get_check_constraints("metric_ingest_states"))
                self.assertEqual(
                    connection.exec_driver_sql(
                        "SELECT client_id,config_revision,applied_revision,report_epoch,committed_at,group_status,label_window FROM metric_ingest_states"
                    ).one(),
                    (1, 42, 41, "epoch", "now", '{"apply":"applied"}', '{"key":1}'),
                )

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_transport_migration_preserves_credentials_and_runtime(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0001_initial_schema")
            connection.exec_driver_sql(
                """INSERT INTO clients
                (id,name,is_favorite,color,group_name,notes,tags,provider,route_info,sort_order,price_amount,
                 price_currency,billing_cycle,auto_renew,traffic_block_percent,traffic_reset_day,traffic_count_mode,
                 enabled,maintenance,show_ipv6,token_hash,token_ciphertext,connection_mode,agent_address,created_at,updated_at)
                VALUES (1,'Node',0,'sky','','','[]','','',1,0,'USD','month',0,90,1,'two_way',
                        1,0,1,?,'ciphertext','pull','https://old.test','now','now')""",
                ("a" * 64,),
            )
            connection.exec_driver_sql(
                """INSERT INTO client_runtime
                (id,hostname,bound_machine_id,authorization_receipt,created_at,updated_at)
                VALUES (1,'test-host',?,'{}','now','now')""",
                ("b" * 64,),
            )
            for step in range(2):
                if step:
                    command.downgrade(config, "0003_simplify_authorization")
                    self.assertEqual(
                        connection.exec_driver_sql(
                            "SELECT connection_mode,agent_address,bound_machine_id FROM clients JOIN client_runtime USING(id)"
                        ).one(),
                        ("websocket", None, None),
                    )
                command.upgrade(config, "head")
                database.verify_schema(connection)
                schema = inspect(connection)
                self.assertFalse(
                    {"connection_mode", "agent_address"} & {c["name"] for c in schema.get_columns("clients")}
                )
                self.assertNotIn("bound_machine_id", {c["name"] for c in schema.get_columns("client_runtime")})
                self.assertEqual(
                    connection.exec_driver_sql(
                        "SELECT name,token_hash,token_ciphertext,hostname FROM clients JOIN client_runtime USING(id)"
                    ).one(),
                    ("Node", "a" * 64, "ciphertext", "test-host"),
                )

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_runtime_receipt_roundtrip_preserves_authority_and_coordinates(self):
        def migrate(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0002_simplify_ledger")
            connection.exec_driver_sql("""INSERT INTO client_runtime
                (id,hostname,latitude,longitude,authorization_receipt,created_at,updated_at)
                VALUES (1,'node',12.34,-56.78,'{}','now','now'),(2,'other',NULL,NULL,'{}','now','now')""")
            connection.exec_driver_sql(
                """INSERT INTO client_authorizations
                (client_id,revision,digest,payload,report,created_at,updated_at)
                VALUES (1,42,?,'encrypted','{"keys":["1:in"]}','now','now')""",
                ("a" * 64,),
            )
            command.upgrade(config, "head")
            database.verify_schema(connection)
            command.downgrade(config, "0002_simplify_ledger")
            rows = connection.exec_driver_sql("SELECT authorization_receipt FROM client_runtime ORDER BY id")
            self.assertEqual(
                [json.loads(row[0]) for row in rows],
                [{"revision": "42", "digest": "a" * 64, "report": {"keys": ["1:in"]}}, {}],
            )
            command.upgrade(config, "head")
            database.verify_schema(connection)
            schema = inspect(connection)
            self.assertNotIn("authorization_receipt", {c["name"] for c in schema.get_columns("client_runtime")})
            self.assertEqual(len(schema.get_check_constraints("client_runtime")), 3)
            self.assertEqual(
                connection.exec_driver_sql(
                    "SELECT hostname,latitude,longitude,payload FROM client_runtime JOIN client_authorizations ON id=client_id"
                ).one(),
                ("node", 12.34, -56.78, "encrypted"),
            )

        async with self.db.engine.connect() as connection:
            await connection.run_sync(migrate)

    async def test_ledger_migration_preserves_usage_and_finishes_pending_reset(self):
        def migrate(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0001_initial_schema")
            connection.execute(
                text("""INSERT INTO plan_usage
                (id,user_id,inbound_id,reset_sequence,applied_reset_sequence,remainder,report_sequence,
                 uplink,downlink,billed_bytes,state,connections,created_at,updated_at)
                VALUES (1,1,1,7,7,500,11,3,4,7,'active',2,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
                       (2,1,2,9,7,500,11,3,4,7,'exhausted',2,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')""")
            )
            command.upgrade(config, "head")
            database.verify_schema(connection)
            schema = inspect(connection)
            self.assertNotIn("retired_ledgers", schema.get_table_names())
            self.assertFalse(
                {"remainder", "report_sequence", "applied_reset_sequence"}
                & {c["name"] for c in schema.get_columns("plan_usage")}
            )
            self.assertIn("ix_plan_usage_inbound_id", {i["name"] for i in schema.get_indexes("plan_usage")})
            rows = connection.execute(
                text("SELECT reset_sequence,uplink,downlink,billed_bytes,connections,state FROM plan_usage ORDER BY id")
            )
            self.assertEqual(rows.all(), [(7, 3, 4, 7, 2, "active"), (9, 0, 0, 0, 0, "active")])

        async with self.db.engine.connect() as connection:
            await connection.run_sync(migrate)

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
                "0007_add_relay_forwards",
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
                self.assertEqual(
                    (await session.scalars(select(Setting))).one().value, {"nested": {"secret": "secret-value"}}
                )
                raw = await session.scalar(text("SELECT token_ciphertext FROM clients LIMIT 1"))
                self.assertTrue(raw.startswith("shion:v1:clients.token:"))
                self.assertNotIn("secret-token", raw)
                # Non-credential JSON is stored in the clear.
                self.assertFalse((await session.scalar(text("SELECT value FROM settings"))).startswith("shion:v1:"))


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
            patch.object(httpx, "AsyncClient", side_effect=offline_client),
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
