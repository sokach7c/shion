from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.common.errors import Conflict, Invalid
from app.models import Client, InboundIdentity, User, XrayVersion
from app.models.base import new_id, utc_now
from app.models.plans import (
    ClientAuthorization,
    Plan,
    PlanInbound,
    PlanUsage,
    UserCredential,
    UserPlan,
    UserPlanOverride,
)
from app.models.storage_types import utc_timestamp
from app.services.plans import relays
from app.services.plans.access import validate_capacity
from app.services.subscription import short_links

from .usage import (
    ASSIGN_FIELDS,
    LIMIT_FIELDS,
    PLAN_FIELDS,
    PROTOCOLS,
    RULE_FIELDS,
    fields,
    fresh,
    get_identities,
    get_usage,
    limit_columns,
    require,
    usage_fields,
)

if TYPE_CHECKING:
    from .service import PlanResources


async def serialize_plan(session: AsyncSession, row, identities, rules=None):
    if rules is None:
        rules = await session.scalars(select(PlanInbound).where(PlanInbound.plan_id == row.id).order_by(PlanInbound.id))
    return {
        "id": row.id,
        **fields(row, PLAN_FIELDS),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "inbounds": [
            {
                "key": f"{identities[r.inbound_id].client_id}:{identities[r.inbound_id].editor_id}",
                **fields(r, RULE_FIELDS),
            }
            for r in rules
            if r.inbound_id in identities
        ],
    }


async def list_items(runtime_state: PlanResources):
    async with runtime_state.db.session() as session:
        identities = await get_identities(session)
        rules_by_plan = defaultdict(list)
        for rule in await session.scalars(select(PlanInbound).order_by(PlanInbound.id)):
            rules_by_plan[rule.plan_id].append(rule)
        overrides_by_assignment = defaultdict(list)
        for override in await session.scalars(select(UserPlanOverride)):
            overrides_by_assignment[override.assignment_id].append(override)
        usage_by_user = defaultdict(list)
        for usage_row in await session.scalars(select(PlanUsage)):
            usage_by_user[usage_row.user_id].append(usage_row)
        plans = [
            await serialize_plan(session, p, identities, rules_by_plan[p.id])
            for p in await session.scalars(select(Plan).order_by(Plan.id))
        ]
        versions = dict((await session.execute(select(UserCredential.user_id, UserCredential.version))).all())
        users = [
            {
                **fields(u, ("id", "username", "uuid")),
                "enabled": bool(u.enabled),
                "credential_version": versions.get(u.id, 0),
            }
            for u in await session.scalars(select(User))
        ]
        assignments = []
        for a in await session.scalars(select(UserPlan)):
            overrides = {
                f"{identities[o.inbound_id].client_id}:{identities[o.inbound_id].editor_id}": fields(o, LIMIT_FIELDS)
                for o in overrides_by_assignment[a.id]
                if o.inbound_id in identities
            }
            usage = {
                f"{identities[u.inbound_id].client_id}:{identities[u.inbound_id].editor_id}": usage_fields(u)
                for u in usage_by_user[a.user_id]
                if u.inbound_id in identities
            }
            assignments.append(
                {
                    **fields(a, ("id", "user_id", "plan_id", "enabled", "updated_at", *ASSIGN_FIELDS)),
                    "usage": usage,
                    "limit_overrides": overrides,
                }
            )
        auth = {
            a.client_id: {
                "fresh": fresh(a.report.get("reported_at")),
                "revision": a.revision,
                **{
                    k: v
                    for k, v in a.report.items()
                    if k
                    in {
                        "applied_revision",
                        "reported_at",
                        "keys",
                        "error",
                        "client_traffic_sample_error",
                        "source_geoip_pending",
                    }
                },
            }
            for a in await session.scalars(select(ClientAuthorization).options(defer(ClientAuthorization.payload)))
        }
        return {"plans": plans, "users": users, "userPlans": assignments, "authorizations": auth}


def next_timestamp(current: str | None) -> str:
    now = datetime.now(UTC)
    if current:
        now = max(now, datetime.fromisoformat(current) + timedelta(milliseconds=1))
    return utc_timestamp(now)


