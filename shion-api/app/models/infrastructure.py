from sqlalchemy import Boolean, CheckConstraint, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID
from .enums import DeliveryStatus, LogStatus, NotificationChannel, NotificationLevel, TaskSource, TaskStatus, check_in
from .storage_types import EncryptedJSON, PlainJSON, UTCText


class Log(EntityMixin, Base):
    __tablename__ = "logs"
    __table_args__ = (
        CheckConstraint(check_in("status", LogStatus), name="ck_logs_status"),
        # Paging/retention, pending recovery and per-object history; other filters scan the page window.
        Index("ix_logs_created_at_id", "created_at", "id"),
        Index("ix_logs_status_created_at", "status", "created_at"),
        Index("ix_logs_resource_target_time", "resource", "target_id", "created_at", "id"),
        {"comment": "操作审计"},
    )
    actor_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="操作者")
    actor_name: Mapped[str] = mapped_column(Text, comment="操作者名称")
    action: Mapped[str] = mapped_column(String(64), comment="操作")
    resource: Mapped[str] = mapped_column(String(32), comment="对象类型")
    target_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="对象标识")
    source_ip: Mapped[str | None] = mapped_column(String(45), comment="来源地址")
    status: Mapped[str] = mapped_column(String(16), comment="结果")
    http_status: Mapped[int | None] = mapped_column(Integer, comment="响应状态")
    details: Mapped[dict] = mapped_column(PlainJSON(), default=dict, comment="详情（白名单元数据）")


class Task(EntityMixin, Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint(check_in("status", TaskStatus), name="ck_tasks_status"),
        CheckConstraint(check_in("source", TaskSource), name="ck_tasks_source"),
        Index("ix_tasks_status_created_at", "status", "created_at"),
        Index("ix_tasks_kind_created_at", "kind", "created_at"),
        Index("ix_tasks_schedule_id_created_at", "schedule_id", "created_at"),
        Index("ix_tasks_log_id", "log_id"),
        Index("ix_tasks_actor_id", "actor_id"),
        Index("ix_tasks_parent_id", "parent_id"),
        Index("ix_tasks_lock_key_status", "lock_key", "status"),
        CheckConstraint(
            "finished_at IS NULL OR started_at IS NULL OR finished_at >= started_at",
            name="ck_tasks_finished",
        ),
        {"comment": "后台任务"},
    )
    kind: Mapped[str] = mapped_column(String(64), comment="类型")
    source: Mapped[str] = mapped_column(String(16), comment="来源")
    actor_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="发起人")
    log_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="审计记录")
    schedule_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="定时配置")
    parent_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="原任务")
    lock_key: Mapped[str | None] = mapped_column(String(128), comment="互斥标识")
    status: Mapped[str] = mapped_column(String(16), comment="状态")
    payload: Mapped[dict] = mapped_column(EncryptedJSON("tasks.payload"), default=dict, comment="参数")
    result: Mapped[dict] = mapped_column(EncryptedJSON("tasks.result"), default=dict, comment="结果")
    error_code: Mapped[str | None] = mapped_column(String(64), comment="错误码")
    error_message: Mapped[str | None] = mapped_column(Text, comment="错误摘要（已脱敏）")
    started_at: Mapped[str | None] = mapped_column(UTCText(), comment="开始时间")
    finished_at: Mapped[str | None] = mapped_column(UTCText(), comment="结束时间")


class Schedule(EntityMixin, Base):
    __tablename__ = "schedules"
    __table_args__ = (
        CheckConstraint("interval_seconds >= 60", name="ck_schedules_interval_seconds"),
        Index("ix_schedules_enabled_next_run_at", "enabled", "next_run_at"),
        {"comment": "定时配置"},
    )
    key: Mapped[str] = mapped_column(String(64), unique=True, comment="标识")
    name: Mapped[str] = mapped_column(Text, comment="名称")
    kind: Mapped[str] = mapped_column(String(64), comment="任务类型")
    enabled: Mapped[bool] = mapped_column(Boolean, comment="启用状态")
    interval_seconds: Mapped[int] = mapped_column(Integer, comment="间隔（秒）")
    next_run_at: Mapped[str | None] = mapped_column(UTCText(), comment="下次执行时间")
    last_run_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近触发时间")


class Setting(EntityMixin, Base):
    __tablename__ = "settings"
    __table_args__ = ({"comment": "系统设置"},)
    key: Mapped[str] = mapped_column(String(128), unique=True, comment="配置键")
    value: Mapped[dict | None] = mapped_column(PlainJSON(), comment="配置值（不含密钥字段）")
    secret: Mapped[dict | None] = mapped_column(EncryptedJSON("settings.secret"), comment="密钥字段密文")


class Notification(EntityMixin, Base):
    __tablename__ = "notifications"
    __table_args__ = (
        CheckConstraint(check_in("channel", NotificationChannel), name="ck_notifications_channel"),
        CheckConstraint(check_in("level", NotificationLevel), name="ck_notifications_level"),
        Index("ix_notifications_channel_created_at", "channel", "created_at"),
        Index("ix_notifications_event_key", "event_key"),
        CheckConstraint(check_in("delivery_status", DeliveryStatus), name="ck_notifications_delivery_status"),
        {"comment": "通知"},
    )
    event_key: Mapped[str] = mapped_column(String(128), comment="事件标识")
    dedupe_key: Mapped[str] = mapped_column(String(192), unique=True, comment="去重标识")
    channel: Mapped[str] = mapped_column(String(16), comment="渠道")
    level: Mapped[str] = mapped_column(String(16), comment="级别")
    title: Mapped[str] = mapped_column(Text, comment="标题")
    body: Mapped[str] = mapped_column(Text, comment="内容")
    resource: Mapped[str | None] = mapped_column(String(32), comment="对象类型")
    target_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="对象标识")
    delivery_status: Mapped[str] = mapped_column(String(16), default="pending", comment="投递状态")
    delivery_error: Mapped[str | None] = mapped_column(Text, comment="投递失败说明")
    sent_at: Mapped[str | None] = mapped_column(UTCText(), comment="发送时间")
    suppressed_reason: Mapped[str | None] = mapped_column(Text, comment="跳过投递的原因码")
