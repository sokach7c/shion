"""Store optional subscription relays on both grant types."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0007_add_relay_forwards"
down_revision = "0006_simplify_notifications"
branch_labels = None
depends_on = None

TABLES = ("plan_inbounds", "user_inbounds")


def upgrade():
    for table in TABLES:
        op.add_column(
            table,
            sa.Column(
                "relay_forwards",
                sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql"),
                nullable=False,
                server_default="[]",
                comment="订阅中转转发列表",
            ),
        )


def downgrade():
    # SQLite 3.35+ can drop this unindexed column directly, including in offline SQL.
    for table in TABLES:
        with op.batch_alter_table(table, recreate="never") as batch:
            batch.drop_column("relay_forwards")