async def write_plan(session: AsyncSession, row, values):
    # Only explicitly changed fields are written; metadata edits never rebuild associations.
    for key, value in limit_columns({k: values[k] for k in PLAN_FIELDS if k in values}).items():
        setattr(row, key, value)
    row.updated_at = next_timestamp(row.updated_at)
    session.add(row)
    await session.flush()
    if "inbounds" not in values:
        if values.keys() & set(LIMIT_FIELDS):
            await validate_capacity(session)
        return row.id
    await relays.validate(session, values["inbounds"])
    await session.execute(delete(PlanInbound).where(PlanInbound.plan_id == row.id))
    retained = []
    for rule in values["inbounds"]:
        cid, eid = rule["key"].split(":", 1)
        await require(session, Client, cid)
        version = await session.scalar(
            select(XrayVersion).where(XrayVersion.client_id == cid).order_by(XrayVersion.version.desc()).limit(1)
        )
        inbound = next((i for i in version.editor["inbounds"] if i["id"] == eid), None) if version else None
        if not inbound or inbound["protocol"] not in PROTOCOLS:
            raise Invalid("入站不存在或不支持用户授权")
        if inbound.get("forbidDirectUse"):
            raise Invalid("该入站已禁止直接使用，不能在套餐中选择")
        identity = await session.scalar(
            select(InboundIdentity).where(InboundIdentity.client_id == cid, InboundIdentity.editor_id == eid)
        )
        if identity is None:
            identity = InboundIdentity(client_id=cid, editor_id=eid)
            session.add(identity)
            await session.flush()
        session.add(
            PlanInbound(plan_id=row.id, inbound_id=identity.id, **limit_columns({k: rule[k] for k in RULE_FIELDS}))
        )
        retained.append(identity.id)
    await session.execute(
        delete(UserPlanOverride).where(
            UserPlanOverride.assignment_id.in_(select(UserPlan.id).where(UserPlan.plan_id == row.id)),
            UserPlanOverride.inbound_id.not_in(retained),
        )
    )
    await session.flush()
    await validate_capacity(session)
    return row.id


async def plan_clients(session: AsyncSession, plan_id: str) -> set[str]:
    return set(
        await session.scalars(
            select(InboundIdentity.client_id)
            .join(PlanInbound, PlanInbound.inbound_id == InboundIdentity.id)
            .where(PlanInbound.plan_id == plan_id)
        )
    )


async def save_plan(runtime_state: PlanResources, payload, plan_id=None, *, partial=False):
    """新建、完整更新或部分更新（partial 只写提交字段）；更新须核对 expected_updated_at。"""
    values = payload.model_dump(exclude_unset=partial)
    if "inbounds" in values:
        values["inbounds"] = [rule.model_dump() for rule in payload.inbounds]
    if "ip_filter" in values:
        values["ip_filter"] = payload.ip_filter.model_dump()
    expected = values.pop("expected_updated_at", None)
    try:
        async with runtime_state.db.session(write=True, lock_key="plans") as session:
            row = await require(session, Plan, plan_id) if plan_id else Plan()
            if plan_id and expected != row.updated_at:
                raise Conflict("套餐已被修改，请刷新后重新编辑")
            targets = set()
            if plan_id and ("inbounds" in values or values.keys() & set(LIMIT_FIELDS)):
                targets = await plan_clients(session, plan_id)
                targets.update(rule["key"].split(":", 1)[0] for rule in values.get("inbounds", []))
            saved = await write_plan(session, row, values)
    except IntegrityError:
        raise Conflict("套餐名称或规则冲突") from None
    await runtime_state.wake_clients(targets)
    return saved


async def delete_plan(runtime_state: PlanResources, pid):
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        row = await require(session, Plan, pid)
        if await session.scalar(select(UserPlan.id).where(UserPlan.plan_id == pid).limit(1)):
            raise Conflict("请先解除用户关联")
        await session.execute(delete(PlanInbound).where(PlanInbound.plan_id == pid))
        await session.delete(row)


