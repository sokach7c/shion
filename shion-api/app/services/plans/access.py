from dataclasses import dataclass

from sqlalchemy import and_, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User
from app.models.plans import (
    Plan,
    PlanInbound,
    PlanUsage,
    UserCredential,
    UserPlan,
    UserPlanOverride,
)
from app.services.subscription.short_links import revoke_user_links


@dataclass(frozen=True, slots=True)
class Grant:
    user: User
    period: UserPlan
    limits: PlanInbound
    override: UserPlanOverride | None
    plan: Plan
    credential_version: int = 0

    @property
    def inbound_id(self) -> str:
        return self.limits.inbound_id


async def grants(session: AsyncSession, uid=None, inbound_ids=None) -> list[Grant]:
    query = (
        select(UserPlan, User, PlanInbound, Plan, UserPlanOverride, UserCredential.version)
        .select_from(UserPlan)
        .join(User, User.id == UserPlan.user_id)
        .join(Plan, Plan.id == UserPlan.plan_id)
        .join(PlanInbound, PlanInbound.plan_id == Plan.id)
        .outerjoin(
            UserPlanOverride,
            and_(
                UserPlanOverride.assignment_id == UserPlan.id,
                UserPlanOverride.inbound_id == PlanInbound.inbound_id,
            ),
        )
        .outerjoin(UserCredential, UserCredential.user_id == User.id)
    )
    if uid is not None:
        query = query.where(User.id == uid)
    if inbound_ids is not None:
        query = query.where(PlanInbound.inbound_id.in_(inbound_ids))
    return [
        Grant(user, assignment, rule, override, plan, version or 0)
        for assignment, user, rule, plan, override, version in await session.execute(query)
    ]


async def has_access(session: AsyncSession, uid):
    return bool(
        await session.scalar(select(UserPlan.id).join(Plan, Plan.id == UserPlan.plan_id).where(UserPlan.user_id == uid))
    )


async def validate_capacity(session: AsyncSession):
    from .authorization import check_payloads

    await check_payloads(session)


async def remove_user_grants(session: AsyncSession, uid):
    """删除账号时移除其套餐与覆盖项。

    计费账本当前随账号一同删除（账号删除后的身份/账本保留策略待定）。
    """
    assignment_ids = select(UserPlan.id).where(UserPlan.user_id == uid)
    await session.execute(delete(UserPlanOverride).where(UserPlanOverride.assignment_id.in_(assignment_ids)))
    await session.execute(delete(UserPlan).where(UserPlan.user_id == uid))
    await session.execute(delete(PlanUsage).where(PlanUsage.user_id == uid))

    await session.execute(delete(UserCredential).where(UserCredential.user_id == uid))
    await revoke_user_links(session, uid)
