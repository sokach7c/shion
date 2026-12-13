"""Single-process alert evaluation over validated latest metrics."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState


import json
import time
from datetime import datetime
from decimal import Decimal

from loguru import logger
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.fleet.clients as _clients_service
import app.services.system.notifications as _system_notifications
from app.common.errors import Conflict, Invalid, NotFound
from app.core.diagnostics import FailureThrottler
from app.models import AlertEvent, AlertRule, Client, Notification, Task, XrayPublication, XrayVersion
from app.models import AlertState as EvaluationState
from app.models.base import new_id, utc_now
from app.schemas.alerts import METRICS
from app.services.observability import queries
from app.services.observability.alert_templates import event_context, render_notification
from app.services.observability.registry import interval_seconds
from app.services.observability.settings import probes_in, settings_in
from app.services.system.notifications import NotificationState
from app.services.system.tasks import record


def public_record(row):
    item = record(row)
    if isinstance(row, AlertRule):
        item["threshold"] = format(Decimal(row.threshold), ".2f")
    return item


def elapsed(start, end):
    return (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds() if start else 0


class AlertState:
    def __init__(self, db, clients: ClientState, notifier: NotificationState):
        self.db, self.clients, self.notifier = db, clients, notifier
        self.scanning = False
        clients.delete_in_session.append(delete_client)
        self.started = time.monotonic()
        self.first_scan = True
        self.failures = FailureThrottler()


async def listing(state: AlertState, events=False, offset=0, limit=50, status=None, client_id=None, event_id=None):
    model = AlertEvent if events else AlertRule
    # 告警记录可按状态与节点筛选；规则列表不接受筛选
    where = []
    if events and event_id:
        where.append(AlertEvent.id == event_id)
    if events and status:
        where.append(AlertEvent.status == status)
    if events and client_id:
        where.append(AlertEvent.client_id == client_id)
    async with state.db.session() as s:
        rows = list(await s.scalars(select(model).where(*where).order_by(model.id.desc()).offset(offset).limit(limit)))
        items = [public_record(r) for r in rows]
        if events and rows:
            event_keys = [f"alert:{r.id}:{phase}" for r in rows for phase in ("trigger", "recovery")]
            notices = {
                n.event_key: n
                for n in await s.scalars(
                    select(Notification).where(Notification.event_key.in_(event_keys), Notification.channel == "bark")
                )
            }
            task_ids = [n.task_id for n in notices.values() if n.task_id]
            tasks = {t.id: t for t in await s.scalars(select(Task).where(Task.id.in_(task_ids)))} if task_ids else {}
            states = {
                st.event_id: st.status
                for st in await s.scalars(
                    select(EvaluationState).where(EvaluationState.event_id.in_([r.id for r in rows]))
                )
            }
            for item in items:
                item["evaluation_status"] = states.get(item["id"])
                for phase in ("trigger", "recovery"):
                    notice = notices.get(f"alert:{item['id']}:{phase}")
                    item[phase + "_delivery"] = _system_notifications.delivery_info(
                        notice, tasks.get(notice.task_id) if notice else None, item[phase + "_processed"]
                    )
                    if phase == "recovery" and item["status"] != "recovered":
                        item[phase + "_delivery"]["status"] = "not_applicable"
        if not events:
            counts = dict(
                (
                    await s.execute(
                        select(AlertEvent.rule_id, func.count())
                        .where(AlertEvent.status == "firing")
                        .group_by(AlertEvent.rule_id)
                    )
                ).all()
            )
            statuses = {}
            for rid, status in (
                await s.execute(select(EvaluationState.rule_id, EvaluationState.status).distinct())
            ).all():
                statuses.setdefault(rid, set()).add(status)
            for item in items:
                item["active_count"] = counts.get(item["id"], 0)
                item["evaluation_status"] = (
                    "disabled"
                    if not item["enabled"]
                    else "unknown"
                    if "unknown" in statuses.get(item["id"], set())
                    else "paused"
                    if "paused" in statuses.get(item["id"], set())
                    else "active"
                    if statuses.get(item["id"])
                    else "pending"
                )
        return {"items": items, "total": await s.scalar(select(func.count()).select_from(model).where(*where))}


async def event_detail(state: AlertState, event_id: str):
    result = await listing(state, events=True, event_id=event_id, limit=1)
    if not result["items"]:
        raise NotFound("告警事件不存在")
    return result["items"][0]


async def save(state: AlertState, payload, rid=None):
    async with state.db.session(write=True, lock_key="alerts") as s:
        rule = await s.get(AlertRule, rid) if rid else None
        if rid and not rule:
            raise NotFound("规则不存在")
        if rule and payload.revision != rule.revision:
            raise Conflict("规则已变化，请刷新", code="revision_conflict")
        if not rule and await s.scalar(select(func.count()).select_from(AlertRule)) >= 100:
            raise Invalid("最多 100 条规则")
        duplicate = select(AlertRule.id).where(func.lower(AlertRule.name) == func.lower(payload.name))
        if rid:
            duplicate = duplicate.where(AlertRule.id != rid)
        if await s.scalar(duplicate.limit(1)) is not None:
            raise Conflict("告警规则名称已存在")
        if payload.client_ids:
            existing = set(await s.scalars(select(Client.id).where(Client.id.in_(payload.client_ids))))
            if existing != set(payload.client_ids):
                raise Invalid("指定节点不存在")
        values = payload.model_dump(exclude={"revision"})
        values["threshold"] = Decimal(values["threshold"])
        evaluation_fields = ("enabled", "metric", "client_ids", "operator", "threshold", "duration", "recovery")
        if rule and any(getattr(rule, key) != values[key] for key in evaluation_fields):
            for event in await s.scalars(
                select(AlertEvent).where(AlertEvent.rule_id == rid, AlertEvent.status == "firing")
            ):
                event.status, event.closed_at = "closed", utc_now()
            await s.execute(delete(EvaluationState).where(EvaluationState.rule_id == rid))
        if not rule:
            rule = AlertRule(**values, revision=new_id())
            s.add(rule)
        else:
            for k, v in values.items():
                setattr(rule, k, v)
            rule.revision = new_id()
        await s.flush()
        return public_record(rule)


async def scan(state: AlertState):
    if state.scanning:
        return
    state.scanning = True
    try:
        for stage in (evaluate, notifications):
            try:
                await stage(state)
                state.failures.recovered(stage.__name__)
            except Exception as exc:
                state.failures.failed(stage.__name__, "alerts", exc)
    finally:
        state.scanning = False


async def evaluate(state: AlertState):
    async with state.db.session() as s:
        rules = list(
            await s.scalars(select(AlertRule).where(AlertRule.enabled.is_(True), AlertRule.metric.in_(METRICS)))
        )
        clients = {c.id: c for c in await s.scalars(select(Client))}
        metric_settings = await settings_in(s)
        probe_revision = (await probes_in(s))["revision"]
        mapping = {}
        if any(r.metric.startswith("xray.") for r in rules):
            latest = (
                select(func.max(XrayPublication.id))
                .where(XrayPublication.status == "applied")
                .group_by(XrayPublication.client_id)
            )
            pairs = (
                await s.execute(
                    select(XrayPublication, XrayVersion)
                    .join(
                        XrayVersion,
                        (XrayVersion.client_id == XrayPublication.client_id)
                        & (XrayVersion.version == XrayPublication.version),
                    )
                    .where(XrayPublication.id.in_(latest))
                )
            ).all()
            for publication, version in pairs:
                mapping[publication.client_id] = set(
                    json.loads(version.config).get("_shion", {}).get("metrics", {}).get("inbound", {}).values()
                )
    indexed = {}
    for cid in clients:
        names = {r.metric for r in rules if r.metric != "offline" and (not r.client_ids or cid in r.client_ids)}
        for name in names:
            try:
                indexed[cid, name] = await queries.alert_points(
                    state.db, cid, name, probe_revision, mapping.get(cid, set())
                )
            except Exception as error:
                logger.warning("告警指标读取失败：客户端={} 指标={} 异常={}", cid, name, type(error).__name__)
    now = utc_now()
    async with state.db.session(write=True, lock_key="alerts") as s:
        clients = {c.id: c for c in await s.scalars(select(Client))}
        states = {(x.rule_id, x.client_id, x.dimension): x for x in await s.scalars(select(EvaluationState))}
        if state.first_scan:
            for entry in states.values():
                entry.since = entry.healthy_since = entry.last_check = None
        seen = set()
        for rule in rules:
            current = await s.get(AlertRule, rule.id)
            if current is None or current.revision != rule.revision or not current.enabled:
                continue
            for cid, c in clients.items():
                if rule.client_ids and cid not in rule.client_ids:
                    continue
                paused = not c.enabled or c.maintenance
                if rule.metric == "offline":
                    valid = bool(c.runtime.first_seen_at) and time.monotonic() - state.started >= 90
                    rows = [
                        {
                            "tags": {},
                            "value": "0" if _clients_service.is_online(state.clients, c) else "1",
                            "status": "ok" if valid else "pending",
                            "value_at": now,
                        }
                    ]
                else:
                    rows = indexed.get((cid, rule.metric), [])
                for p in rows:
                    dim = json.dumps(p["tags"], sort_keys=True, separators=(",", ":"))
                    key = (rule.id, cid, dim)
                    seen.add(key)
                    st = states.get(key)
                    if p.get("historical") and (
                        not st or not st.last_sample or state.first_scan or elapsed(st.last_sample, p["value_at"]) <= 0
                    ):
                        continue
                    if st is None:
                        st = EvaluationState(rule_id=rule.id, client_id=cid, dimension=dim, status="pending")
                        s.add(st)
                        states[key] = st
                    if paused or p["status"] != "ok" or p["value"] is None:
                        st.since = st.healthy_since = None
                        st.status = "paused" if paused else "unknown"
                        continue
                    sample = p.get("value_at") or p.get("observed_at")
                    gap_limit = (
                        max(90, interval_seconds(metric_settings, rule.metric) * 3) if rule.metric != "offline" else 90
                    )
                    if not sample or elapsed(sample, now) < 0 or elapsed(sample, now) > gap_limit:
                        st.since = st.healthy_since = None
                        st.status = "unknown"
                        continue
                    if (
                        not st.last_check
                        or elapsed(st.last_check, now) > 90
                        or (st.last_sample and elapsed(st.last_sample, sample) > gap_limit)
                    ):
                        st.since = st.healthy_since = None
                    st.last_check = now
                    if st.last_sample and elapsed(st.last_sample, sample) <= 0:
                        continue
                    st.last_sample = sample
                    bad = (
                        p["value"] == "1"
                        if rule.metric == "offline"
                        else (
                            Decimal(p["value"]) > Decimal(rule.threshold)
                            if rule.operator == "gt"
                            else Decimal(p["value"]) < Decimal(rule.threshold)
                        )
                    )
                    if bad:
                        st.healthy_since = None
                        st.since = st.since or sample
                        st.status = "pending"
                        if st.event_id:
                            st.status = "firing"
                        elif elapsed(st.since, sample) >= rule.duration:
                            event = AlertEvent(
                                rule_id=rule.id,
                                client_id=cid,
                                rule_name=rule.name,
                                client_name=getattr(c, "name", cid),
                                metric=rule.metric,
                                dimension=dim,
                                value=p["value"],
                                condition=f"{rule.operator} {rule.threshold}; {rule.duration}s",
                                status="firing",
                                trigger_processed=False,
                                recovery_processed=False,
                            )
                            event.notification_templates = rule.notification_templates
                            s.add(event)
                            await s.flush()
                            st.event_id = event.id
                            st.status = "firing"
                    else:
                        st.since = None
                        st.healthy_since = st.healthy_since or sample
                        st.status = "recovering" if st.event_id else "ok"
                        if st.event_id and elapsed(st.healthy_since, sample) >= rule.recovery:
                            event = await s.get(AlertEvent, st.event_id)
                            if event:
                                event.status, event.closed_at = "recovered", now
                                event.recovery_value = p["value"]
                            st.event_id = None
                            st.status = "ok"
        metrics = {rule.id: rule.metric for rule in rules}
        for key, st in states.items():
            if key in seen:
                continue
            st.since = st.healthy_since = None
            client = clients.get(st.client_id)
            st.status = "paused" if client and (not client.enabled or client.maintenance) else "unknown"
            metric = metrics.get(st.rule_id, "")
            tags = json.loads(st.dimension)
            retired = (metric.startswith("probe.") and tags.get("target_revision") != probe_revision) or (
                metric.startswith("xray.")
                and st.client_id in mapping
                and tags.get("object_id") not in mapping[st.client_id]
            )
            if st.client_id not in clients or retired:
                if st.event_id:
                    event = await s.get(AlertEvent, st.event_id)
                    if event:
                        event.status, event.closed_at = "closed", now
                        event.close_reason = "监控目标配置已变更" if retired else "客户端已删除"
                await s.delete(st)

    state.first_scan = False


async def notifications(state: AlertState):
    config = await _system_notifications.settings(state.notifier)
    async with state.db.session() as s:
        events = list(
            await s.scalars(
                select(AlertEvent)
                .where(
                    (AlertEvent.trigger_processed.is_(False))
                    | ((AlertEvent.status == "recovered") & AlertEvent.recovery_processed.is_(False))
                )
                .order_by(AlertEvent.id)
                .limit(100)
            )
        )
    for e in events:
        for phase in ("trigger", "recovery"):
            field = phase + "_processed"
            if getattr(e, field) or phase == "recovery" and e.status != "recovered":
                continue
            category = "offline" if e.metric == "offline" else "alert"
            suppressed = (
                "event_closed" if e.status == "closed" else _system_notifications.suppression_reason(config, category)
            )
            trigger_unconfirmed = False
            if phase == "recovery" and not suppressed:
                async with state.db.session() as s:
                    trigger = await s.scalar(
                        select(Notification).where(
                            Notification.event_key == f"alert:{e.id}:trigger", Notification.channel == "bark"
                        )
                    )
                    if not trigger or trigger.suppressed_reason:
                        suppressed = "trigger_suppressed"
                    elif not trigger.sent_at:
                        task = await s.get(Task, trigger.task_id) if trigger.task_id else None
                        if not task or task.status in {"pending", "running"}:
                            logger.debug(
                                "告警恢复通知延后：event={} trigger_task={} status={}",
                                e.id,
                                trigger.task_id,
                                task.status if task else "unregistered",
                            )
                            continue
                        trigger_unconfirmed = True
            if phase == "recovery" and suppressed:
                logger.info("告警恢复通知已抑制：event={} reason={}", e.id, suppressed)
            event_key = f"alert:{e.id}:{phase}"
            failed = False
            try:
                context = event_context(e, phase, METRICS.get(e.metric) or e.metric or "未知指标")
                try:
                    message = render_notification(e.notification_templates, phase, context)
                except ValueError:
                    message = render_notification(None, phase, context)
                if trigger_unconfirmed:
                    prefix = f"此前触发通知未获发送确认；本消息报告已确认的恢复状态。事件 {e.id}\n"
                    message["body"] = prefix + message["body"][: 10000 - len(prefix)]
                await _system_notifications.notify(
                    state.notifier,
                    event_key,
                    message["title"],
                    message["body"],
                    "warning" if phase == "trigger" else "success",
                    category=category,
                    target_id=e.id,
                    suppressed=suppressed,
                )
            except Exception as error:
                failed = True
                logger.warning("告警通知登记失败：事件={} 异常={}", event_key, type(error).__name__)
            async with state.db.session(write=True, lock_key="alerts") as s:
                if failed and not await s.scalar(select(Notification.id).where(Notification.event_key == event_key)):
                    s.add(
                        Notification(
                            event_key=event_key,
                            dedupe_key=f"{event_key}:bark:global",
                            channel="bark",
                            level="warning",
                            title="告警通知失败",
                            body=event_key,
                            resource=category,
                            target_id=e.id,
                            suppressed_reason="registration_failed",
                        )
                    )
                row = await s.get(AlertEvent, e.id)
                if row:
                    setattr(row, field, True)
    async with state.db.session() as s:
        ids = list(
            await s.scalars(
                select(Notification.id)
                .where(
                    Notification.channel == "bark",
                    Notification.task_id.is_(None),
                    Notification.sent_at.is_(None),
                    Notification.suppressed_reason.is_(None),
                    Notification.event_key.like("alert:%"),
                )
                .order_by(Notification.id)
                .limit(100)
            )
        )
    for nid in ids:
        try:
            await _system_notifications.deliver(state.notifier, [nid])
        except Exception as error:
            logger.warning("告警投递失败：通知={} 异常={}", nid, type(error).__name__)


async def remove(state: AlertState, rid, revision):
    async with state.db.session(write=True, lock_key="alerts") as session:
        rule = await session.get(AlertRule, rid)
        if rule is None:
            raise NotFound("规则不存在")
        if rule.revision != revision:
            raise Conflict("规则已变化，请刷新", code="revision_conflict")
        for event in await session.scalars(
            select(AlertEvent).where(AlertEvent.rule_id == rid, AlertEvent.status == "firing")
        ):
            event.status, event.closed_at = "closed", utc_now()
        await session.execute(delete(EvaluationState).where(EvaluationState.rule_id == rid))
        await session.delete(rule)


async def delete_client(db: AsyncSession, cid):
    for event in await db.scalars(select(AlertEvent).where(AlertEvent.client_id == cid, AlertEvent.status == "firing")):
        event.status, event.closed_at = "closed", utc_now()
    await db.execute(delete(EvaluationState).where(EvaluationState.client_id == cid))
