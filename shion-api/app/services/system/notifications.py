"""外部通知：渠道接口、通知设置、通知记录与投递；凭据仅在发送时读取。"""

from __future__ import annotations

import asyncio
import unicodedata
from functools import partial
from typing import Protocol

from loguru import logger
from sqlalchemy import select, update

from app.common.errors import Invalid, Unavailable, UpstreamError
from app.common.urls import http_url
from app.core.database import Database
from app.core.safe_fetch import FetchError, post_json
from app.models import Notification
from app.models.base import new_uuid, utc_now
from app.schemas.persistent_settings import NotificationConfig
from app.services.system import settings as settings_service
from app.services.system.tasks import TaskState

DRAIN_TIMEOUT = 5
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


def delivery_info(notice, processed=False):
    if notice is None:
        return {"status": "unknown" if processed else "pending", "reason": None, "sent_at": None}
    return {
        "status": notice.delivery_status,
        "reason": SUPPRESSION_LABELS.get(notice.suppressed_reason, notice.delivery_error),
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
    def __init__(self, db: Database, tasks: TaskState):
        self.db = db
        self.closing = False
        self.in_flight: set[str] = set()
        self.pending_tasks: set[asyncio.Task] = set()
        self.channels: dict[str, Channel] = {"bark": BarkChannel()}
        tasks.on_unfinished(partial(task_unfinished, self))


async def task_unfinished(state: NotificationState, task_id, kind, title, body):
    if not state.closing:
        ids = await notify(state, task_id, title, body, "error", category="task", target_id=task_id)
        await deliver(state, ids)


async def close(state: NotificationState):
    state.closing = True
    if state.pending_tasks:
        _, unfinished = await asyncio.wait(state.pending_tasks, timeout=DRAIN_TIMEOUT)
        for task in unfinished:
            task.cancel()
        await asyncio.gather(*unfinished, return_exceptions=True)


async def recover(state: NotificationState):
    async with state.db.session(write=True) as session:
        await session.execute(
            update(Notification)
            .where(
                Notification.delivery_status == "pending",
                Notification.sent_at.is_(None),
                Notification.suppressed_reason.is_(None),
            )
            .values(delivery_status="failed", delivery_error="服务重启，投递中断")
        )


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
                delivery_status="suppressed" if reason else "pending",
            )
            session.add(row)
            await session.flush()
        return [row.id] if row.delivery_status == "pending" else []


async def send_bark(state: NotificationState, notification_id: str) -> str | None:
    """Return a safe explanation for an unsuccessful delivery. Never replay a terminal outcome."""
    error = reason = None
    try:
        async with state.db.session() as session:
            notice = await session.get(Notification, notification_id)
            if not notice or notice.delivery_status != "pending":
                return "通知已处理或不存在"
            config = (
                await settings_service.read_in_session(session, "notifications.config", NotificationConfig)
            ).model_dump()
            category = notice.resource or ("alert" if notice.event_key.startswith("alert:") else "task")
            reason = notice.suppressed_reason or suppression_reason(config, category)
            channel, title, body = notice.channel, notice.title, notice.body
        if not reason:
            data = {"title": message_text(title, 200), "body": message_text(body, 10000)}
            await state.channels[channel].send(data, config)
    except asyncio.CancelledError:
        await save_outcome(state, notification_id, error="服务关闭，投递中断")
        raise
    except FetchError as exc:
        error = exc.safe_detail
    except ValueError:
        error = "Bark 投递被拒绝，请检查通知内容、设备密钥及服务端状态"
    except Exception as exc:
        logger.warning("Bark 投递失败：通知={} 异常={}", notification_id, type(exc).__name__)
        error = "Bark 投递失败，请检查网络与通知配置"
    await save_outcome(state, notification_id, reason=reason, error=error)
    return SUPPRESSION_LABELS.get(reason, "通知已跳过") if reason else error


async def save_outcome(state: NotificationState, notification_id: str, *, reason=None, error=None):
    async with state.db.session(write=True) as session:
        notice = await session.get(Notification, notification_id)
        if notice and notice.delivery_status == "pending":
            notice.delivery_status = "suppressed" if reason else "failed" if error else "sent"
            notice.suppressed_reason = reason
            notice.delivery_error = error
            if notice.delivery_status == "sent":
                notice.sent_at = utc_now()


async def send_test(state: NotificationState):
    if state.closing:
        raise Unavailable("服务正在关闭")
    ids = await notify(state, new_uuid(), "Shion 测试通知", "通知渠道连接测试。", test=True)
    if error := await send_bark(state, ids[0]):
        raise UpstreamError(error, code="bark_delivery_failed")
    return {"message": "测试通知已发送"}


async def deliver(state: NotificationState, ids):
    def finished(notice_id, task):
        state.in_flight.discard(notice_id)
        state.pending_tasks.discard(task)
        if not task.cancelled() and task.exception() is not None:
            logger.error("Bark 投递状态保存失败：通知={}", notice_id)

    if state.closing:
        return
    for notice_id in ids:
        if notice_id in state.in_flight:
            continue
        state.in_flight.add(notice_id)
        task = asyncio.create_task(send_bark(state, notice_id))
        state.pending_tasks.add(task)
        task.add_done_callback(partial(finished, notice_id))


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
