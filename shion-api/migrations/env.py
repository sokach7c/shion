"""Transactional schema initialization for SQLite and PostgreSQL."""

import asyncio

from alembic import context
from alembic.script import ScriptDirectory
from sqlalchemy import text

from app.core.config import load_config
from app.core.database import WRITE_LOCK, Database
from app.models import Base
from migrations.generation import initial_schema, render_storage_type

config = context.config


def run_migrations(connection):
    if connection.in_transaction():
        connection.commit()
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        # Database's begin event emits BEGIN IMMEDIATE before Alembic reads its version.
        connection = connection.execution_options(shion_sqlite_write=True)
    connection.begin()
    try:
        if not sqlite:
            connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": WRITE_LOCK})
        context.configure(
            connection=connection,
            target_metadata=Base.metadata,
            compare_type=True,
            render_item=render_storage_type,
            transactional_ddl=True,
            render_as_batch=sqlite,
        )
        with context.begin_transaction():
            context.run_migrations()
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


async def run_async_migrations():
    options = context.get_x_argument(as_dictionary=True)
    settings = load_config(options.get("env_file"))
    database = Database(settings.database, settings.server.data_dir)
    try:
        database.prepare_data_directory()
        async with database.engine.connect() as connection:
            await connection.run_sync(run_migrations)
    finally:
        await database.close()


options = context.get_x_argument(as_dictionary=True)
dialect = options.get("dialect", "sqlite")
if dialect not in {"sqlite", "postgresql"}:
    raise ValueError("仅支持 SQLite 和 PostgreSQL")
if options.get("baseline") == "true":
    command = getattr(config.cmd_opts, "cmd", (None,))[0]
    if getattr(command, "__name__", None) != "revision" or not context.is_offline_mode():
        raise ValueError("baseline 仅用于 alembic revision --sql，不执行数据库操作")
    if ScriptDirectory.from_config(config).get_heads():
        raise ValueError("生成初始结构前需明确清空迁移版本文件；不会自动删除历史迁移")
    context.configure(
        dialect_name=dialect,
        dialect_opts={"paramstyle": "named"},
        target_metadata=Base.metadata,
        process_revision_directives=initial_schema,
        render_item=render_storage_type,
    )
    with context.begin_transaction():
        context.run_migrations()
elif context.is_offline_mode():
    context.configure(
        dialect_name=dialect,
        dialect_opts={"paramstyle": "named"},
        target_metadata=Base.metadata,
        literal_binds=True,
        render_as_batch=dialect == "sqlite",
        transactional_ddl=True,
    )
    with context.begin_transaction():
        context.run_migrations()
elif config.attributes.get("connection") is not None:
    run_migrations(config.attributes["connection"])
else:
    asyncio.run(run_async_migrations())
