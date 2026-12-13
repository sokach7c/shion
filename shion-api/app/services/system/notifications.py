"""外部通知：渠道接口、通知设置、通知记录与投递；凭据仅在发送时读取。"""

from __future__ import annotations

import asyncio
import unicodedata
from functools import partial
from typing import Protocol

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound
from app.common.urls import http_url
from app.core.database import Database
from app.core.safe_fetch import FetchError, post_json
from app.models import Notification, Task
from app.models.base import new_uuid, utc_now
from app.schemas.persistent_settings import NotificationConfig
from app.services.system import settings as settings_service
from app.services.system.tasks import TaskFailure, TaskState

CATEGORY_SETTINGS = {
    "alert": "alert_notifications_enabled",
    "offline": "offline_notifications_enabled",
    "task": "task_notifications_enabled",
}
SUPPRESSION_LABELS = {
    "notifications_disabled": "通知总开关已关闭",
    "category_disabled": "此类通知已关闭",
    "channel_disabled": "Bark 已关闭",
    "channel_unconfigured": "Bark 设备密钥未配置",
    "event_closed": "规则或资源变更，告警已关闭",
    "trigger_suppressed": "触发通知已跳过，不单独发送恢复通知",
    "registration_failed": "告警通知渲染或登记失败",
    "recovery_dispatched": "恢复通知已开始投递，不补发过期的触发通知",
}


def message_text(value, limit):
    if not isinstance(value, str):
        raise ValueError("通知内容必须为文本")
    value = value.strip()
    if not value or not any(unicodedata.category(c)[0] not in {"C", "Z"} for c in value):
        raise ValueError("通知内容不能为空")
    if len(value) > limit:
        raise ValueError("通知内容超出长度限制")
    return value


def suppression_reason(config, category):
    if category != "test":
        if not config["notifications_enabled"]:
            return "notifications_disabled"
        if not config[CATEGORY_SETTINGS[category]]:
            return "category_disabled"
    if not config["bark_enabled"]:
        return "channel_disabled"
    if not (config.get("bark_key") or config.get("bark_key_configured")):
        return "channel_unconfigured"
    return None


def delivery_info(notice, task, processed=False):
    if notice is None:
        return {"status": "unknown" if processed else "pending", "reason": None, "task_id": None, "sent_at": None}
    status = (
        "sent"
        if notice.sent_at
        else "suppressed"
        if notice.suppressed_reason
        else task.status
        if task and task.status != "succeeded"
        else "unknown"
        if task
        else "pending"
    )
    return {
        "status": status,
        "reason": SUPPRESSION_LABELS.get(notice.suppressed_reason)
        if notice.suppressed_reason
        else (task.error_message if task else None),
        "task_id": notice.task_id,
        "sent_at": notice.sent_at,
    }


class Channel(Protocol):
    async def send(self, message: dict[str, str], config: dict) -> None: ...


class BarkChannel:
    async def send(self, message: dict[str, str], config: dict) -> None:
        if not config["bark_key"] or not config["bark_enabled"]:
            raise ValueError("Bark 未配置或未启用")
        result = await post_json(
            config["bark_url"].rstrip("/") + "/push", {"device_key": config["bark_key"], **message}
        )
        if not isinstance(result, dict) or result.get("code") != 200:
            logger.warning("Bark 投递被服务端拒绝")
            raise ValueError("Bark 拒绝投递")


class NotificationState:
    """Bark 等外部通知：全局设置（敏感值加密）、通知记录与投递任务。"""

    def __init__(self, db: Database, tasks: TaskState):
        self.db = db
        self.tasks = tasks
        self.delivery_lock = asyncio.Lock()
        self.channels: dict[str, Channel] = {"bark": BarkChannel()}
        tasks.register(
            "notification.bark",
            partial(bark, self),
            label="Bark 通知投递",
            retryable=True,
            scope=lambda payload: payload.get("notification_id", ""),
            attach=attach_delivery,
        )
        tasks.on_unfinished(partial(task_unfinished, self))


async def attach_delivery(db: AsyncSession, row):
    """投递任务关联通知记录；已发送、已按策略跳过或已结束告警的触发通知不补发。"""
    notice = await db.get(Notification, row.payload["notification_id"])
    if notice is None or notice.channel != "bark":
        raise NotFound("Bark 通知不存在")
    if notice.sent_at is not None:
        raise Conflict("通知已经发送")
    if notice.suppressed_reason:
        raise Conflict("该通知已按策略跳过，不支持补发")
    notice.task_id = row.id


async def task_unfinished(state: NotificationState, task_id, kind, title, body):
    if kind != "notification.bark" and not state.tasks.closing:  # 不递归推送投递失败
        await deliver(
            state,
            await notify(state, task_id, title, body, "error", category="task", target_id=task_id),
        )


async def recover(state: NotificationState):
    """进程启动：尚未创建投递任务的 Bark 通知记为中断，需人工重试。"""
    async with state.db.session(write=True) as session:
        for notice in await session.scalars(
            select(Notification).where(
                Notification.channel == "bark",
                Notification.task_id.is_(None),
                Notification.sent_at.is_(None),
                Notification.suppressed_reason.is_(None),
            )
        ):
            task = Task(
                kind="notification.bark",
                source="system",
                status="interrupted",
                payload={"notification_id": notice.id},
                result={},
                lock_key=f"notification.bark:{notice.id}",
                finished_at=utc_now(),
                error_code="process_interrupted",
                error_message="投递尚未开始，需人工重试",
            )
            session.add(task)
            await session.flush()
            notice.task_id = task.id


