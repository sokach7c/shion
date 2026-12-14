from __future__ import annotations

import json
from decimal import ROUND_CEILING, Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import NotFound
from app.models import InboundIdentity
from app.models.plans import (
    PlanUsage,
    TrafficMode,
)
from app.schemas.plans import bytes_to_gib, gib_to_bytes
from app.services.plans.access import Grant

PROTOCOLS = {"vless", "vmess", "trojan", "hysteria", "shadowsocks", "mixed", "http"}
PLAN_FIELDS = (
    "name",
    "description",
    "group_name",
    "is_favorite",
    "cycle_days",
    "is_reset",
    "reset_day",
    "traffic_mode",
)
RULE_FIELDS = (
    "relay_forwards",
    "traffic_limit_gb",
    "speed_limit_mbps",
    "connection_limit",
    "ip_limit",
    "ip_filter",
    "multiplier",
    "traffic_mode",
    "traffic_direction",
)
ASSIGN_FIELDS = ("starts_at", "expires_at", "is_reset", "reset_day")
USAGE_FIELDS = (
    "uplink",
    "downlink",
    "billed_bytes",
    "connections",
    "state",
    "period_start",
    "next_reset",
    "reported_at",
)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def fields(row, names):
    return {
        key: (
            format(value, ".2f" if key in {"traffic_limit_gb", "speed_limit_mbps", "multiplier"} else "f")
            if isinstance(value, Decimal)
            else str(value)
            if key in {"uplink", "downlink", "billed_bytes"}
            else value
        )
        for key in names
        for value in [bytes_to_gib(row.traffic_limit_bytes) if key == "traffic_limit_gb" else getattr(row, key)]
    }


def limit_columns(values: dict) -> dict:
    """接口字段转为持久化列：流量额度 GiB → 字节。"""
    result = {key: value for key, value in values.items() if key != "traffic_limit_gb"}
    if "traffic_limit_gb" in values:
        result["traffic_limit_bytes"] = gib_to_bytes(values["traffic_limit_gb"])
    return result


def usage_fields(usage) -> dict:
    return {**fields(usage, USAGE_FIELDS), "reset_sequence": usage.reset_sequence or "0"}


def new_usage(uid, iid) -> PlanUsage:
    return PlanUsage(
        user_id=uid,
        inbound_id=iid,
        reset_sequence=None,
        uplink=0,
        downlink=0,
        billed_bytes=0,
        period_start=None,
        next_reset=None,
        state="pending",
        connections=0,
        reported_at=None,
    )


def effective(rule, override, key):
    """个人覆盖 null 继承套餐/直绑规则，0 表示不限。"""
    value = getattr(override, key) if override else None
    return value if value is not None else getattr(rule, key)


def usage_baseline(usage) -> dict:
    return {
        "baseline_uplink": str(usage.uplink) if usage else "0",
        "baseline_downlink": str(usage.downlink) if usage else "0",
        "baseline_billed_bytes": str(usage.billed_bytes) if usage else "0",
        "baseline_period_start": (usage.period_start or "") if usage else "",
        "baseline_next_reset": (usage.next_reset or "") if usage else "",
    }


def policy_terms(grant: Grant, usage, *, include_baseline=True) -> dict:
    """下发 Agent 的单用户入站策略条款；订阅页按同一口径核对授权是否已确认。"""
    rule, override, period = grant.limits, grant.override, grant.period
    speed = effective(rule, override, "speed_limit_mbps")
    return {
        **(usage_baseline(usage) if include_baseline else {}),
        "credential_version": str(grant.credential_version),
        "starts_at": period.starts_at,
        "expires_at": period.expires_at,
        "traffic_limit_bytes": str(effective(rule, override, "traffic_limit_bytes")),
        "speed_limit_bytes": str(int((speed * 125000).to_integral_value(rounding=ROUND_CEILING))),
        "ip_limit": str(effective(rule, override, "ip_limit")),
        "ip_filter": effective(rule, override, "ip_filter"),
        "connection_limit": str(effective(rule, override, "connection_limit")),
        "multiplier_units": str(int(rule.multiplier * 10000)),
        "billing_factor": str(2 if grant.traffic_mode == TrafficMode.TWOWAY else 1),
        "traffic_direction": rule.traffic_direction,
        "monthly_reset": period.is_reset,
        "reset_day": period.reset_day,
        "reset_sequence": (usage.reset_sequence or "0") if usage else "0",
    }


async def require(session: AsyncSession, model, key):
    row = await session.get(model, key)
    if row is None:
        raise NotFound("关联对象不存在")
    return row


async def get_identities(session: AsyncSession):
    rows = list(await session.scalars(select(InboundIdentity)))
    return {r.id: r for r in rows}


async def get_usage(session: AsyncSession, uid, iid):
    u = await session.scalar(select(PlanUsage).where(PlanUsage.user_id == uid, PlanUsage.inbound_id == iid))
    if u is None:
        u = new_usage(uid, iid)
        session.add(u)
        await session.flush()
    return u
