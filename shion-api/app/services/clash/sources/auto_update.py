"""订阅自动刷新、并发版本保护与失败状态持久化。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from loguru import logger

from app.common.errors import Invalid
from app.models.base import utc_now
from app.models.storage_types import parse_utc
from app.parsers.util import Json
from app.services.clash.sources.refresh import (
    failure_analysis,
    is_auto_update_due,
    next_auto_update_state,
    quota_exceeded_state,
)
from app.services.identity.audit import complete, record_intent
from app.services.system.tasks import TaskFailure

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

from app.services.clash.builder.validation import AUTO_UPDATE_MIN_SECONDS
from app.services.clash.service import subscription_lock
from app.services.clash.storage import _state_from_row
from app.services.clash.subscriptions import _refresh_and_prepare, _success_fields


def _parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return parse_utc(value)
    except ValueError:
        return None


async def scan(runtime_state: ClashState) -> Json:
    counts = {"updated": 0, "failed": 0, "skipped": 0}
    for subscription_id in await runtime_state.repository.auto_update_ids():
        if runtime_state.stopping.is_set():
            break
        lock = subscription_lock(runtime_state, subscription_id)
        if lock.locked():
            counts["skipped"] += 1
            continue
        async with lock:
            try:
                async with asyncio.timeout(150):
                    outcome = await _auto_update(runtime_state, subscription_id)
                    counts[outcome or "skipped"] += 1
            except TimeoutError:
                counts["failed"] += 1
                logger.warning("订阅 {} 自动刷新超时", subscription_id)
            except (Invalid, ValueError, TypeError, OverflowError, KeyError) as error:
                counts["failed"] += 1
                logger.warning("订阅 {} 自动刷新输入或生成失败：{}", subscription_id, type(error).__name__)
    if any(counts.values()):
        logger.debug(
            "配置订阅自动刷新扫描完成：更新={}，失败={}，跳过={}",
            counts["updated"],
            counts["failed"],
            counts["skipped"],
        )
    if counts["failed"]:
        # 成功项已保存；失败项保留原快照与失败记录，以任务失败上报，不自动重放。
        raise TaskFailure(
            "clash_refresh_partial_failed",
            f"自动刷新 {counts['failed']} 项失败、{counts['updated']} 项成功；请查看各订阅的失败记录",
        )
    return counts


async def _auto_update(runtime_state: ClashState, subscription_id: str) -> str | None:
    row = await runtime_state.repository.get_subscription(subscription_id)
    if row is None or row["auto_update_interval"] is None:
        return
    state = _state_from_row(row)
    interval = max(int(row["auto_update_interval"]), AUTO_UPDATE_MIN_SECONDS)
    created = _parse_time(row["created_at"]) or datetime.now(UTC)
    now = datetime.now(UTC)
    if not is_auto_update_due(
        created, _parse_time(row["last_updated_at"]), _parse_time(state["lastAttemptedAt"]), now, interval
    ):
        return
    attempted = utc_now()
    # 开始抓取前持久记录尝试时间，超时/重启不会立即重放同一轮；版本已变化则跳过，不产生审计。
    if not await runtime_state.repository.update_subscription(
        subscription_id, {}, row["version"], {**state, "lastAttemptedAt": attempted}
    ):
        return "skipped"
    row["version"] += 1
    log_id = await record_intent(
        runtime_state.db,
        actor_name="系统",
        action="clash.auto_refresh",
        resource="clash_subscriptions",
        target_id=subscription_id,
    )
    try:
        outcome = await _perform_auto_update(runtime_state, subscription_id, row, state, attempted)
    except BaseException:
        await complete(runtime_state.db, log_id, "unknown", None)
        raise
    await complete(runtime_state.db, log_id, "succeeded" if outcome == "updated" else "failed", None)
    return outcome


async def _perform_auto_update(
    runtime_state: ClashState, subscription_id: str, row: Json, state: Json, attempted: str
) -> str:
    previous_interval = row["auto_update_interval"]
    snapshot, result = await _refresh_and_prepare(runtime_state, row)
    failure, reason = failure_analysis(state, snapshot, attempted)

    fields: Json = {}
    if result["ok"]:
        next_state = next_auto_update_state(failure, utc_now(), previous_interval, failed_at=attempted)
        fields = _success_fields(snapshot, result, datetime.now(UTC))
    elif result["reason"] == "all_sources_failed":
        next_state = next_auto_update_state(failure, attempted, previous_interval, current=state, preserve_quota=True)
    elif result["reason"] == "node_quota_exceeded":
        next_state = quota_exceeded_state(state, attempted, result["nodeCount"], result["maxNodes"], previous_interval)
    else:
        next_state = {**state, "lastAttemptedAt": attempted}
    if not result["ok"]:
        logger.warning(
            "订阅 {} 自动更新未完成：原因={}，节点数={}", subscription_id, result["reason"], result["nodeCount"]
        )
    if next_state.get("disabledAt"):
        fields["autoUpdateInterval"] = None
        logger.warning("订阅 {} 已停用自动更新：{}", subscription_id, next_state.get("disabledReason") or reason)
    persisted = await runtime_state.repository.update_subscription(subscription_id, fields, row["version"], next_state)
    if persisted and result["ok"]:
        logger.debug("订阅 {} 自动更新完成，节点 {} 个", subscription_id, result["nodeCount"])
    return "updated" if persisted and result["ok"] else "failed"
