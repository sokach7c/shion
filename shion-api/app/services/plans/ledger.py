"""主控保存周期累计值与最近 31 个 UTC 日的网卡流量。"""

from __future__ import annotations

import calendar
import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.common.errors import Conflict, Invalid, NotFound
from app.models import Client, InboundIdentity, User
from app.models.base import new_id, utc_now
from app.models.plans import ClientAuthorization, PlanUsage
from app.models.storage_types import utc_timestamp

from .usage import new_usage

if TYPE_CHECKING:
    from app.services.plans.service import PlanResources


ZERO_TIME = datetime.min.replace(tzinfo=UTC)


def verified_days(value):
    if not isinstance(value, dict) or len(value) > 31:
        raise Invalid("客户端流量计数无效")
    for day, row in value.items():
        if not isinstance(day, str) or not day.isascii() or not day.isdecimal() or len(day) > 7:
            raise Invalid("客户端流量日期无效")
        if str(int(day)) != day or int(day) > 2932896 or not isinstance(row, dict) or set(row) != {"rx", "tx"}:
            raise Invalid("客户端流量记录无效")
        for count in row.values():
            counter(count)
    return value


def merge_days(previous: dict, days: dict) -> dict:
    today = int(datetime.now(UTC).timestamp()) // 86400
    if any(int(day) > today for day in days):
        raise Invalid("客户端流量日期超前", code="invalid_ledger_time")
    merged = {}
    for source in (previous, days):
        for day, row in source.items():
            if today - 31 < int(day) <= today and "rx" in row and "tx" in row:
                prior = merged.get(day, {})
                merged[day] = {k: str(max(int(prior.get(k, 0)), int(row[k]))) for k in ("rx", "tx")}
    return merged


def cycle_usage(days: dict, first_day: int, last_day: int, mode: str) -> int:
    rx = tx = 0
    for key, row in days.items():
        if first_day <= int(key) <= last_day:
            rx += int(row["rx"])
            tx += int(row["tx"])
    return max(rx, tx) if mode == "one_way" else rx + tx


