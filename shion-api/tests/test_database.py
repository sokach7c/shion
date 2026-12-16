"""Schema migrations, encrypted columns and transactional isolation."""

import asyncio
import json
import sqlite3
import stat
import warnings
from argparse import Namespace
from contextlib import closing
from decimal import Decimal
from io import StringIO
from unittest import TestCase

from alembic import command
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, select, text
from sqlalchemy.exc import IntegrityError, SAWarning
from support import SQLiteCase

from app.core import database
from app.core.config import ConfigError
from app.models import Client, ClientRuntime, Setting, User


class OfflineMigrationTests(TestCase):
    def test_offline_alert_constraints_for_both_dialects(self):
        for dialect in ("sqlite", "postgresql"):
            with self.subTest(dialect=dialect):
                config = database.migration_config()
                config.cmd_opts = Namespace(x=[f"dialect={dialect}"])
                config.output_buffer = StringIO()
                command.upgrade(config, "head", sql=True)
                upgrade = config.output_buffer.getvalue()
                self.assertIn("operator IN ('gt','gte','lt','lte')", upgrade)
                config.output_buffer = StringIO()
                command.downgrade(config, "head:0011_simplify_metric_store", sql=True)
                downgrade = config.output_buffer.getvalue()
                self.assertIn("operator IN ('gt','lt')", downgrade)
                if dialect == "sqlite":
                    with closing(sqlite3.connect(":memory:")) as db:
                        db.executescript(upgrade)
                        db.execute("""INSERT INTO alert_rules
                            (id,name,revision,enabled,metric,client_ids,operator,threshold,duration,recovery,created_at,updated_at)
                            VALUES (1,'High',1,1,'cpu.usage','[]','gte','100',0,0,'a','b'),
                                   (2,'Low',2,1,'cpu.usage','[]','lte','0.01',0,0,'a','b')""")
                        db.executescript(downgrade)
                        self.assertEqual(
                            db.execute("SELECT operator,threshold FROM alert_rules ORDER BY id").fetchall(),
                            [("gt", "100"), ("lt", "0.01")],
                        )
                        with self.assertRaises(sqlite3.IntegrityError):
                            db.execute("UPDATE alert_rules SET name='high' WHERE id=2")


