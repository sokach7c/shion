from typing import Any

from sqlalchemy import CheckConstraint, Index, Integer, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, EntityMixin

from .storage_types import EncryptedJSON, PlainJSON, UTCText


class ClashTemplate(EntityMixin, Base):
    __tablename__ = "clash_templates"
    __table_args__ = (
        Index("uq_clash_templates_name_ci", text("lower(name)"), unique=True),
        {"comment": "Clash 模板"},
    )
    name: Mapped[str] = mapped_column(Text, comment="模板名称")
    description: Mapped[str] = mapped_column(Text, default="", comment="模板说明")
    version: Mapped[int] = mapped_column(Integer, default=1, server_default=text("1"), comment="并发版本号")
    config: Mapped[dict[str, Any]] = mapped_column(EncryptedJSON("clash.config"), comment="模板配置密文")


class ClashSubscription(EntityMixin, Base):
    __tablename__ = "clash_subscriptions"
    __table_args__ = (
        CheckConstraint(
            "auto_update_interval IS NULL OR auto_update_interval BETWEEN 360 AND 31536000",
            name="ck_clash_subscriptions_auto_update_interval",
        ),
        CheckConstraint("version >= 1", name="ck_clash_subscriptions_version"),
        CheckConstraint(
            "external_failure_count >= 0 AND node_quota_failure_count >= 0",
            name="ck_clash_subscriptions_failures",
        ),
        CheckConstraint(
            "last_node_quota_actual IS NULL OR last_node_quota_actual >= 0",
            name="ck_clash_subscriptions_quota",
        ),
        CheckConstraint(
            "last_node_quota_limit IS NULL OR last_node_quota_limit > 0",
            name="ck_clash_subscriptions_limit",
        ),
        Index("uq_clash_subscriptions_name_ci", text("lower(name)"), unique=True),
        {"comment": "Clash 订阅"},
    )
    name: Mapped[str] = mapped_column(Text, comment="订阅名称")
    urls: Mapped[list[str]] = mapped_column(EncryptedJSON("clash.urls"), comment="订阅源地址密文")
    nodes: Mapped[list[dict[str, Any]]] = mapped_column(EncryptedJSON("clash.nodes"), comment="节点快照密文")
    config: Mapped[dict[str, Any]] = mapped_column(EncryptedJSON("clash.config"), comment="订阅生成配置密文")
    subscription_info: Mapped[dict[str, Any]] = mapped_column(PlainJSON(), comment="上游订阅信息")
    auto_update_interval: Mapped[int | None] = mapped_column(Integer, comment="刷新周期（秒）")
    cache_expires_at: Mapped[str | None] = mapped_column(UTCText(), comment="生成缓存的到期时间")
    last_accessed_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近访问时间")
    last_updated_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近成功刷新时间")
    version: Mapped[int] = mapped_column(Integer, default=1, comment="并发版本号")
    external_failure_count: Mapped[int] = mapped_column(Integer, default=0, comment="连续外部抓取失败次数")
    failure_source_state: Mapped[dict[str, Any] | None] = mapped_column(
        EncryptedJSON("clash.failure_source_state"), comment="失败源状态密文"
    )
    last_failed_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近失败时间")
    last_attempted_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近刷新尝试时间")
    node_quota_failure_count: Mapped[int] = mapped_column(Integer, default=0, comment="连续节点配额超限次数")
    last_node_quota_exceeded_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近节点配额超限时间")
    last_node_quota_actual: Mapped[int | None] = mapped_column(Integer, comment="最近超限时实际节点数")
    last_node_quota_limit: Mapped[int | None] = mapped_column(Integer, comment="最近超限时配置的节点上限")
    disabled_at: Mapped[str | None] = mapped_column(UTCText(), comment="自动刷新被停用的时间")
    disabled_reason: Mapped[str | None] = mapped_column(Text, comment="自动刷新停用原因")
    disabled_previous_interval: Mapped[int | None] = mapped_column(Integer, comment="停用前刷新周期（秒）")
