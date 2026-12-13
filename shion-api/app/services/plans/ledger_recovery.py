"""Reinstall reconciliation over the existing authenticated authorization channel.

Only a pristine, healthy Agent can request a baseline. The immutable baseline is
encrypted in the existing authorization report until its durable ACK is checked.
No administrator usage reset is implied by a generation change.
"""

import hashlib
import json
import re
from datetime import UTC, datetime

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.models import InboundIdentity, User, XrayPublication
from app.models.base import new_id, utc_now
from app.models.plans import PlanUsage, RetiredLedger
from app.models.storage_types import utc_timestamp
from app.services.identity.audit import add_log

ZERO_TIME = "0001-01-01T00:00:00Z"
MAX_RECORDS = 4096


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def baseline_digest(recovery):
    digest = hashlib.sha256()

    def append(values):
        digest.update((encode(values) + "\n").encode())

    def millis(value):
        delta = datetime.fromisoformat(value) - datetime(1970, 1, 1, tzinfo=UTC)
        return (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000

    append([recovery["id"], recovery["generation"], int(recovery["sequence"]), recovery["stopped"]])
    for day, counts in sorted(recovery.get("client_traffic_days", {}).items(), key=lambda item: int(item[0])):
        append([int(day), int(counts["rx"]), int(counts["tx"]), int(counts.get("legacy", 0))])
    for row in recovery["records"]:
        append(
            [
                row["user_uuid"],
                row["inbound_id"],
                *(int(row[field]) for field in ("uplink", "downlink", "billed_bytes", "remainder")),
                millis(row["period_start"]),
                millis(row["next_reset"]),
                row["reset_sequence"],
                row["connections"],
                row["state"],
            ]
        )
    return digest.hexdigest()


def recovery_page(recovery, data):
    if "digest" not in recovery:
        return recovery
    offset = data.get("recovery_cursor", 0) if data.get("recovery_cursor_id") == recovery["id"] else 0
    if type(offset) is not int or not 0 <= offset < recovery["total"] or offset % MAX_RECORDS:
        raise Conflict("恢复分片游标无效", code="ledger_recovery_ack_mismatch")
    return {**recovery, "offset": offset, "records": recovery["records"][offset : offset + MAX_RECORDS]}


def audit(session, cid, recovery, phase):
    add_log(
        session,
        actor_name="Agent",
        action=f"clients.ledger_recovery.{phase}",
        resource="clients",
        target_id=cid,
        status="succeeded",
        http_status=200,
        details={"recovery_id": recovery["id"], "records": len(recovery["records"])},
    )


def matches_baseline(data, recovery):
    if data.get("recovery_id") != recovery["id"] or data.get("sequence") != recovery["sequence"]:
        return False
    if "client_traffic_days" in recovery and data.get("client_traffic_days") != recovery["client_traffic_days"]:
        return False
    rows = data.get("records")
    if "digest" in recovery:
        return rows == [] and data.get("recovery_digest") == recovery["digest"]
    if not isinstance(rows, list) or len(rows) != len(recovery["records"]):
        return False
    indexed = {}
    for row in rows:
        if not isinstance(row, dict):
            return False
        identity = (row.get("user_uuid"), row.get("inbound_id"))
        if not all(isinstance(value, str) for value in identity) or identity in indexed:
            return False
        indexed[identity] = row
    for baseline in recovery["records"]:
        row = indexed.get((baseline["user_uuid"], baseline["inbound_id"]))
        if row is None:
            return False
        for field in ("uplink", "downlink", "billed_bytes", "remainder", "reset_sequence", "state", "connections"):
            if row.get(field) != baseline[field]:
                return False
        for field in ("period_start", "next_reset"):
            try:
                if utc_timestamp(row.get(field)) != utc_timestamp(baseline[field]):
                    return False
            except (ValueError, TypeError):
                return False
    return True


async def reconcile(session: AsyncSession, cid, auth, data):
    previous = dict(auth.report or {})
    generation = data["generation"]
    retired = list(previous.get("retired_generations", []))
    if generation in retired or (
        (generation != previous.get("generation") or previous.get("recovery_pending"))
        and re.fullmatch(r"[0-9a-f]{32}", generation)
        and await session.scalar(
            select(RetiredLedger.generation).where(
                RetiredLedger.client_id == cid, RetiredLedger.generation == generation
            )
        )
    ):
        raise Conflict("旧账本代次已退役", code="ledger_generation_retired")
    pending = previous.get("recovery_pending")
    recovery = pending
    supported = data.get("ledger_protocol") == 1
    fresh = (
        supported
        and data.get("recovery_eligible") is True
        and data.get("storage_error") is False
        and data.get("sequence") == "1"
        and data.get("client_traffic_days", {}) == {}
        and data.get("records") == []
        and not data.get("authorization_revision")
        and not data.get("recovery_id")
        and not data.get("keys")
    )
    if recovery and recovery["generation"] == generation:
        if data.get("storage_error") is True:
            raise Conflict("恢复账本存储异常", code="ledger_recovery_storage_error")
        if matches_baseline(data, recovery):
            # The Agent still has no lease. Its baseline ACK and the new report
            # cursor commit together, before a generation-bound grant is compiled.
            previous.pop("recovery_pending", None)
            identities = {(r["user_uuid"], r["inbound_id"]) for r in recovery["records"]}
            rows = (
                await session.execute(
                    select(PlanUsage, User.uuid)
                    .join(InboundIdentity, InboundIdentity.id == PlanUsage.inbound_id)
                    .join(User, User.id == PlanUsage.user_id)
                    .where(InboundIdentity.client_id == cid)
                )
            ).all()
            for usage, user_uuid in rows:
                if (user_uuid, usage.inbound_id) in identities:
                    # Keep requested/applied reset markers and counters intact.
                    # The restored baseline can precede a pending manual reset;
                    # that reset is delivered in the next grant, not rejected here.
                    usage.report_sequence = int(recovery["sequence"])
            previous.update(
                generation=generation,
                sequence=recovery["sequence"],
                recovery_id=recovery["id"],
                ledger_protocol=1,
                applied_revision="",
                keys=[],
                reported_at=utc_now(),
                error="授权尚未应用",
                ledger_error="",
                client_traffic_fault=False,
                client_traffic_sample_error=data.get("client_traffic_sample_error") is True,
                client_traffic_supported="client_traffic_days" in data,
                client_traffic_source="interface" if data.get("client_traffic_source") == "interface" else "xray",
                client_traffic_days=data.get("client_traffic_days", {}),
                client_traffic_since=previous.get("client_traffic_since") or utc_now(),
                source_geoip=data.get("source_geoip") is True,
                inbound_ip_filter=data.get("inbound_ip_filter") is True,
                ip_policy_version=data.get("ip_policy_version", 0),
            )
            auth.report = previous
            audit(session, cid, recovery, "confirmed")
            return None
        if fresh:
            return recovery_page(recovery, data)
        raise Conflict("恢复账本回执不匹配", code="ledger_recovery_ack_mismatch")
    old_generation = previous.get("generation")
    # A fresh install also seeds any existing usage when no generation was yet
    # bound (for example an old controller record without a first report).
    changed = old_generation != generation and bool(old_generation or fresh)
    if not changed and not recovery:
        return None
    if not fresh or not re.fullmatch(r"[0-9a-f]{32}", generation):
        logger.warning(
            "账本代次变更被拒绝 client_id={} fresh={} supported={} eligible={} storage_healthy={} pristine_sequence={} empty_records={} empty_days={} no_authorization={} no_recovery={} no_keys={}",
            cid,
            fresh,
            supported,
            data.get("recovery_eligible") is True,
            data.get("storage_error") is False,
            data.get("sequence") == "1",
            data.get("records") == [],
            data.get("client_traffic_days", {}) == {},
            not data.get("authorization_revision"),
            not data.get("recovery_id"),
            not data.get("keys"),
        )
        raise Conflict("账本代次变化，请人工核对", code="ledger_generation_changed")
    # A second reinstall before ACK can replace only a pristine target; retire
    # the abandoned target as well so delayed reports cannot reverse recovery.
    old = recovery["generation"] if recovery else old_generation
    if old:
        retired.append(old)
    session.add_all(RetiredLedger(client_id=cid, generation=old) for old in set(retired))
    rows = (
        await session.execute(
            select(PlanUsage, User.uuid)
            .join(InboundIdentity, InboundIdentity.id == PlanUsage.inbound_id)
            .join(User, User.id == PlanUsage.user_id)
            .where(InboundIdentity.client_id == cid)
            .order_by(PlanUsage.user_id, PlanUsage.inbound_id)
            .limit(100001)
        )
    ).all()
    if len(rows) > 100000:
        raise Conflict("恢复账本超过限制", code="ledger_recovery_limit")
    if len(rows) > MAX_RECORDS and data.get("recovery_chunks") is not True:
        raise Conflict("请升级 Agent 以分批恢复账本", code="agent_upgrade_required")
    sequence = max([int(previous.get("sequence", "0")), 1] + [u.report_sequence for u, _ in rows]) + 1
    if sequence >= 2**63:
        raise Conflict("恢复账本超过限制", code="ledger_recovery_limit")
    # 保留已确认计费余数及请求/已应用重置标记，恢复不隐含重置。
    now = utc_now()
    baseline = [
        {
            "user_uuid": user_uuid,
            "inbound_id": u.inbound_id,
            "uplink": str(int(u.uplink)),
            "downlink": str(int(u.downlink)),
            "billed_bytes": str(int(u.billed_bytes)),
            "remainder": str(u.remainder),
            "period_start": u.period_start or now,
            "next_reset": u.next_reset or ZERO_TIME,
            "reset_sequence": u.applied_reset_sequence or "0",
            "connections": 0,
            "state": "revoked",
        }
        for u, user_uuid in rows
    ]
    publication = await session.scalar(
        select(XrayPublication).where(XrayPublication.client_id == cid).order_by(XrayPublication.id.desc()).limit(1)
    )
    recovery = {
        "id": new_id(),
        "generation": generation,
        "sequence": str(sequence),
        "records": baseline,
        "stopped": bool(publication and publication.report.get("runtime", publication.report).get("stopped") is True),
    }
    if previous.get("client_traffic_days"):
        if "client_traffic_days" not in data:
            raise Conflict("恢复客户端流量需要支持该策略的 Agent", code="agent_upgrade_required")
        interface = data.get("client_traffic_source") == "interface"
        days = {}
        for day, row in previous["client_traffic_days"].items():
            if interface and "bytes" in row:
                row = {"rx": "0", "tx": "0", **({"legacy": row["bytes"]} if int(row["bytes"]) else {})}
            if (not interface and "rx" in row) or ("legacy" in row and data.get("recovery_chunks") is not True):
                raise Conflict("当前 Agent 无法无损恢复客户端流量，请升级", code="agent_upgrade_required")
            days[day] = row
        recovery["client_traffic_days"] = days
    if len(baseline) > MAX_RECORDS:
        recovery.update(total=len(baseline), digest=baseline_digest(recovery))
    page = recovery_page(recovery, data)
    if len(encode(page).encode()) > 2 * 1024 * 1024:
        raise Conflict("恢复账本超过限制", code="ledger_recovery_limit")
    auth.report = {
        **previous,
        "retired_generations": [],
        "recovery_pending": recovery,
        "error": "账本初始化或恢复中，等待 Agent 持久化确认",
    }
    audit(session, cid, recovery, "prepared")
    return page
