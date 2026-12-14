"""Use per-series sample times instead of a per-client report cursor."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_simplify_probe_ingest"
down_revision = "0004_simplify_transport"
branch_labels = None
depends_on = None


def ingest_table(*, previous: bool):
    # Frozen batch sources allow SQLite to render both directions without reflection.
    table = sa.Table(
        "metric_ingest_states",
        sa.MetaData(),
        sa.Column("label_window", sa.JSON(), comment="展示标签预算窗口"),
        sa.Column("client_id", sa.BigInteger(), autoincrement=False, nullable=False, comment="客户端"),
        sa.Column("config_revision", sa.BigInteger(), nullable=False, comment="目标配置修订"),
        sa.Column("applied_revision", sa.BigInteger(), comment="确认配置修订"),
        sa.Column("report_epoch", sa.String(36), comment="上报代次"),
        sa.Column("committed_at", sa.Text(), comment="提交时间"),
        sa.Column(
            "group_status",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
            comment="采集组状态",
        ),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.PrimaryKeyConstraint("client_id", name="pk_metric_ingest_states"),
    )
    if previous:
        table.append_column(sa.Column("last_sequence", sa.BigInteger(), comment="提交序号"))
        table.append_column(sa.Column("payload_hash", sa.String(64), comment="提交批次摘要"))
        table.append_constraint(
            sa.CheckConstraint("last_sequence IS NULL OR last_sequence > 0", name="ck_metric_ingest_sequence")
        )
    return table


def upgrade():
    with op.batch_alter_table("metric_ingest_states", copy_from=ingest_table(previous=True)) as batch:
        batch.drop_constraint("ck_metric_ingest_sequence", type_="check")
        batch.drop_column("last_sequence")
        batch.drop_column("payload_hash")


def downgrade():
    with op.batch_alter_table("metric_ingest_states", copy_from=ingest_table(previous=False)) as batch:
        batch.add_column(sa.Column("last_sequence", sa.BigInteger(), comment="提交序号"))
        batch.add_column(sa.Column("payload_hash", sa.String(64), comment="提交批次摘要"))
        batch.create_check_constraint("ck_metric_ingest_sequence", "last_sequence IS NULL OR last_sequence > 0")