async def assign(runtime_state: PlanResources, uid, payload, expected_id=None):
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        await require(session, User, uid)
        await require(session, Plan, payload.plan_id)
        a = await session.scalar(select(UserPlan).where(UserPlan.user_id == uid))
        if expected_id and (a is None or a.id != expected_id):
            raise Conflict("用户套餐已变化")
        # 新建要求尚无关联；编辑核对表单读取时的版本，避免旧表单覆盖。
        if (a.updated_at if a else None) != payload.expected_updated_at:
            raise Conflict("用户套餐已被修改，请刷新后重新编辑")
        targets = await plan_clients(session, a.plan_id) if a and a.plan_id != payload.plan_id else set()
        if a is None:
            a = UserPlan(user_id=uid, enabled=True)
            session.add(a)
        a.plan_id = payload.plan_id
        a.updated_at = next_timestamp(a.updated_at)
        for key in ASSIGN_FIELDS:
            value = getattr(payload, key)
            setattr(a, key, utc_timestamp(value) if isinstance(value, datetime) else value)
        await session.flush()
        await session.execute(delete(UserPlanOverride).where(UserPlanOverride.assignment_id == a.id))
        identities = await get_identities(session)
        allowed = {
            f"{identities[r.inbound_id].client_id}:{identities[r.inbound_id].editor_id}": r.inbound_id
            for r in await session.scalars(select(PlanInbound).where(PlanInbound.plan_id == a.plan_id))
        }
        targets.update(identities[iid].client_id for iid in allowed.values())
        for key, value in payload.limit_overrides.items():
            if key not in allowed:
                raise Invalid("覆盖项不属于套餐")
            session.add(
                UserPlanOverride(assignment_id=a.id, inbound_id=allowed[key], **limit_columns(value.model_dump()))
            )
        await session.flush()
        await validate_capacity(session)
    await runtime_state.wake_clients(targets)
    return a.id


async def remove_assignment(runtime_state: PlanResources, aid):
    """解除用户套餐并撤销其订阅外链；账本保留。"""
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        a = await require(session, UserPlan, aid)
        targets = await plan_clients(session, a.plan_id)
        await session.execute(delete(UserPlanOverride).where(UserPlanOverride.assignment_id == aid))

        await short_links.revoke_by_target(session, "personal", a.user_id)
        await session.delete(a)
    await runtime_state.wake_clients(targets)


async def set_assignment_enabled(runtime_state: PlanResources, aid, enabled):
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        a = await require(session, UserPlan, aid)
        a.enabled = enabled
        a.updated_at = next_timestamp(a.updated_at)
        await session.flush()
        await validate_capacity(session)
        targets = await plan_clients(session, a.plan_id)
    await runtime_state.wake_clients(targets)


async def renew_assignment(runtime_state: PlanResources, aid, days):
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        a = await require(session, UserPlan, aid)
        current = datetime.fromisoformat(a.expires_at)
        base = max(current, datetime.now(UTC)) if days > 0 else current
        try:
            expires = base + timedelta(days=days)
        except OverflowError:
            raise Invalid("到期时间超出可用范围") from None
        if expires <= datetime.fromisoformat(a.starts_at):
            raise Invalid("到期时间无效")
        a.expires_at = utc_timestamp(expires)
        a.updated_at = next_timestamp(a.updated_at)
        targets = await plan_clients(session, a.plan_id)
    await runtime_state.wake_clients(targets)


async def reset_usage(runtime_state: PlanResources, aid, key):
    async with runtime_state.db.session(write=True, lock_key="plans") as session:
        a = await require(session, UserPlan, aid)
        cid, eid = key.split(":", 1)
        identity = await session.scalar(
            select(InboundIdentity).where(InboundIdentity.client_id == cid, InboundIdentity.editor_id == eid)
        )
        if not identity or not await session.scalar(
            select(PlanInbound.id).where(PlanInbound.plan_id == a.plan_id, PlanInbound.inbound_id == identity.id)
        ):
            raise Invalid("入站不属于套餐")
        usage = await get_usage(session, a.user_id, identity.id)
        usage.reset_sequence = new_id()
        usage.uplink = usage.downlink = usage.billed_bytes = usage.connections = 0
        usage.period_start = utc_now()
        usage.next_reset = None
        usage.state = "active"
    await runtime_state.wake_clients({cid})


async def inbound_plan_usages(session: AsyncSession, cid, editor_ids):
    """Active plan rules protect stable inbound identities from draft deletion."""
    rows = await session.execute(
        select(Plan.id, Plan.name)
        .join(PlanInbound, PlanInbound.plan_id == Plan.id)
        .join(InboundIdentity, InboundIdentity.id == PlanInbound.inbound_id)
        .where(InboundIdentity.client_id == cid, InboundIdentity.editor_id.in_(editor_ids))
        .distinct()
        .order_by(Plan.id)
    )
    return [{"id": row.id, "name": row.name} for row in rows]
