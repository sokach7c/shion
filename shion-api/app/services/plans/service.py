"""套餐资源、凭据生成及稳定业务入口。"""

from __future__ import annotations

import asyncio

from sqlalchemy import delete, event, inspect, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.core.database import Database
from app.core.vault import derive_key
from app.models import Client, InboundIdentity, XrayPublication, XrayVersion
from app.models.plans import ClientAuthorization, PlanInbound, PlanUsage, UserPlanOverride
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
from .usage import LIMIT_FIELDS as LIMIT_FIELDS
from .usage import PLAN_FIELDS as PLAN_FIELDS
from .usage import PROTOCOLS as PROTOCOLS
from .usage import effective as effective
from .usage import fields as fields
from .usage import get_usage as get_usage
from .usage import limit_columns as limit_columns
from .usage import new_usage as new_usage
from .usage import policy_terms as policy_terms
from .usage import require as require
from .usage import usage_fields as usage_fields


def route_references(report):
    runtime = report.get("runtime", report)
    return (
        report.get("delivery_retired"),
        *(runtime.get(key) for key in ("cached_revision", "applied_revision", "desired_revision")),
    )


def route_changed(row, session):
    if row in session.new or row in session.deleted or isinstance(row, XrayVersion):
        return True
    attrs = inspect(row).attrs
    if isinstance(row, Client):
        return attrs.enabled.history.has_changes()
    if attrs.status.history.has_changes() or attrs.version.history.has_changes():
        return True
    history = attrs.report.history
    return history.has_changes() and (
        not history.deleted or route_references(history.deleted[0]) != route_references(row.report)
    )


class PlanResources:
    def __init__(self, db: Database, clients=None, *, wake=None):
        self.db = db
        self.clients = clients
        self.credential_key = derive_key("plan-credentials:")
        self.compiled_auth: dict[str, dict] = {}
        self.routes: dict[str, set[str]] | None = None
        self.route_generation = 0
        self.route_lock = asyncio.Lock()
        db.observe_writes(self.observe_routes)
        self.wake = wake
        if clients is not None:
            clients.removal_guards.append(protect_client_removal)
            clients.delete_in_session.append(self.delete_client_records)

    def invalidate_routes(self):
        self.route_generation += 1
        self.routes = None

    def observe_routes(self, session, after_commit):
        # Runtime counters and volatile receipt fields do not change routing dependencies.
        @event.listens_for(session, "before_flush")
        def changes(current, *_):
            for row in (*current.new, *current.deleted, *current.dirty):
                if isinstance(row, (Client, XrayVersion, XrayPublication)) and route_changed(row, current):
                    after_commit.add(self.invalidate_routes)
                    return

        @event.listens_for(session, "do_orm_execute")
        def bulk(statement):
            if statement.is_update or statement.is_delete or statement.is_insert:
                if statement.bind_mapper and statement.bind_mapper.class_ in (Client, XrayVersion, XrayPublication):
                    after_commit.add(self.invalidate_routes)

    async def wake_clients(self, client_ids: set[str]):
        if self.wake is not None:
            await asyncio.gather(*(self.wake(cid) for cid in client_ids))

    async def delete_client_records(self, session: AsyncSession, cid):
        self.compiled_auth.pop(cid, None)
        identities = select(InboundIdentity.id).where(InboundIdentity.client_id == cid)
        await session.execute(delete(ClientAuthorization).where(ClientAuthorization.client_id == cid))
        for model in (PlanUsage, UserPlanOverride):
            await session.execute(delete(model).where(model.inbound_id.in_(identities)))


def open_grant(runtime_state, row) -> dict:
    return row.payload


async def protect_client_removal(session: AsyncSession, cid):
    identities = select(InboundIdentity.id).where(InboundIdentity.client_id == cid)
    if await session.scalar(select(PlanInbound.id).where(PlanInbound.inbound_id.in_(identities)).limit(1)):
        raise Conflict("客户端入站仍被套餐引用，请先解除引用")


def get_client(credential_key, grant, identity, inbound):
    user = grant.user
    email = (
        f"shion-{user.uuid}-{identity.id}"
        if inbound["protocol"] in {"mixed", "http"}
        else f"shion:{user.uuid}:{identity.id}"
    )
    return client_credential(credential_key, f"{user.uuid}:{identity.id}", grant.credential_version, email, inbound)
