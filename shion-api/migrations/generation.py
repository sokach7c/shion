"""Alembic 结构生成钩子；只读取 ORM 元数据，不连接数据库或填充业务数据。"""

import sqlalchemy as sa
from alembic.operations import ops
from sqlalchemy.dialects import sqlite
from sqlalchemy.types import TypeDecorator

from app.models import Base


def _physical(value):
    while isinstance(value, TypeDecorator):
        value = value.impl
    if not type(value).__module__.startswith("sqlalchemy.sql.sqltypes"):
        raise ValueError(f"未支持的迁移存储类型：{type(value).__name__}")
    return value


def render_storage_type(kind, value, autogen_context):
    """迁移冻结物理存储类型，不依赖运行时加密、时间和 ID 转换器；保留按方言切换的存储（如 SQLite TEXT）。"""
    if kind == "type" and isinstance(value, sa.JSON) and "postgresql" in value._variant_mapping:
        # Alembic would render JSONB(astext_type=Text()) without the "sa." import prefix.
        autogen_context.imports.add("from sqlalchemy.dialects import postgresql")
        null = "none_as_null=True" if value.none_as_null else ""
        return f'sa.JSON({null}).with_variant(postgresql.JSONB({null}), "postgresql")'
    if kind != "type" or not isinstance(value, TypeDecorator):
        return False
    rendered = f"sa.{_physical(value.impl)!r}"
    if type(value).load_dialect_impl is not TypeDecorator.load_dialect_impl:
        variant = _physical(value.load_dialect_impl(sqlite.dialect()))
        if repr(variant) != repr(_physical(value.impl)):
            rendered += f'.with_variant(sa.{variant!r}, "sqlite")'
    return rendered


def initial_schema(context, revision, directives):
    """由 alembic revision --sql 在空迁移目录生成完整初始结构。"""
    script = directives[0]
    if script.rev_id != "0001_initial_schema":
        raise ValueError("初始化迁移 ID 必须为 0001_initial_schema")
    tables = list(Base.metadata.sorted_tables)
    operations = []
    for table in tables:
        operations.append(ops.CreateTableOp.from_table(table))
        operations.extend(
            ops.CreateIndexOp.from_index(index) for index in sorted(table.indexes, key=lambda item: str(item.name))
        )
    script.upgrade_ops = ops.UpgradeOps(operations)
    script.downgrade_ops = ops.DowngradeOps(
        [ops.DropTableOp(table.name, schema=table.schema) for table in reversed(tables)]
    )