class SQLiteMigrationTests(SQLiteCase):
    async def test_metric_upgrade_merges_exact_buckets_and_keeps_counter_baselines(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0010_drop_shared_files")
            sql = connection.exec_driver_sql
            large = str(10**30 + 17)
            sql(
                """INSERT INTO metric_series
                (id,metric_name,entity_id,tags_hash,tags,label_id,status,counter_value,display_value,display_base,created_at,updated_at)
                VALUES (?,?,1,?,'{}',1,'ok',?,'100','40','created','updated')""",
                [(1, "network.rx.total", "a" * 64, large), (2, "memory.total", "b" * 64, None)],
            )
            sql(
                """INSERT INTO metric_labels (id,labels_hash,labels,created_at,updated_at)
                VALUES (2,?,'{"interface_name":"eth0"}','created','updated')""",
                ("c" * 64,),
            )
            sql(
                """INSERT INTO metric_rollups
                (series_id,resolution_ms,label_id,bucket_start_ms,count,sum,sum_sq,min_value,max_value,
                first_sample_at,last_sample_at,coverage_ms,gap_count,error_count,reset_count,estimated)
                VALUES (?,60000,?,?,1,?,'0',?,?,?,?,40000,1,0,0,?)""",
                [
                    (1, 1, 0, large, large, large, "a", "a", 0),
                    (2, 1, 0, large, large, large, "b", "b", 0),
                    (2, 2, 0, "9", "9", "9", "a", "a", 1),
                    (2, 1, 60000, large, large, large, "c", "c", 0),
                ],
            )
            sql("INSERT INTO metric_rollup_jobs VALUES (1,300000,0),(2,300000,0)")
            overrides = {name: {"retention_days": 11} for name in ("network.rx.total", "memory.total")}
            sql(
                """INSERT INTO settings (id,key,value,created_at,updated_at)
                VALUES (1,'monitoring.metrics',?,'created','updated')""",
                (json.dumps({"revision": "3", "overrides": overrides}),),
            )
            connection.commit()
            command.upgrade(config, "head")
            self.assertEqual(
                sql("""SELECT series_id,count,sum,min_value,max_value,first_sample_at,last_sample_at,
                coverage_ms,gap_count,estimated FROM metric_rollups ORDER BY bucket_start_ms""").all(),
                [
                    (2, 2, str(10**30 + 26), "9", large, "a", "b", 60000, 2, 1),
                    (2, 1, large, large, large, "c", "c", 40000, 1, 0),
                ],
            )
            self.assertEqual(sql("SELECT series_id FROM metric_rollup_jobs").scalars().all(), [2])
            self.assertEqual(
                json.loads(sql("SELECT value FROM settings WHERE id=1").scalar_one()),
                {"revision": "3", "overrides": {"memory.total": {"retention_days": 11}}},
            )
            connection.commit()
            command.downgrade(config, "0010_drop_shared_files")
            self.assertEqual(sql("SELECT count(*) FROM metric_rollups").scalar_one(), 0)
            self.assertEqual(sql("SELECT count(*) FROM metric_rollup_jobs").scalar_one(), 0)
            self.assertEqual(
                sql(
                    "SELECT labels FROM metric_labels JOIN metric_series ON metric_labels.id=label_id WHERE metric_series.id=1"
                ).scalar_one(),
                "{}",
            )
            connection.commit()
            command.upgrade(config, "head")
            database.verify_schema(connection)
            self.assertEqual(
                sql("SELECT counter_value,display_value,display_base FROM metric_series WHERE id=1").one(),
                (large, "100", "40"),
            )

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_plan_defaults_preserve_legacy_billing_and_materialize_on_downgrade(self):
        def roundtrip(connection):
            config = database.migration_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "0007_add_relay_forwards")
            connection.exec_driver_sql("""INSERT INTO plans
                (id,name,description,group_name,is_favorite,cycle_days,is_reset,reset_day,traffic_mode,created_at,updated_at)
                VALUES (1,'legacy','','',0,30,0,1,'twoway','created','updated')""")
            connection.exec_driver_sql(
                """INSERT INTO plan_inbounds
                (id,plan_id,inbound_id,traffic_mode,traffic_limit_bytes,speed_limit_mbps,connection_limit,
                 ip_limit,ip_filter,multiplier,traffic_direction,created_at,updated_at)
                 VALUES (?,1,?,?,123,0,7,0,'{}',?,'upload','created','updated')""",
                [(1, 1, None, 1.25), (2, 2, "oneway", 3), (3, 3, "twoway", 6000)],
            )
            connection.commit()
            command.upgrade(config, "head")
            database.verify_schema(connection)
            self.assertNotIn("user_inbounds", inspect(connection).get_table_names())
            self.assertEqual(
                connection.exec_driver_sql("SELECT multiplier FROM plan_inbounds ORDER BY id").scalars().all(),
                [2.5, 3, 10000],
            )
            self.assertEqual(
                connection.exec_driver_sql(
                    "SELECT traffic_limit_bytes, speed_limit_mbps, connection_limit, traffic_direction FROM plan_inbounds WHERE id=1"
                ).one(),
                (123, 0, 7, "upload"),
            )
            connection.exec_driver_sql("UPDATE plans SET speed_limit_mbps=12")
            connection.exec_driver_sql("UPDATE plan_inbounds SET speed_limit_mbps=NULL WHERE id=1")
            connection.commit()
            command.downgrade(config, "0007_add_relay_forwards")
            self.assertEqual(
                connection.exec_driver_sql("SELECT speed_limit_mbps FROM plan_inbounds ORDER BY id").scalars().all(),
                [12, 0, 0],
            )
            connection.commit()
            command.upgrade(config, "head")
            self.assertEqual(
                connection.exec_driver_sql("SELECT multiplier FROM plan_inbounds ORDER BY id").scalars().all(),
                [2.5, 3, 10000],
            )

        async with self.db.engine.connect() as connection:
            await connection.run_sync(roundtrip)

    async def test_real_migrations_are_idempotent_and_parents_private(self):
        await self.seed_setting()
        await self.db.initialize()
        async with self.db.engine.connect() as connection:
            tables = await connection.run_sync(lambda conn: inspect(conn).get_table_names())
            self.assertEqual(set(tables), set(database.expected_tables()) | {"alembic_version"})
            self.assertEqual(
                await connection.scalar(text("SELECT version_num FROM alembic_version")),
                ScriptDirectory.from_config(database.migration_config()).get_current_head(),
            )
        async with self.db.session() as session:
            self.assertEqual((await session.scalars(select(Setting))).one().value, {"count": 0})
        self.assertEqual(self.db.sqlite_path, self.root / "data/nested/shion.db")
        for directory in (self.root / "data", self.root / "data/nested"):
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)

    async def test_initialize_rejects_schema_missing_table_or_column(self):
        async with self.db.session(write=True) as session:
            await session.execute(text("ALTER TABLE schedules DROP COLUMN last_run_at"))
        with self.assertRaises(ConfigError):
            await self.db.initialize()

        async with self.db.session(write=True) as session:
            await session.execute(text("DROP TABLE schedules"))
        with self.assertRaises(ConfigError):
            await self.db.initialize()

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


class AdvisoryLockTests(TestCase):
    def test_mixed_lock_plan_takes_strongest_mode_once_in_signed_key_order(self):
        plan = database.write_lock_plan(
            ("client:2", "client:1", "client:2"), ("monitoring", "client:1", "monitoring", "default")
        )
        expected = {
            database.advisory_key("client:1"): "pg_advisory_xact_lock",
            database.advisory_key("client:2"): "pg_advisory_xact_lock",
            database.advisory_key("monitoring"): "pg_advisory_xact_lock_shared",
            database.WRITE_LOCK: "pg_advisory_xact_lock_shared",
        }
        self.assertEqual([key for key, _ in plan], sorted(expected))
        for key, statement in plan:
            self.assertIn(f"{expected[key]}(:key)", str(statement))


class SQLiteConcurrencyTests(SQLiteCase):
    async def test_concurrent_read_then_update_writers_are_serialized(self):
        await self.seed_setting()
        active, maximum = 0, 0

        async def increment(index):
            nonlocal active, maximum
            async with self.db.session(write=True, lock_key=f"client:{index}", shared_lock_key="monitoring") as session:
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
