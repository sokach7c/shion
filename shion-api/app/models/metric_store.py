"""Generic metric identities, durable samples and aggregation progress."""

from decimal import Decimal

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID, TimestampMixin
from .storage_types import MetricDecimal, UTCText


class MetricSeries(EntityMixin, Base):
    __tablename__ = "metric_series"
    metric_name: Mapped[str] = mapped_column(String(191), comment="指标名称")
    entity_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端身份")
    tags_hash: Mapped[str] = mapped_column(String(64), comment="稳定标签摘要")
    tags: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), comment="稳定标签")
    label_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="最新展示标签")
    latest_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="最新有效值")
    alert_samples: Mapped[list | None] = mapped_column(JSON, comment="告警连续性评估短窗样本")
    sampled_at: Mapped[str | None] = mapped_column(UTCText(), comment="最后采样时间")
    status: Mapped[str] = mapped_column(String(24), default="pending", comment="采样状态")
    counter_epoch: Mapped[str | None] = mapped_column(String(128), comment="计数代次")
    monotonic_ms: Mapped[int | None] = mapped_column(BigInteger, comment="单调时钟毫秒")
    counter_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="累计值基线")
    display_value: Mapped[Decimal] = mapped_column(MetricDecimal(), default=Decimal(0), comment="展示累计值")
    display_base: Mapped[Decimal] = mapped_column(MetricDecimal(), default=Decimal(0), comment="展示清零基线")
    display_reset_at: Mapped[str | None] = mapped_column(UTCText(), comment="展示清零时间")
    __table_args__ = (
        UniqueConstraint("metric_name", "entity_id", "tags_hash", name="uq_metric_series_identity"),
        Index("ix_metric_series_entity_metric", "entity_id", "metric_name"),
        CheckConstraint("length(tags_hash) = 64", name="ck_metric_series_hash"),
    )


class MetricLabels(EntityMixin, Base):
    __tablename__ = "metric_labels"
    labels_hash: Mapped[str] = mapped_column(String(64), unique=True, comment="展示标签摘要")
    labels: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), comment="非身份标签")
    __table_args__ = (CheckConstraint("length(labels_hash) = 64", name="ck_metric_labels_hash"),)


class MetricRollup(Base):
    """High-volume time buckets keyed by their natural identity: no surrogate ID or timestamps."""

    __tablename__ = "metric_rollups"
    series_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="指标序列")
    resolution_ms: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False, comment="聚合粒度毫秒"
    )
    label_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="展示标签")
    bucket_start_ms: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False, comment="UTC桶起点毫秒"
    )
    count: Mapped[int] = mapped_column(BigInteger, default=0, comment="有效样本数")
    sum: Mapped[Decimal] = mapped_column(MetricDecimal(), default=Decimal(0), comment="数值和")
    sum_sq: Mapped[Decimal] = mapped_column(MetricDecimal(), default=Decimal(0), comment="数值平方和")
    min_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="最小值")
    max_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="最大值")
    first_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="首个数值")
    last_value: Mapped[Decimal | None] = mapped_column(MetricDecimal(), comment="末个数值")
    first_sample_at: Mapped[str | None] = mapped_column(UTCText(), comment="首个有效采样时间")
    last_sample_at: Mapped[str | None] = mapped_column(UTCText(), comment="末个有效采样时间")
    digest: Mapped[bytes | None] = mapped_column(LargeBinary, comment="百分位摘要")
    coverage_ms: Mapped[int] = mapped_column(BigInteger, default=0, comment="有效覆盖毫秒")
    gap_count: Mapped[int] = mapped_column(Integer, default=0, comment="采样缺口数")
    error_count: Mapped[int] = mapped_column(Integer, default=0, comment="采样错误数")
    reset_count: Mapped[int] = mapped_column(Integer, default=0, comment="计数重置数")
    estimated: Mapped[bool] = mapped_column(Boolean, default=False, comment="含区间分摊")
    __table_args__ = (
        Index("ix_metric_rollups_time", "resolution_ms", "bucket_start_ms"),
        Index("ix_metric_rollups_series_time", "series_id", "resolution_ms", "bucket_start_ms"),
        Index("ix_metric_rollups_label_id", "label_id"),
        CheckConstraint("resolution_ms IN (60000,300000,3600000,86400000)", name="ck_metric_rollups_resolution"),
        CheckConstraint(
            "bucket_start_ms >= 0 AND bucket_start_ms % resolution_ms = 0", name="ck_metric_rollups_bucket"
        ),
        CheckConstraint("coverage_ms BETWEEN 0 AND resolution_ms", name="ck_metric_rollups_coverage"),
        CheckConstraint(
            "count >= 0 AND gap_count >= 0 AND error_count >= 0 AND reset_count >= 0", name="ck_metric_rollups_counts"
        ),
    )


class MetricIngestState(TimestampMixin, Base):
    __tablename__ = "metric_ingest_states"
    label_window: Mapped[dict | None] = mapped_column(JSON, comment="展示标签预算窗口")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="客户端")
    config_revision: Mapped[str] = mapped_column(SnowflakeID(), comment="目标配置修订")
    applied_revision: Mapped[str | None] = mapped_column(SnowflakeID(), comment="确认配置修订")
    report_epoch: Mapped[str | None] = mapped_column(String(36), comment="上报代次")
    last_sequence: Mapped[int | None] = mapped_column(BigInteger, comment="提交序号")
    payload_hash: Mapped[str | None] = mapped_column(String(64), comment="提交批次摘要")
    committed_at: Mapped[str | None] = mapped_column(UTCText(), comment="提交时间")
    group_status: Mapped[dict] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"), default=dict, comment="采集组状态"
    )
    __table_args__ = (CheckConstraint("last_sequence IS NULL OR last_sequence > 0", name="ck_metric_ingest_sequence"),)


class MetricMaintenanceState(EntityMixin, Base):
    __tablename__ = "metric_maintenance_states"
    job_key: Mapped[str] = mapped_column(String(191), unique=True, comment="维护任务标识")
    cursor: Mapped[dict] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"), default=dict, comment="持久化处理边界"
    )
    completed_at: Mapped[str | None] = mapped_column(UTCText(), comment="完成时间")
    error_code: Mapped[str | None] = mapped_column(String(64), comment="脱敏错误代码")


class MetricRollupJob(Base):
    """Durable dirty parent buckets; processed finest resolution first, oldest bucket first."""

    __tablename__ = "metric_rollup_jobs"
    series_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="指标序列")
    resolution_ms: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False, comment="待重建粒度毫秒"
    )
    bucket_start_ms: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False, comment="待重建桶起点"
    )
    __table_args__ = (
        Index("ix_metric_rollup_jobs_order", "resolution_ms", "bucket_start_ms"),
        CheckConstraint("resolution_ms IN (300000,3600000,86400000)", name="ck_metric_rollup_jobs_resolution"),
    )
