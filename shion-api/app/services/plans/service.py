"""套餐资源、凭据生成及稳定业务入口。"""

from __future__ import annotations

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.core.database import Database
from app.core.vault import derive_key
from app.models import InboundIdentity
from app.models.plans import ClientAuthorization, PlanInbound, PlanUsage, UserCredential, UserInbound, UserPlanOverride
from app.services.xray.policies import client_credential

from .grants import assign as assign
from .grants import delete_plan as delete_plan
from .grants import inbound_plan_usages as inbound_plan_usages
from .grants import list_items as list_items
from .grants import remove_assignment as remove_assignment
from .grants import renew_assignment as renew_assignment
from .grants import reset_usage as reset_usage
from .grants import save_plan as save_plan
from .grants import serialize_plan as serialize_plan
from .grants import set_assignment_enabled as set_assignment_enabled
from .usage import ASSIGN_FIELDS as ASSIGN_FIELDS
from .usage import PLAN_FIELDS as PLAN_FIELDS
from .usage import PROTOCOLS as PROTOCOLS
from .usage import RULE_FIELDS as RULE_FIELDS
from .usage import effective as effective
from .usage import fields as fields
from .usage import get_usage as get_usage
from .usage import limit_columns as limit_columns
from .usage import new_usage as new_usage
from .usage import policy_terms as policy_terms
from .usage import require as require
from .usage import usage_fields as usage_fields


class PlanResources:
    def __init__(self, db: Database, clients=None):
        self.db = db
        self.clients = clients
        self.credential_key = derive_key("plan-credentials:")
        if clients is not None:
            clients.removal_guards.append(protect_client_removal)
            clients.delete_in_session.append(delete_client_records)


def open_grant(runtime_state, row) -> dict:
    return row.payload


async def protect_client_removal(session: AsyncSession, cid):
    identities = select(InboundIdentity.id).where(InboundIdentity.client_id == cid)
    for model in (PlanInbound, UserInbound):
        if await session.scalar(select(model.id).where(model.inbound_id.in_(identities)).limit(1)):
            raise Conflict("客户端入站仍被套餐或用户直绑引用，请先解除引用")


async def delete_client_records(session: AsyncSession, cid):
    identities = select(InboundIdentity.id).where(InboundIdentity.client_id == cid)
    await session.execute(delete(ClientAuthorization).where(ClientAuthorization.client_id == cid))
    for model in (PlanUsage, UserPlanOverride):
        await session.execute(delete(model).where(model.inbound_id.in_(identities)))


async def get_client(runtime_state: PlanResources, user, identity, inbound, *, session):
    version = await session.scalar(select(UserCredential.version).where(UserCredential.user_id == user.id))
    email = (
        f"shion-{user.uuid}-{identity.id}"
        if inbound["protocol"] in {"mixed", "http"}
        else f"shion:{user.uuid}:{identity.id}"
    )
    return client_credential(runtime_state.credential_key, f"{user.uuid}:{identity.id}", version or 0, email, inbound)
