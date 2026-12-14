"""审计、任务与通知投递记录的响应模型（与对应表的列一一对应）。"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr


class Page[T](BaseModel):
    items: list[T]
    total: int
    page: int
    size: int


class Record(BaseModel):
    id: str
    created_at: str
    updated_at: str


class LogRecord(Record):
    actor_id: str | None
    actor_name: str
    action: str
    resource: str
    target_id: str | None
    source_ip: str | None
    status: str
    http_status: int | None
    details: dict[str, Any]


class TaskRecord(Record):
    kind: str
    source: str
    actor_id: str | None
    log_id: str | None
    schedule_id: str | None
    parent_id: str | None
    lock_key: str | None
    status: str
    payload: dict[str, Any]
    result: dict[str, Any]
    error_code: str | None
    error_message: str | None
    started_at: str | None
    finished_at: str | None


class DeliveryRecord(Record):
    event_key: str
    dedupe_key: str
    user_id: str | None = None
    channel: str
    level: str
    title: str
    body: str
    resource: str | None
    target_id: str | None
    read_at: str | None = None
    sent_at: str | None
    delivery_status: Literal["pending", "sent", "failed", "suppressed"]
    delivery_reason: str | None
    suppressed_reason: str | None


class TaskCreated(BaseModel):
    task_id: str


class SystemIssue(BaseModel):
    id: str
    category: Literal["alert", "certificate", "system"]
    severity: Literal["error", "warning"]
    title: str
    summary: str
    occurred_at: str | None = None
    href: str


class NotificationInbox(BaseModel):
    task_errors: list[TaskRecord]
    active_tasks: list[TaskRecord]
    issues: list[SystemIssue]


class NotificationTestResult(BaseModel):
    message: str


class NotificationSettings(BaseModel):
    notifications_enabled: bool
    alert_notifications_enabled: bool
    offline_notifications_enabled: bool
    task_notifications_enabled: bool

    bark_enabled: bool
    bark_url: str
    bark_key_configured: bool


class NotificationSettingsUpdate(BaseModel):
    """只提交需要修改的项；`bark_key` 留空保留原值，`clear_bark_key` 显式清除。"""

    model_config = ConfigDict(extra="forbid")
    notifications_enabled: StrictBool | None = None
    alert_notifications_enabled: StrictBool | None = None
    offline_notifications_enabled: StrictBool | None = None
    task_notifications_enabled: StrictBool | None = None
    bark_enabled: StrictBool | None = None
    bark_url: StrictStr | None = Field(default=None, max_length=2048)
    bark_key: StrictStr | None = Field(default=None, max_length=2048)
    clear_bark_key: StrictBool | None = None
