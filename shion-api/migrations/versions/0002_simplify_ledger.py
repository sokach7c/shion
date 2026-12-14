"""Replace ledger generations and two-phase resets with controller baselines."""

import sqlalchemy as sa
from alembic import op

revision = "0002_simplify_ledger"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def usage_table(*, previous: bool):
    # Frozen table definitions let SQLite rebuild the table even in offline SQL mode.
    previous_fields = (
        [
            sa.Column("remainder", sa.BigInteger(), nullable=False, comment="计费小数余量"),
            sa.Column("report_sequence", sa.BigInteger(), nullable=False, comment="最近账本报告序号（Agent 单调计数）"),
            sa.Column("applied_reset_sequence", sa.BigInteger(), nullable=True, comment="已确认重置序号"),
            sa.CheckConstraint("remainder BETWEEN 0 AND 9999", name="ck_plan_usage_remainder"),
        ]
        if previous
        else []
    )
    table = sa.Table(
        "plan_usage",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("user_id", sa.BigInteger(), nullable=False, comment="用户 ID"),
        sa.Column("inbound_id", sa.BigInteger(), nullable=False, comment="稳定入站 ID"),
        sa.Column("reset_sequence", sa.BigInteger(), nullable=True, comment="请求重置序号"),
        sa.Column("uplink", sa.BigInteger(), nullable=False, comment="累计上传字节数"),
        sa.Column("downlink", sa.BigInteger(), nullable=False, comment="累计下载字节数"),
        sa.Column("billed_bytes", sa.BigInteger(), nullable=False, comment="累计计费字节数"),
        sa.Column("period_start", sa.Text(), nullable=True, comment="计费周期起点（待确认时为空）"),
        sa.Column("next_reset", sa.Text(), nullable=True, comment="下次重置时间（待确认时为空）"),
        sa.Column("state", sa.String(length=16), nullable=False, comment="授权执行状态"),
        sa.Column("connections", sa.Integer(), nullable=False, comment="当前连接数"),
        sa.Column("reported_at", sa.Text(), nullable=True, comment="最近回执时间"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint(
            "state IN ('active','pending','expired','exhausted','revoked','storage_error')", name="ck_plan_usage_state"
        ),
        sa.CheckConstraint(
            "CAST(uplink AS NUMERIC) >= 0 AND CAST(downlink AS NUMERIC) >= 0 AND CAST(billed_bytes AS NUMERIC) >= 0",
            name="ck_plan_usage_bytes",
        ),
        sa.CheckConstraint("connections BETWEEN 0 AND 1000000", name="ck_plan_usage_connections"),
        sa.PrimaryKeyConstraint("id", name="pk_plan_usage"),
        sa.UniqueConstraint("user_id", "inbound_id", name="uq_plan_usage_user_id"),
        *previous_fields,
        comment="用户入站计费账本",
    )
    sa.Index("ix_plan_usage_inbound_id", table.c.inbound_id)
    return table


def upgrade():
    # Honor pending operator resets before discarding the old confirmation column.
    op.execute("""UPDATE plan_usage SET uplink=0, downlink=0, billed_bytes=0, connections=0,
                  period_start=updated_at, next_reset=NULL, state='active'
                  WHERE reset_sequence IS NOT NULL AND
                  (applied_reset_sequence IS NULL OR applied_reset_sequence <> reset_sequence)""")
    with op.batch_alter_table("plan_usage", copy_from=usage_table(previous=True)) as batch:
        batch.drop_constraint("ck_plan_usage_remainder", type_="check")
        batch.drop_column("remainder")
        batch.drop_column("report_sequence")
        batch.drop_column("applied_reset_sequence")
    op.drop_table("retired_ledgers")


def downgrade():
    with op.batch_alter_table("plan_usage", copy_from=usage_table(previous=False)) as batch:
        batch.add_column(sa.Column("remainder", sa.BigInteger(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("report_sequence", sa.BigInteger(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("applied_reset_sequence", sa.BigInteger()))
        batch.create_check_constraint("ck_plan_usage_remainder", "remainder BETWEEN 0 AND 9999")
    op.execute("UPDATE plan_usage SET applied_reset_sequence=reset_sequence")
    op.create_table(
        "retired_ledgers",
        sa.Column("client_id", sa.BigInteger(), nullable=False, comment="客户端 ID"),
        sa.Column("generation", sa.String(length=32), nullable=False, comment="已退役流量账本代次"),
        sa.PrimaryKeyConstraint("client_id", "generation", name=op.f("pk_retired_ledgers")),
        comment="禁止旧账本代次重新绑定",
    )
