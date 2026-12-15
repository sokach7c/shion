"""Per-inbound plan defaults, nullable overrides and a single billing multiplier."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008_plan_defaults"
down_revision = "0007_add_relay_forwards"
branch_labels = None
depends_on = None

JSON = sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql")
DEFAULTS = {
    "traffic_limit_bytes": "0",
    "speed_limit_mbps": "0",
    "connection_limit": "0",
    "ip_limit": "0",
    "ip_filter": '{"mode":"off","entries":[]}',
    "multiplier": "1.00",
    "traffic_direction": "total",
}
DIRECTION = "traffic_direction IN ('upload','download','total')"


# Frozen input tables for SQLite batch copies in both offline directions.
def plans_table(*, current=False):
    if current:
        rules = inbounds_table(current=True)
        billing = [
            sa.Column(name, rules.c[name].type, nullable=False, server_default=default, comment=rules.c[name].comment)
            for name, default in DEFAULTS.items()
        ]
        check = sa.CheckConstraint(DIRECTION, name="ck_plans_direction")
    else:
        billing = [
            sa.Column("traffic_mode", sa.String(16), nullable=False, comment="流量计费模式"),
        ]
        check = sa.CheckConstraint("traffic_mode IN ('oneway','twoway')", name="ck_plans_mode")
    return sa.Table(
        "plans",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("name", sa.String(length=120), nullable=False, comment="名称"),
        sa.Column("description", sa.Text(), nullable=False, comment="说明"),
        sa.Column("group_name", sa.String(length=120), nullable=False, comment="分组名称"),
        sa.Column("is_favorite", sa.Boolean(), nullable=False, comment="收藏标记"),
        sa.Column("cycle_days", sa.Integer(), nullable=False, comment="套餐周期（天）"),
        sa.Column("is_reset", sa.Boolean(), nullable=False, comment="启用每月重置"),
        sa.Column("reset_day", sa.Integer(), nullable=False, comment="每月重置日（1–31）"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        *billing,
        check,
        sa.PrimaryKeyConstraint("id", name=op.f("pk_plans")),
        comment="套餐",
    )


def inbounds_table(*, current=False):
    mode = (
        []
        if current
        else [
            sa.Column("traffic_mode", sa.String(16), nullable=True, comment="流量计费模式"),
            sa.CheckConstraint(
                "traffic_mode IS NULL OR traffic_mode IN ('oneway','twoway')", name="ck_plan_inbounds_mode"
            ),
        ]
    )
    return sa.Table(
        "plan_inbounds",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("plan_id", sa.BigInteger(), nullable=False, comment="套餐 ID"),
        sa.Column("inbound_id", sa.BigInteger(), nullable=False, comment="稳定入站 ID"),
        *mode,
        sa.Column("traffic_limit_bytes", sa.BigInteger(), nullable=current, comment="流量额度（字节；0 不限）"),
        sa.Column(
            "speed_limit_mbps", sa.Numeric(precision=9, scale=2), nullable=current, comment="限速（Mbps；0 不限）"
        ),
        sa.Column("connection_limit", sa.Integer(), nullable=current, comment="连接数上限（0 不限）"),
        sa.Column("ip_limit", sa.Integer(), nullable=current, comment="历史来源 IP 上限"),
        sa.Column(
            "ip_filter",
            sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql"),
            nullable=current,
            comment="来源 IP 名单",
        ),
        sa.Column("multiplier", sa.Numeric(precision=7, scale=2), nullable=current, comment="计费倍率"),
        sa.Column("traffic_direction", sa.String(length=16), nullable=current, comment="计费流量方向"),
        sa.Column("relay_forwards", JSON, nullable=False, server_default="[]", comment="订阅中转转发列表"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("traffic_direction IN ('upload','download','total')", name="ck_plan_inbounds_direction"),
        sa.Index("ix_plan_inbounds_inbound_id", "inbound_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_plan_inbounds")),
        sa.UniqueConstraint("plan_id", "inbound_id", name=op.f("uq_plan_inbounds_plan_id")),
        comment="套餐入站规则",
    )


def overrides_table(*, current=False):
    billing = (
        [
            sa.Column("multiplier", sa.Numeric(7, 2), comment="计费倍率覆盖"),
            sa.Column("traffic_direction", sa.String(16), comment="计费方向覆盖"),
            sa.CheckConstraint(DIRECTION, name="ck_user_plan_overrides_direction"),
        ]
        if current
        else []
    )
    return sa.Table(
        "user_plan_overrides",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("assignment_id", sa.BigInteger(), nullable=False, comment="用户套餐关联 ID"),
        sa.Column("inbound_id", sa.BigInteger(), nullable=False, comment="稳定入站 ID"),
        sa.Column(
            "traffic_limit_bytes", sa.BigInteger(), nullable=True, comment="流量额度（字节；0 不限）；NULL 继承套餐"
        ),
        sa.Column(
            "speed_limit_mbps",
            sa.Numeric(precision=9, scale=2),
            nullable=True,
            comment="限速（Mbps；0 不限）；NULL 继承套餐",
        ),
        sa.Column("ip_limit", sa.Integer(), nullable=True, comment="历史 IP 上限覆盖"),
        sa.Column(
            "ip_filter",
            sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql"),
            nullable=True,
            comment="来源 IP 名单覆盖",
        ),
        sa.Column("connection_limit", sa.Integer(), nullable=True, comment="连接数上限（0 不限）；NULL 继承套餐"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        *billing,
        sa.Index("ix_user_plan_overrides_inbound_id", "inbound_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_plan_overrides")),
        sa.UniqueConstraint("assignment_id", "inbound_id", name=op.f("uq_user_plan_overrides_assignment_id")),
        comment="用户入站限制覆盖",
    )


def old_user_inbounds():
    return sa.Table(
        "user_inbounds",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("user_id", sa.BigInteger(), nullable=False, comment="用户 ID"),
        sa.Column("inbound_id", sa.BigInteger(), nullable=False, comment="稳定入站 ID"),
        sa.Column("traffic_mode", sa.String(length=16), nullable=False, comment="流量计费模式"),
        sa.Column("enabled", sa.Boolean(), nullable=False, comment="启用标记"),
        sa.Column("starts_at", sa.Text(), nullable=False, comment="生效时间"),
        sa.Column("expires_at", sa.Text(), nullable=False, comment="到期时间"),
        sa.Column("is_reset", sa.Boolean(), nullable=False, comment="启用每月重置"),
        sa.Column("reset_day", sa.Integer(), nullable=False, comment="每月重置日（1–31）"),
        sa.Column("traffic_limit_bytes", sa.BigInteger(), nullable=False, comment="流量额度（字节；0 不限）"),
        sa.Column("speed_limit_mbps", sa.Numeric(precision=9, scale=2), nullable=False, comment="限速（Mbps；0 不限）"),
        sa.Column("connection_limit", sa.Integer(), nullable=False, comment="连接数上限（0 不限）"),
        sa.Column("ip_limit", sa.Integer(), nullable=False, comment="历史来源 IP 上限"),
        sa.Column(
            "ip_filter",
            sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql"),
            nullable=False,
            comment="来源 IP 名单",
        ),
        sa.Column("multiplier", sa.Numeric(precision=7, scale=2), nullable=False, comment="计费倍率"),
        sa.Column("traffic_direction", sa.String(length=16), nullable=False, comment="计费流量方向"),
        sa.Column("relay_forwards", JSON, nullable=False, server_default="[]", comment="订阅中转转发列表"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("traffic_direction IN ('upload','download','total')", name="ck_user_inbounds_direction"),
        sa.CheckConstraint("traffic_mode IN ('oneway','twoway')", name="ck_user_inbounds_mode"),
        sa.CheckConstraint("expires_at > starts_at", name="ck_user_inbounds_period"),
        sa.Index("ix_user_inbounds_inbound_id", "inbound_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_inbounds")),
        sa.UniqueConstraint("user_id", "inbound_id", name=op.f("uq_user_inbounds_user_id")),
        comment="用户直接入站授权",
    )


def upgrade():
    op.execute("""UPDATE plan_inbounds SET multiplier = CASE WHEN multiplier >= 5000 THEN 10000 ELSE multiplier * 2 END
        WHERE COALESCE(traffic_mode, (SELECT traffic_mode FROM plans WHERE plans.id = plan_inbounds.plan_id)) = 'twoway'""")
    rules = inbounds_table()
    with op.batch_alter_table("plan_inbounds", copy_from=rules) as batch:
        batch.drop_constraint("ck_plan_inbounds_mode", type_="check")
        batch.drop_column("traffic_mode")
        for name in DEFAULTS:
            batch.alter_column(name, existing_type=rules.c[name].type, nullable=True)
    op.drop_index("uq_plans_name_ci", table_name="plans")
    with op.batch_alter_table("plans", copy_from=plans_table()) as batch:
        batch.drop_constraint("ck_plans_mode", type_="check")
        batch.drop_column("traffic_mode")
        for name, default in DEFAULTS.items():
            column = rules.c[name]
            batch.add_column(
                sa.Column(name, column.type, nullable=False, server_default=default, comment=column.comment)
            )
        batch.create_check_constraint("ck_plans_direction", DIRECTION)
    op.create_index("uq_plans_name_ci", "plans", [sa.literal_column("lower(name)")], unique=True)
    with op.batch_alter_table("user_plan_overrides", copy_from=overrides_table()) as batch:
        batch.add_column(sa.Column("multiplier", sa.Numeric(7, 2), comment="计费倍率覆盖"))
        batch.add_column(sa.Column("traffic_direction", sa.String(16), comment="计费方向覆盖"))
        batch.create_check_constraint("ck_user_plan_overrides_direction", DIRECTION)
    op.drop_table("user_inbounds")


def downgrade():
    # Materialize inherited fields before restoring non-null rules. Removed bindings cannot be recovered.
    old_user_inbounds().create(op.get_bind())
    with op.batch_alter_table("user_plan_overrides", copy_from=overrides_table(current=True)) as batch:
        batch.drop_constraint("ck_user_plan_overrides_direction", type_="check")
        batch.drop_column("traffic_direction")
        batch.drop_column("multiplier")
    assignments = []
    for name, default in DEFAULTS.items():
        literal = f"'{default}'" if name in {"ip_filter", "traffic_direction"} else default
        assignments.append(
            f"{name} = COALESCE({name}, (SELECT {name} FROM plans WHERE plans.id = plan_inbounds.plan_id), {literal})"
        )
    op.execute("UPDATE plan_inbounds SET " + ", ".join(assignments))
    with op.batch_alter_table("plan_inbounds", copy_from=inbounds_table(current=True)) as batch:
        for name in DEFAULTS:
            batch.alter_column(name, nullable=False)
        batch.add_column(sa.Column("traffic_mode", sa.String(16), nullable=True))
        batch.create_check_constraint(
            "ck_plan_inbounds_mode", "traffic_mode IS NULL OR traffic_mode IN ('oneway','twoway')"
        )
    op.drop_index("uq_plans_name_ci", table_name="plans")
    with op.batch_alter_table("plans", copy_from=plans_table(current=True)) as batch:
        batch.drop_constraint("ck_plans_direction", type_="check")
        for name in DEFAULTS:
            batch.drop_column(name)
        batch.add_column(sa.Column("traffic_mode", sa.String(16), nullable=False, server_default="oneway"))
        batch.create_check_constraint("ck_plans_mode", "traffic_mode IN ('oneway','twoway')")
    op.create_index("uq_plans_name_ci", "plans", [sa.literal_column("lower(name)")], unique=True)
