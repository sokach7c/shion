"""Allow inclusive alert thresholds."""

import sqlalchemy as sa
from alembic import op

revision = "0012_alert_rule_operators"
down_revision = "0011_simplify_metric_store"
branch_labels = None
depends_on = None

ORIGINAL = "operator IN ('gt','lt')"
INCLUSIVE = "operator IN ('gt','gte','lt','lte')"
CONSTRAINT = "ck_alert_rules_operator"


def sqlite_rules(condition):
    # Freeze the source for offline copies, including the expression index SQLite cannot reflect.
    return sa.Table(
        "alert_rules",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("revision", sa.BigInteger(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("metric", sa.Text(), nullable=False),
        sa.Column("client_ids", sa.JSON(), nullable=False),
        sa.Column("operator", sa.Text(), nullable=False),
        sa.Column("threshold", sa.Text(), nullable=False),
        sa.Column("duration", sa.Integer(), nullable=False),
        sa.Column("recovery", sa.Integer(), nullable=False),
        sa.Column("notification_templates", sa.JSON(none_as_null=True)),
        sa.Column("created_at", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.Text(), nullable=False),
        sa.CheckConstraint(condition, name=CONSTRAINT),
        sa.CheckConstraint(
            "CAST(threshold AS NUMERIC) >= 0 AND CAST(threshold AS NUMERIC) <= 1000000000000000000000000",
            name="ck_alert_rules_threshold",
        ),
        sa.CheckConstraint(
            "duration IN (0,60,180,300,600) AND recovery IN (0,60,180,300,600)", name="ck_alert_rules_duration"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_alert_rules"),
        sa.Index("uq_alert_rules_name_ci", sa.text("lower(name)"), unique=True),
    )


def replace_constraint(before, after):
    source = sqlite_rules(before) if op.get_context().dialect.name == "sqlite" else None
    with op.batch_alter_table("alert_rules", copy_from=source) as batch:
        batch.drop_constraint(CONSTRAINT, type_="check")
        batch.create_check_constraint(CONSTRAINT, after)


def upgrade():
    replace_constraint(ORIGINAL, INCLUSIVE)


def downgrade():
    op.execute("UPDATE alert_rules SET operator = substr(operator, 1, 2) WHERE operator IN ('gte','lte')")
    # Older notification renderers also parse pending trigger and recovery snapshots.
    op.execute(
        "UPDATE alert_events SET condition = substr(condition, 1, 2) || substr(condition, 4) "
        "WHERE substr(condition, 1, 4) IN ('gte ', 'lte ') "
        "AND (NOT trigger_processed OR (status IN ('firing','recovered') AND NOT recovery_processed))"
    )
    replace_constraint(INCLUSIVE, ORIGINAL)
