from decimal import Decimal
from enum import StrEnum

from sqlalchemy import BigInteger, Boolean, CheckConstraint, Index, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID, TimestampMixin
from .enums import check_in
from .storage_types import BusinessDecimal, EncryptedJSON, EncryptedText, PlainJSON, UTCText


class TrafficMode(StrEnum):
    ONEWAY = "oneway"
    TWOWAY = "twoway"


class TrafficDirection(StrEnum):
    UPLOAD = "upload"
    DOWNLOAD = "download"
    TOTAL = "total"


class UsageState(StrEnum):
    ACTIVE = "active"
    PENDING = "pending"
    EXPIRED = "expired"
    EXHAUSTED = "exhausted"
    REVOKED = "revoked"
    STORAGE_ERROR = "storage_error"


class InboundLimitColumns:
    """套餐入站规则与直绑入站共用的限额列；接口以 GiB 表示额度，换算在 schemas/服务层完成。"""

    traffic_limit_bytes: Mapped[int] = mapped_column(BigInteger, comment="流量额度（字节；0 不限）")
    speed_limit_mbps: Mapped[Decimal] = mapped_column(BusinessDecimal(9), comment="限速（Mbps；0 不限）")
    connection_limit: Mapped[int] = mapped_column(Integer, comment="连接数上限（0 不限）")
    ip_limit: Mapped[int] = mapped_column(Integer, default=0, comment="历史来源 IP 上限")
    ip_filter: Mapped[dict] = mapped_column(
        PlainJSON(), default=lambda: {"mode": "off", "entries": []}, comment="来源 IP 名单"
    )
    multiplier: Mapped[Decimal] = mapped_column(BusinessDecimal(7), comment="计费倍率")
    traffic_direction: Mapped[str] = mapped_column(String(16), comment="计费流量方向")


class GrantPeriodColumns:
    """用户套餐分配与直绑入站共用的授权期限列。"""

    enabled: Mapped[bool] = mapped_column(Boolean, comment="启用标记")
    starts_at: Mapped[str] = mapped_column(UTCText(), comment="生效时间")
    expires_at: Mapped[str] = mapped_column(UTCText(), comment="到期时间")
    is_reset: Mapped[bool] = mapped_column(Boolean, comment="启用每月重置")
    reset_day: Mapped[int] = mapped_column(Integer, comment="每月重置日（1–31）")


def period_checks(table: str) -> tuple[CheckConstraint, ...]:
    return (CheckConstraint("expires_at > starts_at", name=f"ck_{table}_period"),)


def limit_checks(table: str) -> tuple[CheckConstraint, ...]:
    return (CheckConstraint(check_in("traffic_direction", TrafficDirection), name=f"ck_{table}_direction"),)


class Plan(EntityMixin, Base):
    __tablename__ = "plans"
    __table_args__ = (
        Index("uq_plans_name_ci", text("lower(name)"), unique=True),
        CheckConstraint(check_in("traffic_mode", TrafficMode), name="ck_plans_mode"),
        {"comment": "套餐"},
    )
    name: Mapped[str] = mapped_column(String(120), comment="名称")
    description: Mapped[str] = mapped_column(Text, comment="说明")
    group_name: Mapped[str] = mapped_column(String(120), comment="分组名称")
    is_favorite: Mapped[bool] = mapped_column(Boolean, comment="收藏标记")
    cycle_days: Mapped[int] = mapped_column(Integer, comment="套餐周期（天）")
    is_reset: Mapped[bool] = mapped_column(Boolean, comment="启用每月重置")
    reset_day: Mapped[int] = mapped_column(Integer, comment="每月重置日（1–31）")
    traffic_mode: Mapped[str] = mapped_column(String(16), comment="流量计费模式")


class PlanInbound(InboundLimitColumns, EntityMixin, Base):
    __tablename__ = "plan_inbounds"
    __table_args__ = (
        UniqueConstraint("plan_id", "inbound_id"),
        Index("ix_plan_inbounds_inbound_id", "inbound_id"),
        *limit_checks("plan_inbounds"),
        CheckConstraint(check_in("traffic_mode", TrafficMode, nullable=True), name="ck_plan_inbounds_mode"),
        {"comment": "套餐入站规则"},
    )
    plan_id: Mapped[str] = mapped_column(SnowflakeID(), comment="套餐 ID")
    inbound_id: Mapped[str] = mapped_column(SnowflakeID(), comment="稳定入站 ID")
    traffic_mode: Mapped[str | None] = mapped_column(String(16), comment="流量计费模式")


class UserPlan(GrantPeriodColumns, EntityMixin, Base):
    __tablename__ = "user_plans"
    __table_args__ = (
        UniqueConstraint("user_id"),
        Index("ix_user_plans_plan_id", "plan_id"),
        *period_checks("user_plans"),
        {"comment": "用户套餐关联"},
    )
    user_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户 ID")
    plan_id: Mapped[str] = mapped_column(SnowflakeID(), comment="套餐 ID")


