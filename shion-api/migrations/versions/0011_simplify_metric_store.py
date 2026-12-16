"""Keep a single exact bucket per series, resolution and time.

Downgrade restores the old schema and live baselines, discarding history whose
label splits, moments, endpoints and percentiles cannot be reconstructed.
"""

import hashlib
from decimal import Decimal, localcontext
from itertools import batched, groupby
from operator import itemgetter

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0011_simplify_metric_store"
down_revision = "0010_drop_shared_files"
branch_labels = None
depends_on = None

COUNTERS = (
    "network.rx.total",
    "network.tx.total",
    "xray.inbound.uplink.total",
    "xray.inbound.downlink.total",
    "xray.user_inbound.uplink.total",
    "xray.user_inbound.downlink.total",
)
COUNTER_IDS = "SELECT id FROM metric_series WHERE metric_name IN (" + ", ".join(f"'{name}'" for name in COUNTERS) + ")"
BUCKET = "series_id, resolution_ms, bucket_start_ms"
COLUMNS = f"""{BUCKET}, count, sum, min_value, max_value, first_sample_at, last_sample_at,
    coverage_ms, gap_count, error_count, reset_count, estimated"""


# Frozen sources for SQLite batch DDL, including offline upgrades.
def series_table():
    return sa.Table(
        "metric_series",
        sa.MetaData(),
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("metric_name", sa.String(length=191), nullable=False, comment="指标名称"),
        sa.Column("entity_id", sa.BigInteger(), nullable=False, comment="客户端身份"),
        sa.Column("tags_hash", sa.String(length=64), nullable=False, comment="稳定标签摘要"),
        sa.Column("tags", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False, comment="稳定标签"),
        sa.Column("label_id", sa.BigInteger(), nullable=True, comment="最新展示标签"),
        sa.Column("latest_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="最新有效值"),
        sa.Column("alert_samples", sa.JSON(), nullable=True, comment="告警连续性评估短窗样本"),
        sa.Column("sampled_at", sa.Text(), nullable=True, comment="最后采样时间"),
        sa.Column("status", sa.String(length=24), nullable=False, comment="采样状态"),
        sa.Column("counter_epoch", sa.String(length=128), nullable=True, comment="计数代次"),
        sa.Column("monotonic_ms", sa.BigInteger(), nullable=True, comment="单调时钟毫秒"),
        sa.Column("counter_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="累计值基线"),
        sa.Column(
            "display_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=False, comment="展示累计值"
        ),
        sa.Column(
            "display_base", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=False, comment="展示清零基线"
        ),
        sa.Column("display_reset_at", sa.Text(), nullable=True, comment="展示清零时间"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.Index("ix_metric_series_entity_metric", "entity_id", "metric_name"),
        sa.CheckConstraint("length(tags_hash) = 64", name="ck_metric_series_hash"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_metric_series")),
        sa.UniqueConstraint("metric_name", "entity_id", "tags_hash", name="uq_metric_series_identity"),
    )


def ingest_table():
    return sa.Table(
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


def create_rollups(*, legacy=False):
    key = ["series_id", "resolution_ms", "bucket_start_ms"]
    extra = []
    if legacy:
        key.insert(2, "label_id")
        extra = [
            sa.Column("label_id", sa.BigInteger(), autoincrement=False, nullable=False, comment="展示标签"),
            sa.Column("sum_sq", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=False, comment="数值平方和"),
            sa.Column("first_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="首个数值"),
            sa.Column("last_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="末个数值"),
            sa.Column("digest", sa.LargeBinary(), nullable=True, comment="百分位摘要"),
        ]
    return op.create_table(
        "metric_rollups",
        sa.Column("series_id", sa.BigInteger(), autoincrement=False, nullable=False, comment="指标序列"),
        sa.Column("resolution_ms", sa.BigInteger(), autoincrement=False, nullable=False, comment="聚合粒度毫秒"),
        sa.Column("bucket_start_ms", sa.BigInteger(), autoincrement=False, nullable=False, comment="UTC桶起点毫秒"),
        sa.Column("count", sa.BigInteger(), nullable=False, comment="有效样本数"),
        sa.Column("sum", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=False, comment="数值和"),
        sa.Column("min_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="最小值"),
        sa.Column("max_value", sa.Numeric().with_variant(sa.Text(), "sqlite"), nullable=True, comment="最大值"),
        sa.Column("first_sample_at", sa.Text(), nullable=True, comment="首个有效采样时间"),
        sa.Column("last_sample_at", sa.Text(), nullable=True, comment="末个有效采样时间"),
        sa.Column("coverage_ms", sa.BigInteger(), nullable=False, comment="有效覆盖毫秒"),
        sa.Column("gap_count", sa.Integer(), nullable=False, comment="采样缺口数"),
        sa.Column("error_count", sa.Integer(), nullable=False, comment="采样错误数"),
        sa.Column("reset_count", sa.Integer(), nullable=False, comment="计数重置数"),
        sa.Column("estimated", sa.Boolean(), nullable=False, comment="含区间分摊"),
        sa.CheckConstraint(
            "bucket_start_ms >= 0 AND bucket_start_ms % resolution_ms = 0", name="ck_metric_rollups_bucket"
        ),
        sa.CheckConstraint(
            "count >= 0 AND gap_count >= 0 AND error_count >= 0 AND reset_count >= 0", name="ck_metric_rollups_counts"
        ),
        sa.CheckConstraint("coverage_ms BETWEEN 0 AND resolution_ms", name="ck_metric_rollups_coverage"),
        sa.CheckConstraint("resolution_ms IN (60000,300000,3600000,86400000)", name="ck_metric_rollups_resolution"),
        *extra,
        sa.PrimaryKeyConstraint(*key, name=op.f("pk_metric_rollups")),
    )


def merge_sqlite(rows):
    # MetricDecimal is TEXT on SQLite. Native SUM can round to REAL and MIN/MAX compare lexically.
    first = next(rows)
    result = dict(first)
    total = Decimal(first["sum"])
    for row in rows:
        total += Decimal(row["sum"])
        for field in ("count", "coverage_ms", "gap_count", "error_count", "reset_count"):
            result[field] += row[field]
        result["estimated"] |= row["estimated"]
        for field, choose in (("min_value", min), ("max_value", max)):
            if row[field] is not None:
                result[field] = row[field] if result[field] is None else choose(result[field], row[field], key=Decimal)
        for field, choose in (("first_sample_at", min), ("last_sample_at", max)):
            if row[field] is not None:
                result[field] = row[field] if result[field] is None else choose(result[field], row[field])
    result["sum"] = format(total, "f")
    result["coverage_ms"] = min(result["coverage_ms"], result["resolution_ms"])
    return result


def copy_sqlite(target):
    source = f"FROM metric_rollups_old WHERE series_id NOT IN ({COUNTER_IDS})"
    if op.get_context().as_sql:
        # A duplicate key rolls back the offline script. Run online for exact multi-label merging.
        op.execute(f"INSERT OR ROLLBACK INTO metric_rollups ({COLUMNS}) SELECT {COLUMNS} {source}")
        return
    op.execute(
        f"INSERT INTO metric_rollups ({COLUMNS}) SELECT {COLUMNS} {source} GROUP BY {BUCKET} HAVING count(*) = 1"
    )
    duplicates = f"SELECT {BUCKET} {source} GROUP BY {BUCKET} HAVING count(*) > 1"
    connection = op.get_bind()
    rows = connection.exec_driver_sql(
        f"SELECT {COLUMNS} FROM metric_rollups_old WHERE ({BUCKET}) IN ({duplicates}) ORDER BY {BUCKET}",
        execution_options={"stream_results": True},
    )
    with localcontext() as ctx:
        ctx.prec = 100
        key = itemgetter("series_id", "resolution_ms", "bucket_start_ms")
        merged = (merge_sqlite(group) for _, group in groupby(rows.mappings(), key))
        for batch in batched(merged, 256):
            connection.execute(target.insert(), list(batch))


def upgrade():
    sqlite = op.get_context().dialect.name == "sqlite"
    op.execute(f"DELETE FROM metric_rollup_jobs WHERE series_id IN ({COUNTER_IDS})")
    op.rename_table("metric_rollups", "metric_rollups_old")
    if not sqlite:
        # PostgreSQL keeps the primary key's backing index name when renaming a table.
        op.execute("ALTER TABLE metric_rollups_old RENAME CONSTRAINT pk_metric_rollups TO pk_metric_rollups_old")
    target = create_rollups()
    if sqlite:
        copy_sqlite(target)
        paths = ", ".join(f"'$.overrides.\"{name}\"'" for name in COUNTERS)
        cleaned = f"json_remove(value, {paths})"
    else:
        op.execute(f"""INSERT INTO metric_rollups ({COLUMNS})
            SELECT {BUCKET}, SUM(count), SUM(sum), MIN(min_value), MAX(max_value),
                   MIN(first_sample_at), MAX(last_sample_at), LEAST(resolution_ms, SUM(coverage_ms)),
                   SUM(gap_count), SUM(error_count), SUM(reset_count), BOOL_OR(estimated)
            FROM metric_rollups_old WHERE series_id NOT IN ({COUNTER_IDS}) GROUP BY {BUCKET}""")
        cleaned = "value" + "".join(f" #- '{{overrides,{name}}}'" for name in COUNTERS)
    op.execute(f"UPDATE settings SET value = {cleaned} WHERE key = 'monitoring.metrics' AND value IS NOT NULL")
    op.drop_table("metric_rollups_old")
    op.create_index("ix_metric_rollups_time", "metric_rollups", ["resolution_ms", "bucket_start_ms"])
    with op.batch_alter_table("metric_series", copy_from=series_table()) as batch:
        batch.drop_column("label_id")
    with op.batch_alter_table("metric_ingest_states", copy_from=ingest_table()) as batch:
        batch.drop_column("label_window")
    op.drop_table("metric_labels")


def downgrade():
    op.execute("DELETE FROM metric_rollup_jobs")
    op.drop_table("metric_rollups")
    create_rollups(legacy=True)
    op.create_index("ix_metric_rollups_label_id", "metric_rollups", ["label_id"], unique=False)
    op.create_index(
        "ix_metric_rollups_series_time",
        "metric_rollups",
        ["series_id", "resolution_ms", "bucket_start_ms"],
        unique=False,
    )
    op.create_index("ix_metric_rollups_time", "metric_rollups", ["resolution_ms", "bucket_start_ms"], unique=False)
    op.create_table(
        "metric_labels",
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("labels_hash", sa.String(length=64), nullable=False, comment="展示标签摘要"),
        sa.Column(
            "labels", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False, comment="非身份标签"
        ),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("length(labels_hash) = 64", name="ck_metric_labels_hash"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_metric_labels")),
        sa.UniqueConstraint("labels_hash", name=op.f("uq_metric_labels_labels_hash")),
    )
    digest = hashlib.sha256(b"{}").hexdigest()
    op.execute(f"""INSERT INTO metric_labels (id, labels_hash, labels, created_at, updated_at)
        VALUES (1, '{digest}', '{{}}', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')""")
    op.add_column("metric_series", sa.Column("label_id", sa.BigInteger(), comment="最新展示标签"))
    op.execute("UPDATE metric_series SET label_id = 1")
    op.add_column("metric_ingest_states", sa.Column("label_window", sa.JSON(), comment="展示标签预算窗口"))
