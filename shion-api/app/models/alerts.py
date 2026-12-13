from decimal import Decimal

from sqlalchemy import JSON, Boolean, CheckConstraint, Index, Integer, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, EntityMixin, SnowflakeID
from app.models.enums import AlertEventStatus, AlertOperator, AlertStateStatus, check_in

from .storage_types import MetricDecimal, PlainJSON, UTCText


class AlertRule(EntityMixin, Base):
    __tablename__ = "alert_rules"
    __table_args__ = (
        CheckConstraint(check_in("operator", AlertOperator), name="ck_alert_rules_operator"),
        CheckConstraint(
            "duration IN (0,60,180,300,600) AND recovery IN (0,60,180,300,600)",
            name="ck_alert_rules_duration",
        ),
        CheckConstraint(
            "CAST(threshold AS NUMERIC) >= 0 AND CAST(threshold AS NUMERIC) <= 1000000000000000000000000",
            name="ck_alert_rules_threshold",
        ),
        Index("uq_alert_rules_name_ci", text("lower(name)"), unique=True),
        {"comment": "告警规则"},
    )
    name: Mapped[str] = mapped_column(Text, comment="名称")
    revision: Mapped[str] = mapped_column(SnowflakeID(), comment="配置修订 ID")
    enabled: Mapped[bool] = mapped_column(Boolean, comment="启用标记")
    metric: Mapped[str] = mapped_column(Text, comment="告警指标标识")
    client_ids: Mapped[list] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"), comment="适用客户端 ID（空列表表示全部）"
    )
    operator: Mapped[str] = mapped_column(Text, comment="阈值比较运算")
    threshold: Mapped[Decimal] = mapped_column(MetricDecimal(), comment="告警阈值（单位由指标决定）")
    duration: Mapped[int] = mapped_column(Integer, comment="持续触发时长（秒）")
    recovery: Mapped[int] = mapped_column(Integer, comment="持续恢复时长（秒）")
    notification_templates: Mapped[dict | None] = mapped_column(PlainJSON(), comment="告警通知模板")


class AlertState(EntityMixin, Base):
    __tablename__ = "alert_states"
    __table_args__ = (
        UniqueConstraint("rule_id", "client_id", "dimension"),
        CheckConstraint(check_in("status", AlertStateStatus), name="ck_alert_states_status"),
        Index("ix_alert_states_client_id", "client_id"),
        {"comment": "告警评估状态"},
    )
    rule_id: Mapped[str] = mapped_column(SnowflakeID(), comment="告警规则 ID")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    dimension: Mapped[str] = mapped_column(Text, comment="告警维度标识")
    since: Mapped[str | None] = mapped_column(UTCText(), comment="触发条件首次满足时间")
    healthy_since: Mapped[str | None] = mapped_column(UTCText(), comment="恢复条件首次满足时间")
    last_sample: Mapped[str | None] = mapped_column(UTCText(), comment="最近已评估样本时间")
    last_check: Mapped[str | None] = mapped_column(UTCText(), comment="最近检查时间")
    event_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="关联告警事件 ID")
    status: Mapped[str] = mapped_column(Text, comment="状态")


class AlertEvent(EntityMixin, Base):
    __tablename__ = "alert_events"
    __table_args__ = (
        CheckConstraint(check_in("status", AlertEventStatus), name="ck_alert_events_status"),
        CheckConstraint(
            "(status = 'firing' AND closed_at IS NULL) OR (status IN ('closed','recovered') AND closed_at IS NOT NULL)",
            name="ck_alert_events_closed",
        ),
        Index("ix_alert_events_rule_status", "rule_id", "status"),
        Index("ix_alert_events_client_status", "client_id", "status"),
        {"comment": "告警事件"},
    )
    rule_id: Mapped[str] = mapped_column(SnowflakeID(), comment="告警规则 ID")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    rule_name: Mapped[str] = mapped_column(Text, comment="规则名称快照")
    client_name: Mapped[str] = mapped_column(Text, comment="客户端名称快照")
    metric: Mapped[str] = mapped_column(Text, comment="告警指标标识")
    dimension: Mapped[str] = mapped_column(Text, comment="告警维度标识")
    value: Mapped[str] = mapped_column(Text, comment="触发值快照（离线事件为状态文本）")
    recovery_value: Mapped[str | None] = mapped_column(Text, comment="恢复值快照")
    condition: Mapped[str] = mapped_column(Text, comment="触发条件快照")
    status: Mapped[str] = mapped_column(Text, comment="状态")
    closed_at: Mapped[str | None] = mapped_column(UTCText(), comment="事件关闭时间")
    close_reason: Mapped[str | None] = mapped_column(Text, comment="配置变更关闭原因")
    trigger_processed: Mapped[bool] = mapped_column(Boolean, comment="触发通知已登记或跳过")
    recovery_processed: Mapped[bool] = mapped_column(Boolean, comment="恢复通知已登记或跳过")
    notification_templates: Mapped[dict | None] = mapped_column(PlainJSON(), comment="触发时通知模板快照")