class UserPlanOverride(EntityMixin, Base):
    __tablename__ = "user_plan_overrides"
    __table_args__ = (
        UniqueConstraint("assignment_id", "inbound_id"),
        Index("ix_user_plan_overrides_inbound_id", "inbound_id"),
        {"comment": "用户入站限制覆盖"},
    )
    assignment_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户套餐关联 ID")
    inbound_id: Mapped[str] = mapped_column(SnowflakeID(), comment="稳定入站 ID")
    traffic_limit_bytes: Mapped[int | None] = mapped_column(
        BigInteger, comment="流量额度（字节；0 不限）；NULL 继承套餐"
    )
    speed_limit_mbps: Mapped[Decimal | None] = mapped_column(
        BusinessDecimal(9), comment="限速（Mbps；0 不限）；NULL 继承套餐"
    )
    ip_limit: Mapped[int | None] = mapped_column(Integer, comment="历史 IP 上限覆盖")
    ip_filter: Mapped[dict | None] = mapped_column(PlainJSON(), comment="来源 IP 名单覆盖")
    connection_limit: Mapped[int | None] = mapped_column(Integer, comment="连接数上限（0 不限）；NULL 继承套餐")


class PlanUsage(EntityMixin, Base):
    __tablename__ = "plan_usage"
    __table_args__ = (
        UniqueConstraint("user_id", "inbound_id"),
        Index("ix_plan_usage_inbound_id", "inbound_id"),
        CheckConstraint("remainder BETWEEN 0 AND 9999", name="ck_plan_usage_remainder"),
        CheckConstraint("connections BETWEEN 0 AND 1000000", name="ck_plan_usage_connections"),
        CheckConstraint(
            "CAST(uplink AS NUMERIC) >= 0 AND CAST(downlink AS NUMERIC) >= 0 AND CAST(billed_bytes AS NUMERIC) >= 0",
            name="ck_plan_usage_bytes",
        ),
        CheckConstraint(check_in("state", UsageState), name="ck_plan_usage_state"),
        {"comment": "用户入站计费账本"},
    )
    user_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户 ID")
    inbound_id: Mapped[str] = mapped_column(SnowflakeID(), comment="稳定入站 ID")
    reset_sequence: Mapped[str | None] = mapped_column(SnowflakeID(), comment="请求重置序号")
    remainder: Mapped[int] = mapped_column(BigInteger, default=0, comment="计费小数余量")
    report_sequence: Mapped[int] = mapped_column(BigInteger, default=0, comment="最近账本报告序号（Agent 单调计数）")
    uplink: Mapped[int] = mapped_column(BigInteger, comment="累计上传字节数")
    downlink: Mapped[int] = mapped_column(BigInteger, comment="累计下载字节数")
    billed_bytes: Mapped[int] = mapped_column(BigInteger, comment="累计计费字节数")
    period_start: Mapped[str | None] = mapped_column(UTCText(), comment="计费周期起点（待确认时为空）")
    next_reset: Mapped[str | None] = mapped_column(UTCText(), comment="下次重置时间（待确认时为空）")
    state: Mapped[str] = mapped_column(String(16), comment="授权执行状态")
    connections: Mapped[int] = mapped_column(Integer, comment="当前连接数")
    applied_reset_sequence: Mapped[str | None] = mapped_column(SnowflakeID(), comment="已确认重置序号")
    reported_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近回执时间")


class RetiredLedger(Base):
    __tablename__ = "retired_ledgers"
    __table_args__ = {"comment": "禁止旧账本代次重新绑定"}
    client_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, comment="客户端 ID")
    generation: Mapped[str] = mapped_column(String(32), primary_key=True, comment="已退役流量账本代次")


class ClientAuthorization(TimestampMixin, Base):
    __tablename__ = "client_authorizations"
    __table_args__ = (
        CheckConstraint("length(digest) = 64", name="ck_client_authorizations_digest"),
        {"comment": "客户端授权版本"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="客户端 ID")
    revision: Mapped[str] = mapped_column(SnowflakeID(), comment="配置修订 ID")
    digest: Mapped[str] = mapped_column(String(64), comment="配置 SHA256 摘要")
    payload: Mapped[dict] = mapped_column(EncryptedJSON("plans.authorization"), comment="加密授权载荷")
    report: Mapped[dict] = mapped_column(PlainJSON(), comment="执行回执")


class UserInbound(GrantPeriodColumns, InboundLimitColumns, EntityMixin, Base):
    __tablename__ = "user_inbounds"
    __table_args__ = (
        UniqueConstraint("user_id", "inbound_id"),
        Index("ix_user_inbounds_inbound_id", "inbound_id"),
        *period_checks("user_inbounds"),
        *limit_checks("user_inbounds"),
        CheckConstraint(check_in("traffic_mode", TrafficMode), name="ck_user_inbounds_mode"),
        {"comment": "用户直接入站授权"},
    )
    user_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户 ID")
    inbound_id: Mapped[str] = mapped_column(SnowflakeID(), comment="稳定入站 ID")
    traffic_mode: Mapped[str] = mapped_column(String(16), comment="流量计费模式")


class UserCredential(TimestampMixin, Base):
    __tablename__ = "user_credentials"
    __table_args__ = (CheckConstraint("version >= 0", name="ck_user_credentials_version"),)
    user_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="用户 ID")
    version: Mapped[int] = mapped_column(Integer, default=0, comment="凭据版本")


class PortalCredential(TimestampMixin, Base):
    __tablename__ = "portal_credentials"
    user_id: Mapped[str] = mapped_column(SnowflakeID(), primary_key=True, autoincrement=False, comment="用户 ID")
    token: Mapped[str] = mapped_column(EncryptedText("portal.token"), comment="门户访问凭据密文")
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, comment="访问凭据摘要")
