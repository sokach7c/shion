"""Store Bark delivery outcomes directly on notifications."""

import sqlalchemy as sa
from alembic import op

revision = "0006_simplify_notifications"
down_revision = "0005_simplify_probe_ingest"
branch_labels = None
depends_on = None

CHECK = "delivery_status IN ('pending','sent','failed','suppressed')"


def notifications(*, upgrading: bool):
    # SQLite copies this frozen source after the two nullable columns have been added.
    table = sa.Table(
        "notifications",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("event_key", sa.String(128), nullable=False, comment="事件标识"),
        sa.Column("dedupe_key", sa.String(192), nullable=False, comment="去重标识"),
        sa.Column("channel", sa.String(16), nullable=False, comment="渠道"),
        sa.Column("level", sa.String(16), nullable=False, comment="级别"),
        sa.Column("title", sa.Text(), nullable=False, comment="标题"),
        sa.Column("body", sa.Text(), nullable=False, comment="内容"),
        sa.Column("resource", sa.String(32), comment="对象类型"),
        sa.Column("target_id", sa.BigInteger(), comment="对象标识"),
        sa.Column("sent_at", sa.Text(), comment="发送时间"),
        sa.Column("suppressed_reason", sa.Text(), comment="跳过投递的原因码"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.Column("delivery_status", sa.String(16), nullable=upgrading, comment="投递状态"),
        sa.Column("delivery_error", sa.Text(), comment="投递失败说明"),
        sa.CheckConstraint("channel IN ('bark')", name="ck_notifications_channel"),
        sa.CheckConstraint("level IN ('info','success','warning','error')", name="ck_notifications_level"),
        sa.PrimaryKeyConstraint("id", name="pk_notifications"),
        sa.UniqueConstraint("dedupe_key", name="uq_notifications_dedupe_key"),
        sa.Index("ix_notifications_channel_created_at", "channel", "created_at"),
        sa.Index("ix_notifications_event_key", "event_key"),
        comment="通知",
    )
    if upgrading:
        table.append_column(sa.Column("task_id", sa.BigInteger(), comment="投递任务"))
    else:
        table.append_constraint(sa.CheckConstraint(CHECK, name="ck_notifications_delivery_status"))
    return table


def upgrade():
    op.add_column("notifications", sa.Column("delivery_status", sa.String(16), comment="投递状态"))
    op.add_column("notifications", sa.Column("delivery_error", sa.Text(), comment="投递失败说明"))
    op.execute("""UPDATE notifications SET delivery_status = CASE
        WHEN sent_at IS NOT NULL THEN 'sent'
        WHEN suppressed_reason IS NOT NULL THEN 'suppressed'
        ELSE 'failed' END""")
    op.drop_index("ix_notifications_task_id", table_name="notifications")
    with op.batch_alter_table("notifications", copy_from=notifications(upgrading=True)) as batch:
        batch.alter_column("delivery_status", existing_type=sa.String(16), nullable=False)
        batch.create_check_constraint("ck_notifications_delivery_status", CHECK)
        batch.drop_column("task_id")


def downgrade():
    with op.batch_alter_table("notifications", copy_from=notifications(upgrading=False)) as batch:
        batch.drop_constraint("ck_notifications_delivery_status", type_="check")
        batch.drop_column("delivery_status")
        batch.drop_column("delivery_error")
        batch.add_column(sa.Column("task_id", sa.BigInteger(), comment="投递任务"))
    op.create_index("ix_notifications_task_id", "notifications", ["task_id"])
