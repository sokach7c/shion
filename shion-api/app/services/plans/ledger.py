"""Agent 累计账本与客户端流量统计；事务提交后才确认游标，不接受回退或未确认的重置。"""

from __future__ import annotations

import calendar
import hashlib
import json
import re
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound
from app.models import Client, ClientRuntime, InboundIdentity, User
from app.models.base import new_id, utc_now
from app.models.plans import ClientAuthorization, PlanUsage
from app.models.storage_types import utc_timestamp
from app.schemas.authorization import AuthorizationReceipt

from .ledger_recovery import ZERO_TIME, reconcile
from .usage import new_usage

if TYPE_CHECKING:
    from app.services.plans.service import PlanResources


# 旧版 Agent 每天上报 Xray 转发字节 {"bytes"}；新版按网卡分方向上报 {"rx", "tx"}。
DAY_FORMATS = ({"bytes"}, {"rx", "tx"}, {"rx", "tx", "legacy"})


def verified_days(value):
    if not isinstance(value, dict) or len(value) > 31:
        raise Invalid("客户端流量计数无效")
    for day, row in value.items():
        if not isinstance(day, str) or not day.isascii() or not day.isdecimal() or len(day) > 7:
            raise Invalid("客户端流量日期无效")
        if str(int(day)) != day or int(day) > 2932896 or not isinstance(row, dict) or set(row) not in DAY_FORMATS:
            raise Invalid("客户端流量记录无效")
        for count in row.values():
            if (
                not isinstance(count, str)
                or not count.isascii()
                or not count.isdecimal()
                or len(count) > 19
                or int(count) > 2**63 - 1
                or str(int(count)) != count
            ):
                raise Invalid("客户端流量字节数无效")
    return value


def cycle_usage(days: dict, first_day: int, last_day: int, mode: str) -> int:
    """周期内用量：单向取上下行合计中较大者，双向为两者之和；旧格式的字节数直接计入。"""
    rx = tx = legacy = 0
    for key, row in days.items():
        if first_day <= int(key) <= last_day:
            if "bytes" in row:
                legacy += int(row["bytes"])
            else:
                rx, tx = rx + int(row["rx"]), tx + int(row["tx"])
                legacy += int(row.get("legacy", "0"))
    return legacy + (max(rx, tx) if mode == "one_way" else rx + tx)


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
        if (
            not report.get("client_traffic_supported")
            or report.get("recovery_pending")
            or report.get("client_traffic_fault")
            or report.get("client_traffic_sample_error")
            or report.get("ledger_error")
        ):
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
        total = cycle_usage(report["client_traffic_days"], first_day, last_day, clients[cid].traffic_count_mode)
        totals[cid] = (
            str(total),
            (
                now - reported_at > timedelta(seconds=90)
                or datetime.fromisoformat(report["client_traffic_since"]) > start
            ),
        )
    return totals


STATES = {"active", "pending", "expired", "exhausted", "revoked", "storage_error"}


async def publish_receipt(session: AsyncSession, cid: str, state: ClientAuthorization) -> None:
    runtime = await session.get(ClientRuntime, cid)
    if runtime is None:
        raise NotFound("客户端运行状态不存在")
    runtime.authorization_receipt = AuthorizationReceipt(
        revision=state.revision, digest=state.digest, report=state.report
    ).model_dump(mode="json")


def counter(value, *, maximum=2**63 - 1) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", value) or int(value) > maximum:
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
    generation = data.get("generation")
    if not isinstance(generation, str) or not re.fullmatch(r"[0-9a-f]{32}", generation):
        raise Invalid("账本身份无效", code="invalid_ledger_identity")
    if counter(data.get("sequence")) < 1:
        raise Invalid("账本序号无效", code="invalid_ledger_identity")
    for key in ("authorization_revision", "recovery_id"):
        if data.get(key, "") != "":
            counter(data.get(key))
    keys = data.get("keys", [])
    records = data.get("records")
    if (
        not isinstance(keys, list)
        or len(keys) > 1000
        or any(not isinstance(k, str) or len(k) > 200 for k in keys)
        or not isinstance(records, list)
        or len(records) > 100000
    ):
        raise Invalid("用量报告过大或格式无效", code="invalid_ledger_report")
    seen = set()
    for row in records:
        if not isinstance(row, dict) or not isinstance(row.get("user_uuid"), str) or not row["user_uuid"]:
            raise Invalid("用量身份无效", code="invalid_ledger_identity")
        if not counter(row.get("inbound_id")):
            raise Invalid("用量入站无效", code="invalid_ledger_identity")
        identity = (row["user_uuid"], row["inbound_id"])
        if identity in seen:
            raise Invalid("用量记录重复", code="duplicate_ledger_identity")
        seen.add(identity)
        for field in ("uplink", "downlink", "billed_bytes", "reset_sequence"):
            counter(row.get(field))
        counter(row.get("remainder", "0"), maximum=9999)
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