async def notify(
    state: NotificationState,
    event,
    title,
    body,
    level="info",
    test=False,
    *,
    category="alert",
    target_id=None,
    suppressed=None,
):
    title, body = message_text(title, 200), message_text(body, 10000)
    category = "test" if test else category
    async with state.db.session(write=True) as session:
        config = await settings_service.read_in_session(session, "notifications.config", NotificationConfig)
        reason = suppressed or suppression_reason(config.model_dump(), category)
        if test and reason:
            raise Invalid("请先启用并配置 Bark")
        key = f"{event}:bark:global"
        row = await session.scalar(select(Notification).where(Notification.dedupe_key == key))
        if row is None:
            row = Notification(
                event_key=event,
                dedupe_key=key,
                channel="bark",
                level=level,
                title=title,
                body=body,
                sent_at=None,
                resource=category,
                target_id=target_id,
                suppressed_reason=reason,
            )
            session.add(row)
            await session.flush()
        return [row.id] if not row.sent_at and not row.task_id and not row.suppressed_reason else []


async def bark(state: NotificationState, payload):
    # 同一进程内串行完成外部投递与确认，避免人工重试与恢复消息交错。
    async with state.delivery_lock:
        return await send_bark(state, payload)


async def send_bark(state: NotificationState, payload):
    notification_id = payload["notification_id"]
    logger.debug("Bark 投递开始：通知={}", notification_id)
    config = await settings(state, reveal=True)
    async with state.db.session(write=True) as session:
        notice = await session.get(Notification, notification_id)
        if notice is None:
            raise TaskFailure("bark_notification_missing", "待投递的通知记录已不存在")
        if notice.sent_at:
            return {"message": "通知已获发送确认"}
        category = notice.resource or ("alert" if notice.event_key.startswith("alert:") else "task")
        reason = notice.suppressed_reason or suppression_reason(config, category)
        if reason:
            notice.suppressed_reason = reason
            return {"message": SUPPRESSION_LABELS[reason], "suppressed": True}
        try:
            data = {"title": message_text(notice.title, 200), "body": message_text(notice.body, 10000)}
        except ValueError as exc:
            raise TaskFailure("bark_empty_or_invalid_message", "通知标题或正文为空或格式无效，已阻止发送") from exc
        channel = notice.channel
    try:
        await state.channels[channel].send(data, config)
    except FetchError as exc:
        raise TaskFailure(exc.code, exc.safe_detail) from exc
    except ValueError as exc:
        raise TaskFailure("bark_rejected", "Bark 服务拒绝投递，请检查设备密钥及服务端状态") from exc
    logger.debug("Bark 投递已获确认：通知={}", notification_id)
    async with state.db.session(write=True) as session:
        notice = await session.get(Notification, notification_id)
        if notice:
            notice.sent_at = utc_now()
    logger.debug("Bark 投递状态已保存：通知={}", notification_id)
    return {"message": "通知已发送"}


async def send_test(state: NotificationState, actor, log):
    ids = await notify(state, new_uuid(), "Shion 测试通知", "通知渠道连接测试。", test=True)
    deliveries = await deliver(state, ids, actor=actor, log=log)
    if not deliveries:
        raise Invalid("未创建 Bark 测试投递，请核对通知配置")
    return deliveries[0]


async def deliver(state: NotificationState, ids, actor=None, log=None):
    result = []
    for notice_id in ids:
        task_id = await state.tasks.enqueue(
            "notification.bark",
            "request" if actor else "system",
            actor=actor,
            log=log,
            payload={"notification_id": notice_id},
        )
        result.append(task_id)
        state.tasks.launch(task_id)
    return result


async def settings(state: NotificationState, reveal=False):
    values = (await settings_service.read_setting(state.db, "notifications.config", NotificationConfig)).model_dump()
    if not reveal:
        values["bark_key_configured"] = bool(values.pop("bark_key"))
    return values


async def save_settings(state: NotificationState, changes: dict):
    if "bark_url" in changes:
        try:
            url = http_url(changes["bark_url"] or "", base=True, allow_empty=False)
            if not url.lower().startswith("https://"):
                raise ValueError("HTTPS required")
        except ValueError:
            raise Invalid("Bark 地址必须为不含凭据及查询参数的 HTTPS 地址", code="invalid_bark_url") from None
        changes = {**changes, "bark_url": url}
    async with state.db.session(write=True) as session:
        config = await settings_service.read_in_session(session, "notifications.config", NotificationConfig)
        values = config.model_dump()
        if changes.get("clear_bark_key"):
            values["bark_key"] = ""
        for key, value in changes.items():
            if key == "clear_bark_key" or key == "bark_key" and (not value or changes.get("clear_bark_key")):
                continue
            if value is None:
                raise Invalid("通知设置不能为 null", code="invalid_notification_settings")
            values[key] = value
        await settings_service.write_in_session(
            session, "notifications.config", NotificationConfig.model_validate(values)
        )
    return await settings(state)
