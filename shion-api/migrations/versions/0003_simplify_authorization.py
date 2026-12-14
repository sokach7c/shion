"""Keep authorization receipts solely in client_authorizations."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003_simplify_authorization"
down_revision = "0002_simplify_ledger"
branch_labels = None
depends_on = None


def receipt_column(*, default=None):
    return sa.Column(
        "authorization_receipt",
        sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql"),
        nullable=False,
        server_default=default,
        comment="授权与账本回执",
    )


def runtime_table():
    # Frozen 0002 definition for SQLite batch mode, including offline SQL generation.
    return sa.Table(
        "client_runtime",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键（与客户端 ID 相同）"),
        receipt_column(),
        sa.Column("hostname", sa.String(length=255), nullable=True, comment="主机名"),
        sa.Column("os_name", sa.String(length=255), nullable=True, comment="操作系统"),
        sa.Column("kernel_version", sa.String(length=255), nullable=True, comment="内核版本"),
        sa.Column("arch", sa.String(length=64), nullable=True, comment="架构"),
        sa.Column("cpu_model", sa.String(length=255), nullable=True, comment="CPU型号"),
        sa.Column("cpu_cores", sa.Integer(), nullable=True, comment="CPU核心数"),
        sa.Column("memory_total_bytes", sa.BigInteger(), nullable=True, comment="内存容量（字节）"),
        sa.Column("disk_total_bytes", sa.BigInteger(), nullable=True, comment="磁盘容量（字节）"),
        sa.Column("ipv4", sa.String(length=45), nullable=True, comment="IPv4地址"),
        sa.Column("ipv6", sa.String(length=45), nullable=True, comment="IPv6地址"),
        sa.Column("country", sa.String(length=120), nullable=True, comment="GEO国家或地区"),
        sa.Column("city", sa.String(length=120), nullable=True, comment="GEO城市"),
        sa.Column("latitude", sa.Numeric(precision=5, scale=2), nullable=True, comment="GEO纬度"),
        sa.Column("longitude", sa.Numeric(precision=5, scale=2), nullable=True, comment="GEO经度"),
        sa.Column("agent_version", sa.String(length=64), nullable=True, comment="Agent版本"),
        sa.Column("bound_machine_id", sa.String(length=64), nullable=True, comment="绑定的服务器唯一标识"),
        sa.Column("first_seen_at", sa.Text(), nullable=True, comment="首次接入时间"),
        sa.Column("last_seen_at", sa.Text(), nullable=True, comment="最近在线时间"),
        sa.Column("info_updated_at", sa.Text(), nullable=True, comment="机器信息更新时间"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("(latitude IS NULL) = (longitude IS NULL)", name="ck_client_runtime_coordinates_pair"),
        sa.CheckConstraint("latitude IS NULL OR latitude BETWEEN -90 AND 90", name="ck_client_runtime_latitude"),
        sa.CheckConstraint("longitude IS NULL OR longitude BETWEEN -180 AND 180", name="ck_client_runtime_longitude"),
        sa.PrimaryKeyConstraint("id", name="pk_client_runtime"),
        comment="客户端运行状态（Agent 上报）",
    )


def upgrade():
    with op.batch_alter_table("client_runtime", copy_from=runtime_table()) as batch:
        batch.drop_column("authorization_receipt")


def downgrade():
    op.add_column("client_runtime", receipt_column(default="{}"))
    if op.get_context().dialect.name == "postgresql":
        receipt = "jsonb_build_object('revision', CAST(revision AS TEXT), 'digest', digest, 'report', report)"
    else:
        receipt = "json_object('revision', CAST(revision AS TEXT), 'digest', digest, 'report', json(report))"
    op.execute(f"""UPDATE client_runtime SET authorization_receipt = (
        SELECT {receipt} FROM client_authorizations WHERE client_id = client_runtime.id
    ) WHERE id IN (SELECT client_id FROM client_authorizations)""")
