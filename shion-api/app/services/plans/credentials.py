"""套餐用户凭据轮换与来源 IP 绑定管理。"""

import httpx
from sqlalchemy import select

from app.common.errors import AgentResponseError, Conflict, NotFound
from app.core.database import Database
from app.models import InboundIdentity, User
from app.models.plans import ClientAuthorization, UserCredential, UserPlan
from app.services.plans.access import grants
from app.services.plans.grants import plan_clients
from app.services.plans.service import PlanResources
from app.services.xray import service as xray_service


async def rotate(runtime: PlanResources, uid, expected):
    async with runtime.db.session(write=True, lock_key="plans") as session:
        user = await session.get(User, uid)
        if not user:
            raise NotFound("用户不存在")
        credential = await session.scalar(select(UserCredential).where(UserCredential.user_id == uid))
        if credential is None:
            credential = UserCredential(user_id=uid, version=0)
            session.add(credential)
        if credential.version != expected:
            raise Conflict("凭据版本已变化，请刷新重试")
        credential.version += 1
        plan_id = await session.scalar(select(UserPlan.plan_id).where(UserPlan.user_id == uid))
        targets = await plan_clients(session, plan_id) if plan_id else set()
    await runtime.wake_clients(targets)
    return {"version": credential.version, "status": "pending"}


async def source_bindings(db: Database, xray, uid, key, *, after="", binding=None):

    cid, eid = key.split(":", 1)
    async with db.session() as session:
        identity = await session.scalar(
            select(InboundIdentity).where(InboundIdentity.client_id == cid, InboundIdentity.editor_id == eid)
        )
        if not identity or not await session.get(User, uid):
            raise NotFound("用户或入站不存在")
        if not await grants(session, uid=uid, inbound_ids=[identity.id]):
            raise NotFound("用户没有该入站授权")
        revision = (
            await session.scalar(select(ClientAuthorization.revision).where(ClientAuthorization.client_id == cid)) or ""
        )
        payload = {
            "user_id": uid,
            "inbound_id": identity.id,
            "action": "release" if binding else "list",
            "after": after,
            "binding": binding or "",
        }
    try:
        async with xray_service.lock(xray, cid):
            result = await xray_service.send_managed(xray, cid, {"kind": "source_ips", "payload": payload}, timeout=10)
    except (AgentResponseError, ConnectionError, TimeoutError, httpx.TransportError):
        raise Conflict("Agent 离线或未响应，请稍后重试") from None
    if (
        not isinstance(result, dict)
        or result.get("status") != "confirmed"
        or (binding and result.get("binding") != binding)
    ):
        raise Conflict("Agent 尚未确认，请刷新绑定列表")
    if binding:
        return {"binding": binding}
    return {
        "missing_geoip": result.get("missing_geoip"),
        "confirmed": bool(revision) and not result.get("missing_geoip") and result.get("applied_revision") == revision,
        "ip_limit": result.get("ip_limit"),
        "ip_filter": result.get("ip_filter"),
        "count": result["count"],
        "more": result["more"],
        "items": [{"address": i["address"], "binding": i["binding"]} for i in result["items"]],
    }