def snapshot_digest(data: dict) -> str:
    snapshot = {
        "records": sorted(data["records"], key=lambda row: (row["user_uuid"], row["inbound_id"])),
        "client_traffic_days": data.get("client_traffic_days"),
    }
    return hashlib.sha256(json.dumps(snapshot, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


async def ingest(state: PlanResources, cid: str, data: dict) -> dict | None:
    try:
        validate_report(data)
        async with state.db.session(write=True, lock_key=("plans", f"client:{cid}")) as session:
            result = await ingest_in_session(session, cid, data)
            auth = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
            assert auth is not None
            await publish_receipt(session, cid, auth)
            return result
    except (Conflict, Invalid) as error:
        # 记录真实失败状态，不把失败事务里的计数或游标提交为成功快照。
        async with state.db.session(write=True, lock_key=("plans", f"client:{cid}")) as session:
            auth = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
            if auth is not None:
                auth.report = {
                    **auth.report,
                    "ledger_error": error.code,
                    "error": error.detail,
                    "ledger_error_at": utc_now(),
                }
                await publish_receipt(session, cid, auth)
        raise


async def ingest_in_session(session: AsyncSession, cid: str, data: dict) -> dict | None:
    auth = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
    if auth is None:
        if await session.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        runtime = await session.get(ClientRuntime, cid)
        if runtime is None:
            raise NotFound("客户端运行状态不存在")
        # 接续阶段 2 已确认的空账本身份，避免替换已绑定代次。
        prior = AuthorizationReceipt.model_validate(runtime.authorization_receipt)
        auth = ClientAuthorization(
            client_id=cid, revision=new_id(), digest=hashlib.sha256(b"{}").hexdigest(), payload={}, report=prior.report
        )
        session.add(auth)
    pending = bool(auth.report.get("recovery_pending"))
    recovery = await reconcile(session, cid, auth, data)
    if recovery is not None:
        return recovery
    if pending and not auth.report.get("recovery_pending"):
        auth.report = {**auth.report, "snapshot_digest": snapshot_digest(data)}
        return None
    previous = auth.report
    generation, seq = data["generation"], data["sequence"]
    if previous.get("recovery_id") and data.get("recovery_id") != previous["recovery_id"]:
        raise Conflict("恢复账本回执不匹配", code="ledger_recovery_mismatch")
    if not previous.get("generation") or previous["generation"] != generation:
        raise Conflict("等待全新空账本健康证明", code="ledger_baseline_required")
    if int(seq) < int(previous.get("sequence", "0")):
        raise Conflict("账本序号回退", code="ledger_sequence_rollback")
    digest = snapshot_digest(data)
    if seq == previous.get("sequence") and previous.get("snapshot_digest") not in (None, digest):
        raise Conflict("同一账本序号的用量不一致", code="ledger_snapshot_mismatch")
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
    policies = {
        (policy["user_id"], policy["inbound_id"]): policy
        for entries in auth.payload.get("configurations", {}).values()
        for entry in entries
        for policy in entry["policies"]
    }
    for row in data["records"]:
        uid, iid = users.get(row["user_uuid"]), row["inbound_id"]
        if uid is None:
            continue  # 删除的账号不再获得凭据；不会复活账号或转移其账本。
        if iid not in identities:
            raise Invalid("用量入站不属于客户端", code="invalid_ledger_identity")
        usage = usages.get((uid, iid))
        if usage is None:
            usage = new_usage(uid, iid)
            session.add(usage)
        await apply_usage(usage, row, seq, data["storage_error"], policies.get((uid, iid)))
    days = data.get("client_traffic_days")
    verify_day_progress(previous.get("client_traffic_days", {}), days or {})
    traffic = {
        "client_traffic_supported": days is not None,
        "client_traffic_fault": data["storage_error"],
        "client_traffic_sample_error": data.get("client_traffic_sample_error") is True,
        # 新版 Agent 按网卡统计并接受统计方式；旧版仍统计 Xray 转发字节。
        "client_traffic_source": "interface" if data.get("client_traffic_source") == "interface" else "xray",
    }
    if days is not None:
        traffic.update(client_traffic_days=days, client_traffic_since=previous.get("client_traffic_since") or utc_now())
    applied = data.get("authorization_revision", "")
    auth.report = {
        **previous,
        **traffic,
        "generation": generation,
        "sequence": seq,
        "snapshot_digest": digest,
        "source_geoip": data.get("source_geoip") is True,
        "inbound_ip_filter": data.get("inbound_ip_filter") is True,
        "ip_policy_version": 1 if data.get("ip_policy_version") == 1 else 0,
        "applied_revision": applied,
        "reported_at": utc_now(),
        "keys": data.get("keys", []) if applied == auth.revision else [],
        "ledger_protocol": 1,
        "ledger_error": "ledger_storage_error" if data["storage_error"] else "",
        "ledger_error_at": utc_now() if data["storage_error"] else None,
        "error": "账本存储异常，受管流量已阻止"
        if data["storage_error"]
        else "网卡流量采样不可用，启用阻断限制时停止受管流量"
        if traffic["client_traffic_sample_error"]
        else "授权等待节点 GeoIP 数据或分类"
        if data.get("source_geoip_pending") is True
        else "授权尚未应用"
        if applied != auth.revision
        else "",
    }
    return None


def verify_day_progress(previous, days):
    today = int(datetime.now(UTC).timestamp()) // 86400
    if any(int(day) > today for day in days):
        raise Invalid("客户端流量日期超前", code="invalid_ledger_time")
    for day, old in previous.items():
        if int(day) <= today - 31:
            continue
        current = days.get(day)
        if current is None or any(
            int(current.get("legacy" if key == "bytes" and "rx" in current else key, "0")) < int(value)
            for key, value in old.items()
        ):
            raise Conflict("客户端日流量丢失或回退", code="ledger_counter_rollback")


def monthly_boundary(value, day):
    return value.replace(
        day=min(day, calendar.monthrange(value.year, value.month)[1]), hour=0, minute=0, second=0, microsecond=0
    )


async def apply_usage(usage: PlanUsage, row: dict, seq: str, storage_error: bool, policy=None) -> None:
    usage.reported_at = utc_now()
    state = "storage_error" if storage_error else row["state"]
    if int(seq) <= usage.report_sequence:
        # 已确认快照重放只恢复临时故障展示，不覆盖计数或重置标记。
        usage.state = state
        return
    reset = row["reset_sequence"]
    if reset not in {usage.reset_sequence or "0", usage.applied_reset_sequence or "0"}:
        raise Conflict("重置序号未确认", code="ledger_reset_unconfirmed")
    period = utc_timestamp(row["period_start"])
    assert isinstance(period, str)  # validate_report 已要求带时区的非空文本。
    if usage.period_start and period < usage.period_start:
        raise Conflict("账本计费周期回退", code="ledger_period_rollback")
    start = datetime.fromisoformat(period)
    next_reset = datetime.fromisoformat(row["next_reset"]).astimezone(UTC)
    now = datetime.now(UTC)
    if start > now + timedelta(seconds=30) or next_reset > now + timedelta(days=32):
        raise Conflict("账本时间异常超前", code="invalid_ledger_time")
    monthly = False
    if policy and policy["monthly_reset"]:
        day = policy["reset_day"]
        if next_reset <= start or next_reset != monthly_boundary(next_reset, day):
            raise Conflict("账本重置日期与授权不符", code="invalid_ledger_time")
        monthly = bool(
            usage.period_start
            and period > usage.period_start
            and start <= now
            and (start == monthly_boundary(start, day) or period == usage.next_reset)
            and next_reset
            == (
                monthly_boundary(start, day)
                if monthly_boundary(start, day) > start
                else monthly_boundary(start.replace(day=1) + timedelta(days=32), day)
            )
            and (not usage.next_reset or period >= usage.next_reset)
        )
    elif next_reset != datetime.fromisoformat(ZERO_TIME) and utc_timestamp(next_reset) != usage.next_reset:
        raise Conflict("账本未授权月度重置", code="invalid_ledger_time")
    manual = reset != (usage.applied_reset_sequence or "0") and reset == usage.reset_sequence
    if not manual and not monthly:
        if any(int(row[key]) < getattr(usage, key) for key in ("uplink", "downlink", "billed_bytes")):
            raise Conflict("累计用量回退", code="ledger_counter_rollback")
    for key in ("uplink", "downlink", "billed_bytes", "remainder"):
        setattr(usage, key, int(row.get(key, "0")))
    usage.applied_reset_sequence = reset if reset != "0" else None
    usage.report_sequence, usage.state = int(seq), state
    usage.connections = row["connections"]
    usage.period_start, usage.next_reset = period, utc_timestamp(row["next_reset"])
