"""Use one outbound WebSocket per client and remove machine pinning."""

import sqlalchemy as sa
from alembic import op

revision = "0004_simplify_transport"
down_revision = "0003_simplify_authorization"
branch_labels = None
depends_on = None


def runtime_table():
    # Frozen 0003 definition for SQLite batch mode, including offline SQL generation.
    return sa.Table(
        "client_runtime",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键（与客户端 ID 相同）"),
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


def clients_table(*, previous: bool):
    transport_fields = (
        [
            sa.Column("connection_mode", sa.String(length=16), nullable=False, comment="连接方式"),
            sa.Column("agent_address", sa.String(length=2048), nullable=True, comment="Agent地址"),
            sa.CheckConstraint(
                "connection_mode IN ('auto','websocket','http','pull')", name="ck_clients_connection_mode"
            ),
            sa.CheckConstraint(
                "connection_mode NOT IN ('http','pull') OR (agent_address IS NOT NULL AND length(agent_address) > 0)",
                name="ck_clients_agent_address_required",
            ),
        ]
        if previous
        else []
    )
    table = sa.Table(
        "clients",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("name", sa.String(length=120), nullable=False, comment="名称"),
        sa.Column("domain", sa.String(length=253), nullable=True, comment="分享链接与订阅域名"),
        sa.Column("is_favorite", sa.Boolean(), nullable=False, comment="收藏标记"),
        sa.Column("color", sa.String(length=16), nullable=False, comment="图表颜色"),
        sa.Column("group_name", sa.String(length=120), nullable=False, comment="分组"),
        sa.Column("notes", sa.Text(), nullable=False, comment="备注"),
        sa.Column("tags", sa.JSON(), nullable=False, comment="标签"),
        sa.Column("provider", sa.String(length=120), nullable=False, comment="服务商"),
        sa.Column("route_info", sa.Text(), nullable=False, comment="线路说明"),
        sa.Column("bandwidth_mbps", sa.BigInteger(), nullable=True, comment="带宽（整数 Mbps）"),
        sa.Column("sort_order", sa.Integer(), nullable=False, comment="排序"),
        sa.Column("price_amount", sa.Numeric(precision=18, scale=2), nullable=False, comment="费用"),
        sa.Column("price_currency", sa.String(length=3), nullable=False, comment="币种"),
        sa.Column("billing_cycle", sa.String(length=16), nullable=False, comment="计费周期"),
        sa.Column("purchased_on", sa.Date(), nullable=True, comment="购买日期"),
        sa.Column("expires_at", sa.Text(), nullable=True, comment="到期时间"),
        sa.Column("auto_renew", sa.Boolean(), nullable=False, comment="自动续费标记"),
        sa.Column("traffic_limit_bytes", sa.BigInteger(), nullable=True, comment="流量额度（字节）"),
        sa.Column(
            "traffic_block_percent", sa.Integer(), nullable=False, comment="新入站阻断阈值（额度百分比，可超过 100）"
        ),
        sa.Column("traffic_reset_day", sa.SmallInteger(), nullable=False, comment="流量重置日"),
        sa.Column(
            "traffic_count_mode",
            sa.String(length=16),
            nullable=False,
            comment="网卡流量统计方式：one_way 单向取上下行较大者，two_way 双向相加",
        ),
        sa.Column("enabled", sa.Boolean(), nullable=False, comment="接入开关"),
        sa.Column("maintenance", sa.Boolean(), nullable=False, comment="维护标记"),
        sa.Column("show_ipv6", sa.Boolean(), nullable=False, comment="显示IPv6"),
        sa.Column("token_hash", sa.String(length=64), nullable=False, comment="接入凭据哈希"),
        sa.Column("token_ciphertext", sa.Text(), nullable=False, comment="接入凭据密文"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("billing_cycle IN ('month','quarter','year')", name="ck_clients_billing_cycle"),
        sa.CheckConstraint("color IN ('teal','amber','violet','lime','rose','sky')", name="ck_clients_color"),
        *transport_fields,
        sa.CheckConstraint("price_currency IN ('USD','CNY','EUR')", name="ck_clients_price_currency"),
        sa.CheckConstraint("domain IS NULL OR length(domain) BETWEEN 1 AND 253", name="ck_clients_domain_length"),
        sa.CheckConstraint("length(token_hash) = 64", name="ck_clients_token_digest"),
        sa.PrimaryKeyConstraint("id", name="pk_clients"),
        sa.UniqueConstraint("token_hash", name="uq_clients_token_hash"),
        comment="客户端",
    )
    sa.Index("ix_clients_expires_at", table.c.expires_at)
    sa.Index("ix_clients_group_name", table.c.group_name)
    sa.Index("ix_clients_order", table.c.sort_order, table.c.created_at, table.c.id)
    return table


def restore_name_index():
    # SQLite recreates the table. Alembic cannot copy the expression index.
    if op.get_context().dialect.name == "sqlite":
        op.create_index("uq_clients_name_ci", "clients", [sa.literal_column("lower(name)")], unique=True)


def upgrade():
    with op.batch_alter_table("clients", copy_from=clients_table(previous=True)) as batch:
        batch.drop_constraint("ck_clients_connection_mode", type_="check")
        batch.drop_constraint("ck_clients_agent_address_required", type_="check")
        batch.drop_column("connection_mode")
        batch.drop_column("agent_address")
    restore_name_index()
    with op.batch_alter_table("client_runtime", copy_from=runtime_table()) as batch:
        batch.drop_column("bound_machine_id")


def downgrade():
    op.add_column("client_runtime", sa.Column("bound_machine_id", sa.String(64), comment="绑定的服务器唯一标识"))
    with op.batch_alter_table("clients", copy_from=clients_table(previous=False)) as batch:
        batch.add_column(
            sa.Column("connection_mode", sa.String(16), nullable=False, server_default="websocket", comment="连接方式")
        )
        batch.add_column(sa.Column("agent_address", sa.String(2048), comment="Agent地址"))
        batch.create_check_constraint(
            "ck_clients_connection_mode", "connection_mode IN ('auto','websocket','http','pull')"
        )
        batch.create_check_constraint(
            "ck_clients_agent_address_required",
            "connection_mode NOT IN ('http','pull') OR (agent_address IS NOT NULL AND length(agent_address) > 0)",
        )
    restore_name_index()
