"""Administrative direct grants and credential rotation; all writes retain ledgers."""

from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import select

from app.common.errors import AgentResponseError, Conflict, Invalid, NotFound
from app.core.database import Database
from app.models import Client, InboundIdentity, User, XrayVersion
from app.models.plans import ClientAuthorization, PlanUsage, UserCredential, UserInbound
from app.models.storage_types import utc_timestamp
from app.services.plans import service
from app.services.plans.access import grants, validate_capacity
from app.services.subscription import short_links
from app.services.xray import service as xray_service


async def listing(db: Database):
    async with db.session() as session:
        identities = {i.id: i for i in await session.scalars(select(InboundIdentity))}
        usage = {(u.user_id, u.inbound_id): u for u in await session.scalars(select(PlanUsage))}
        result = []
        for row in await session.scalars(select(UserInbound).order_by(UserInbound.id)):
            identity = identities.get(row.inbound_id)
            if not identity:
                raise Conflict("直绑入站身份缺失，请核对数据")
            u = usage.get((row.user_id, row.inbound_id))
            result.append(
                {
                    **service.fields(
                        row, ("id", "user_id", "enabled", "updated_at", *service.ASSIGN_FIELDS, *service.RULE_FIELDS)
                    ),
                    "key": f"{identity.client_id}:{identity.editor_id}",
                    "usage": service.fields(u, ("uplink", "downlink", "billed_bytes", "state", "reported_at"))
                    if u
                    else None,
                }
            )
        versions = dict((await session.execute(select(UserCredential.user_id, UserCredential.version))).all())
        return {
            "bindings": result,
            "credentials": [
                {"user_id": u.id, "version": versions.get(u.id, 0)} for u in await session.scalars(select(User))
            ],
        }


async def save(runtime, uid, data):
    async with runtime.db.session(write=True, lock_key="plans") as session:
        if not await session.get(User, uid):
            raise NotFound("用户不存在")
        cid, eid = data.key.split(":", 1)
        client = await session.get(Client, cid)
        version = await session.scalar(
            select(XrayVersion).where(XrayVersion.client_id == cid).order_by(XrayVersion.id.desc()).limit(1)
        )
        inbound = next((i for i in version.editor["inbounds"] if i["id"] == eid), None) if version else None
        if not client or not inbound or inbound["protocol"] not in service.PROTOCOLS:
            raise Invalid("入站不存在或不支持用户授权")
        identity = await session.scalar(
            select(InboundIdentity).where(InboundIdentity.client_id == cid, InboundIdentity.editor_id == eid)
        )
        if not identity:
            identity = InboundIdentity(client_id=cid, editor_id=eid)
            session.add(identity)
            await session.flush()
        row = await session.scalar(
            select(UserInbound).where(UserInbound.user_id == uid, UserInbound.inbound_id == identity.id)
        )
        if row and row.updated_at != data.expected_updated_at or not row and data.expected_updated_at:
            raise Conflict("直绑配置已变化，请刷新后重新编辑")
        if row is None:
            row = UserInbound(user_id=uid, inbound_id=identity.id)
            session.add(row)
        previous = datetime.fromisoformat(row.updated_at) if row.updated_at else None
        payload = data.model_dump()
        values = {key: payload[key] for key in (*service.ASSIGN_FIELDS, *service.RULE_FIELDS, "enabled")}
        for key, value in service.limit_columns(values).items():
            setattr(row, key, utc_timestamp(value) if isinstance(value, datetime) else value)
        now = datetime.now(UTC)
        row.updated_at = str(utc_timestamp(max(now, previous + timedelta(milliseconds=1)) if previous else now))
        await session.flush()
        await validate_capacity(session)
        return {"id": row.id}


async def remove(db: Database, uid, binding_id, expected):
    async with db.session(write=True, lock_key="plans") as session:
        row = await session.get(UserInbound, binding_id)
        if not row or row.user_id != uid:
            raise NotFound("直绑配置不存在")
        if row.updated_at != expected:
            raise Conflict("直绑配置已变化，请刷新重试")
        await session.delete(row)
        await short_links.revoke_by_target(session, "personal", uid)


async def rotate(db: Database, uid, expected):
    async with db.session(write=True, lock_key="plans") as session:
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
        authorization = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
        if not authorization or "ip_policy_version" not in authorization.report:
            raise Conflict("等待 Agent 上报来源 IP 限制能力")
        if authorization.report["ip_policy_version"] != 1:
            raise Conflict("请升级 Agent 以管理来源 IP")
        payload = {
            "user_id": uid,
            "inbound_id": identity.id,
            "action": "release" if binding else "list",
            "after": after,
            "binding": binding or "",
        }
        source_geoip = authorization.report.get("source_geoip") is True
        revision = authorization.revision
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
        "source_geoip": source_geoip,
        "missing_geoip": result.get("missing_geoip"),
        "confirmed": not result.get("missing_geoip") and result.get("applied_revision") == revision,
        "ip_limit": result.get("ip_limit"),
        "ip_filter": result.get("ip_filter"),
        "count": result["count"],
        "more": result["more"],
        "items": [{"address": i["address"], "binding": i["binding"]} for i in result["items"]],
    }
