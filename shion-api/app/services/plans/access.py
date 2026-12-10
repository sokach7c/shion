"""Disjoint package and direct grants share credential and ledger identities."""

from dataclasses import dataclass

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.models import InboundIdentity, User
from app.models.plans import (
    Plan,
    PlanInbound,
    PlanUsage,
    UserCredential,
    UserInbound,
    UserPlan,
    UserPlanOverride,
)
from app.services.subscription.short_links import revoke_user_links


@dataclass(frozen=True, slots=True)
class Grant:
    """一条用户 × 稳定入站授权。

    套餐授权：period 为用户套餐分配，limits 为套餐入站规则，traffic_mode 为规则值或继承套餐值。
    直绑授权：同一 UserInbound 同时提供期限与限额，没有个人覆盖。
    """

    user: User
    period: UserPlan | UserInbound
    limits: PlanInbound | UserInbound
    override: UserPlanOverride | None
    traffic_mode: str
    credential_version: int = 0

    @property
    def inbound_id(self) -> str:
        return self.limits.inbound_id

    @property
    def direct(self) -> bool:
        return isinstance(self.period, UserInbound)


async def grants(session: AsyncSession, uid=None, inbound_ids=None) -> list[Grant]:
    query = (
        select(UserPlan, User, PlanInbound, Plan)
        .join(User, User.id == UserPlan.user_id)
        .join(Plan, Plan.id == UserPlan.plan_id)
        .join(PlanInbound, PlanInbound.plan_id == Plan.id)
    )
    direct = select(UserInbound, User).join(User, User.id == UserInbound.user_id)
    if uid is not None:
        query = query.where(User.id == uid)
        direct = direct.where(User.id == uid)
    if inbound_ids is not None:
        query = query.where(PlanInbound.inbound_id.in_(inbound_ids))
        direct = direct.where(UserInbound.inbound_id.in_(inbound_ids))
    rows = (await session.execute(query)).all()
    overrides = {
        (o.assignment_id, o.inbound_id): o
        for o in await session.scalars(
            select(UserPlanOverride).where(UserPlanOverride.assignment_id.in_([a.id for a, _, _, _ in rows]))
        )
    }
    versions = dict((await session.execute(select(UserCredential.user_id, UserCredential.version))).all())
    result = [
        Grant(u, a, r, overrides.get((a.id, r.inbound_id)), r.traffic_mode or p.traffic_mode, versions.get(u.id, 0))
        for a, u, r, p in rows
    ]
    seen = {(g.user.id, g.inbound_id) for g in result}
    for a, u in await session.execute(direct):
        if (u.id, a.inbound_id) in seen:
            raise Conflict("套餐与直绑入站冲突，请先解除重复关联")
        result.append(Grant(u, a, a, None, a.traffic_mode, versions.get(u.id, 0)))
    return result


async def has_access(session: AsyncSession, uid):
    return bool(
        await session.scalar(select(UserPlan.id).join(Plan, Plan.id == UserPlan.plan_id).where(UserPlan.user_id == uid))
    ) or bool(await session.scalar(select(UserInbound.id).where(UserInbound.user_id == uid).limit(1)))


async def validate_exclusive(session: AsyncSession):
    overlap = await session.execute(
        select(User.username, InboundIdentity.editor_id)
        .select_from(UserInbound)
        .join(User, User.id == UserInbound.user_id)
        .join(UserPlan, UserPlan.user_id == UserInbound.user_id)
        .join(
            PlanInbound, (PlanInbound.plan_id == UserPlan.plan_id) & (PlanInbound.inbound_id == UserInbound.inbound_id)
        )
        .join(InboundIdentity, InboundIdentity.id == UserInbound.inbound_id)
        .limit(10)
    )
    names = [f"{name} / {eid}" for name, eid in overlap]
    if names:
        raise Conflict("套餐与直绑入站不能重复，请先解除冲突关联：" + "、".join(names))


async def validate_capacity(session: AsyncSession):
    await validate_exclusive(session)
    identities = {i.id: i.client_id for i in await session.scalars(select(InboundIdentity))}
    counts = {}
    for grant in await grants(session):
        if grant.period.enabled and grant.user.enabled:
            cid = identities.get(grant.inbound_id)
            counts[cid] = counts.get(cid, 0) + 1
            if counts[cid] > 1024:
                raise Conflict("单客户端用户入站授权超过 1024 项，请减少关联")


async def remove_user_grants(session: AsyncSession, uid):
    """删除账号时移除其套餐、直绑与覆盖项。

    计费账本当前随账号一同删除（账号删除后的身份/账本保留策略待定）。
    """
    assignment_ids = select(UserPlan.id).where(UserPlan.user_id == uid)
    await session.execute(delete(UserPlanOverride).where(UserPlanOverride.assignment_id.in_(assignment_ids)))
    await session.execute(delete(UserPlan).where(UserPlan.user_id == uid))
    await session.execute(delete(UserInbound).where(UserInbound.user_id == uid))
    await session.execute(delete(PlanUsage).where(PlanUsage.user_id == uid))

    await session.execute(delete(UserCredential).where(UserCredential.user_id == uid))
    await revoke_user_links(session, uid)