async def monthly_totals(session: AsyncSession, clients):
    now = datetime.now(UTC)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    totals = {}
    rows = await session.execute(
        select(ClientAuthorization.client_id, ClientAuthorization.report).where(
            ClientAuthorization.client_id.in_(clients)
        )
    )
    for cid, report in rows:
        if not report.get("reported_at") or not report.get("client_traffic_since"):
            continue
        day = clients[cid].traffic_reset_day
        month = (
            today
            if today.day >= min(day, calendar.monthrange(today.year, today.month)[1])
            else today.replace(day=1) - timedelta(days=1)
        )
        start = month.replace(day=min(day, calendar.monthrange(month.year, month.month)[1]))
        reported_at = datetime.fromisoformat(report["reported_at"])
        if reported_at < start:
            continue
        first_day, last_day = int(start.timestamp()) // 86400, int(today.timestamp()) // 86400
        days = merge_days(report.get("client_traffic_days", {}), {})
        total = cycle_usage(days, first_day, last_day, clients[cid].traffic_count_mode)
        since = datetime.fromisoformat(report["client_traffic_since"])
        active_day = max(first_day, int(since.timestamp()) // 86400)
        # Only expect full ledger days since enrollment. Today's first sample can arrive after midnight.
        missing_days = any(str(day) not in days for day in range(active_day, last_day))
        totals[cid] = (
            str(total),
            (
                bool(report.get("client_traffic_sample_error") or report.get("ledger_error"))
                or now - reported_at > timedelta(seconds=90)
                or missing_days
            ),
        )
    return totals


STATES = {"active", "pending", "expired", "exhausted", "revoked", "storage_error"}


def counter(value) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", value) or int(value) > 2**63 - 1:
        raise Invalid("账本计数无效", code="invalid_ledger_counter")
    return int(value)


def validate_report(data: dict) -> None:
    # Agent 报告由内部传输进入，没有 HTTP Pydantic 边界，必须在此校验一次。
    if (
        not isinstance(data, dict)
        or type(data.get("ledger_protocol")) is not int
        or data["ledger_protocol"] != 1
        or not isinstance(data.get("storage_error"), bool)
    ):
        raise Invalid("账本协议无效", code="invalid_ledger_protocol")
    if data.get("authorization_revision", "") != "":
        counter(data["authorization_revision"])
    if not isinstance(data.get("client_traffic_sample_error", False), bool):
        raise Invalid("网卡采样状态无效", code="invalid_ledger_report")
    keys = data.get("keys", [])
    records = data.get("records")
    if (
        not isinstance(keys, list)
        or len(keys) > 1000
        or any(not isinstance(k, str) or len(k) > 200 for k in keys)
        or not isinstance(records, list)
        or len(records) > 4096
    ):
        raise Invalid("用量报告过大或格式无效", code="invalid_ledger_report")
    seen = set()
    for row in records:
        if (
            not isinstance(row, dict)
            or not isinstance(row.get("user_uuid"), str)
            or not 0 < len(row["user_uuid"]) <= 64
        ):
            raise Invalid("用量身份无效", code="invalid_ledger_identity")
        if not counter(row.get("inbound_id")):
            raise Invalid("用量入站无效", code="invalid_ledger_identity")
        identity = (row["user_uuid"], row["inbound_id"])
        if identity in seen:
            raise Invalid("用量记录重复", code="duplicate_ledger_identity")
        seen.add(identity)
        for field in ("uplink", "downlink", "billed_bytes", "reset_sequence"):
            counter(row.get(field))
        connections = row.get("connections")
        if (
            type(connections) is not int
            or not 0 <= connections <= 1000000
            or not isinstance(row.get("state"), str)
            or row["state"] not in STATES
        ):
            raise Invalid("用量执行状态无效", code="invalid_ledger_state")
        for key in ("period_start", "next_reset"):
            value = row.get(key)
            try:
                if not isinstance(value, str) or not value:
                    raise ValueError
                utc_timestamp(value)
            except (ValueError, TypeError, OverflowError):
                raise Invalid("账本时间必须包含时区", code="invalid_ledger_time") from None
    if "client_traffic_days" in data:
        verified_days(data["client_traffic_days"])


def new_authorization(cid: str) -> ClientAuthorization:
    return ClientAuthorization(
        client_id=cid, revision=new_id(), digest=hashlib.sha256(b"{}").hexdigest(), payload={}, report={}
    )


async def ingest(state: PlanResources, cid: str, data: dict) -> None:
    try:
        validate_report(data)
        async with state.db.session(write=True, lock_key=("plans", f"client:{cid}")) as session:
            await ingest_in_session(session, cid, data)
    except (Conflict, Invalid) as error:
        # 记录真实失败状态，不把失败事务里的计数提交为成功快照。
        async with state.db.session(write=True, lock_key=("plans", f"client:{cid}")) as session:
            auth = await session.scalar(
                select(ClientAuthorization)
                .options(defer(ClientAuthorization.payload))
                .where(ClientAuthorization.client_id == cid)
            )
            if auth is not None:
                auth.report = {
                    **auth.report,
                    "ledger_error": error.code,
                    "error": error.detail,
                    "ledger_error_at": utc_now(),
                }
        raise


async def ingest_in_session(session: AsyncSession, cid: str, data: dict) -> None:
    query = select(ClientAuthorization).where(ClientAuthorization.client_id == cid)
    query = query.options(defer(ClientAuthorization.payload))
    auth = await session.scalar(query)
    if auth is None:
        if await session.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        auth = new_authorization(cid)
        session.add(auth)
    previous = auth.report
    if data["records"]:
        identities = set(await session.scalars(select(InboundIdentity.id).where(InboundIdentity.client_id == cid)))
        users = {
            u.uuid: u.id
            for u in await session.scalars(select(User).where(User.uuid.in_([r["user_uuid"] for r in data["records"]])))
        }
        usages = {
            (usage.user_id, usage.inbound_id): usage
            for usage in await session.scalars(
                select(PlanUsage).where(PlanUsage.inbound_id.in_(identities), PlanUsage.user_id.in_(users.values()))
            )
        }
        policies = None
        for row in data["records"]:
            uid, iid = users.get(row["user_uuid"]), row["inbound_id"]
            if iid not in identities:
                raise Invalid("用量入站不属于客户端", code="invalid_ledger_identity")
            if uid is None:
                continue
            usage = usages.get((uid, iid))
            if usage is None:
                if row["reset_sequence"] != "0":
                    continue
                usage = new_usage(uid, iid)
                session.add(usage)
            # Only a changed schedule or a period advance needs the encrypted grant.
            next_reset = datetime.fromisoformat(row["next_reset"])
            schedule = None if next_reset == ZERO_TIME else utc_timestamp(next_reset)
            if (
                policies is None
                and row["reset_sequence"] == (usage.reset_sequence or "0")
                and (
                    (usage.period_start and utc_timestamp(row["period_start"]) > usage.period_start)
                    or schedule != usage.next_reset
                    or (schedule is not None and data.get("authorization_revision") != auth.revision)
                )
            ):
                payload = await session.scalar(
                    select(ClientAuthorization.payload).where(ClientAuthorization.client_id == cid)
                )
                policies = {
                    (policy["user_id"], policy["inbound_id"]): policy
                    for entry in (payload or {}).get("entries", [])
                    for policy in entry["policies"]
                }
            apply_usage(usage, row, data["storage_error"], (policies or {}).get((uid, iid)))
    days = merge_days(previous.get("client_traffic_days", {}), data.get("client_traffic_days", {}))
    applied = data.get("authorization_revision", "")
    now = utc_now()
    auth.report = {
        "client_traffic_days": days,
        "client_traffic_since": previous.get("client_traffic_since") or now,
        "client_traffic_sample_error": data.get("client_traffic_sample_error", False),
        "source_geoip_pending": data.get("source_geoip_pending") is True,
        "applied_revision": applied,
        "reported_at": now,
        "keys": data.get("keys", []) if applied == auth.revision else [],
        "ledger_protocol": 1,
        "storage_error": data["storage_error"],
        "ledger_error": "ledger_storage_error" if data["storage_error"] else "",
        "ledger_error_at": now if data["storage_error"] else None,
        "error": "账本存储异常" if data["storage_error"] else "授权尚未应用" if applied != auth.revision else "",
    }


def monthly_boundary(value, day):
    return value.replace(
        day=min(day, calendar.monthrange(value.year, value.month)[1]), hour=0, minute=0, second=0, microsecond=0
    )


def apply_usage(usage: PlanUsage, row: dict, storage_error: bool, policy=None) -> None:
    if row["reset_sequence"] != (usage.reset_sequence or "0"):
        return
    period = utc_timestamp(row["period_start"])
    assert isinstance(period, str)
    if usage.period_start and period < usage.period_start:
        return
    start = datetime.fromisoformat(period)
    next_reset = datetime.fromisoformat(row["next_reset"]).astimezone(UTC)
    now = datetime.now(UTC)
    if start > now + timedelta(minutes=5) or next_reset > now + timedelta(days=32):
        raise Conflict("账本时间异常超前", code="invalid_ledger_time")
    rolled = bool(usage.period_start and period > usage.period_start)
    if rolled:
        if not policy or not policy["monthly_reset"]:
            raise Conflict("账本未授权月度重置", code="invalid_ledger_time")
        day = policy["reset_day"]
        boundary = monthly_boundary(start, day)
        expected = boundary if boundary > start else monthly_boundary(start.replace(day=1) + timedelta(days=32), day)
        if (
            next_reset <= start
            or next_reset != expected
            or (start != boundary and period != usage.next_reset)
            or (usage.next_reset and period < usage.next_reset)
        ):
            raise Conflict("账本周期与授权不符", code="invalid_ledger_time")
    for key in ("uplink", "downlink", "billed_bytes"):
        value = int(row[key])
        setattr(usage, key, value if rolled else max(getattr(usage, key), value))
    usage.reported_at = utc_now()
    usage.state = "storage_error" if storage_error else row["state"]
    usage.connections = row["connections"]
    usage.period_start = period
    # A durable report may still carry the previous schedule until the new grant is applied.
    if policy is None:
        usage.next_reset = None if next_reset == ZERO_TIME else utc_timestamp(next_reset)
    elif not policy["monthly_reset"]:
        usage.next_reset = None
    elif next_reset > start and next_reset == monthly_boundary(next_reset, policy["reset_day"]):
        usage.next_reset = utc_timestamp(next_reset)
