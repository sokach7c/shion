"""Read-only account delivery and post-render grant verification."""

from __future__ import annotations

from sqlalchemy import func, select

import app.services.fleet.clients as _clients_service
import app.services.plans.service as _plans_service
from app.common.errors import Conflict, Forbidden
from app.models import Client, InboundIdentity, User, XrayPublication
from app.models.base import utc_now
from app.models.plans import PlanUsage
from app.services.plans.access import grants
from app.services.subscription.links import export_protocols, share_links
from app.services.subscription.names import context_for, render_name, unique_name
from app.services.subscription.settings import TEMPLATE_DATA, client_host, published_endpoints, read_in


def row_values(row):
    if row is None:
        return ()
    return tuple((column.name, str(getattr(row, column.name))) for column in row.__table__.columns)


async def fingerprint(database, uid):
    async with database.session() as session:
        return await fingerprint_in(session, uid)


async def fingerprint_in(session, uid):
    user = await session.get(User, uid)
    if not user or not user.enabled:
        raise Forbidden("账号不可用")
    rows = await effective_grants(session, user)
    clients = select(InboundIdentity.client_id).where(InboundIdentity.id.in_([grant.inbound_id for grant in rows]))
    revisions = (
        await session.execute(
            select(Client.id, Client.enabled, func.max(XrayPublication.id))
            .join(XrayPublication, XrayPublication.client_id == Client.id)
            .where(Client.id.in_(clients))
            .group_by(Client.id, Client.enabled)
            .order_by(Client.id)
        )
    ).all()
    return (
        user.uuid,
        tuple(revisions),
        tuple(
            sorted(
                (
                    grant.inbound_id,
                    grant.credential_version,
                    row_values(grant.period),
                    row_values(grant.limits),
                    row_values(grant.override),
                )
                for grant in rows
            )
        ),
    )


async def verify(database, uid, expected):
    if await fingerprint(database, uid) != expected:
        raise Conflict("授权或节点凭据已变化，请重新获取订阅")


async def effective_grants(session, user, *, for_editor=False):
    now = utc_now()
    access = await grants(session, user.id)
    usages = {
        usage.inbound_id: usage
        for usage in await session.scalars(select(PlanUsage).where(PlanUsage.user_id == user.id))
    }
    result = []
    for grant in access:
        period = grant.period
        if not period.enabled or not period.starts_at <= now < period.expires_at:
            continue
        usage = usages.get(grant.inbound_id)
        limit = _plans_service.effective(grant.limits, grant.override, "traffic_limit_bytes")
        if usage and ((limit and usage.billed_bytes >= limit) or (for_editor and usage.state != "active")):
            continue
        result.append(grant)
    return result


async def generate(plans, clients, session, user, assignment, *, require_available=True, for_editor=False):
    """The caller resolves the subject; this function never compiles or writes grants."""
    result = {"entries": [], "nodes": [], "warnings": []}

    if not user or not user.enabled:
        raise Conflict("账号不可用，无法导出")
    access = await effective_grants(session, user, for_editor=for_editor)
    if not access:
        if for_editor:
            return result
        raise Conflict("当前没有生效且额度可用的入站授权，无法导出")
    identities = {
        i.id: i
        for i in await session.scalars(
            select(InboundIdentity).where(InboundIdentity.id.in_([g.inbound_id for g in access]))
        )
    }
    if any(g.inbound_id not in identities for g in access):
        raise Conflict("授权入站身份缺失，请核对套餐及直绑入站记录")
    pairs = [(g, identities[g.inbound_id]) for g in access]
    pairs.sort(key=lambda pair: (pair[1].client_id, pair[1].editor_id))
    endpoints = await published_endpoints(session, {identity.client_id for _, identity in pairs})

    name_template = (await read_in(session)).node_name_template
    used_names = {"DIRECT", "REJECT", *(module["name"] for module in TEMPLATE_DATA["modules"])}
    for grant, identity in pairs:
        key = f"{identity.client_id}:{identity.editor_id}"
        row = endpoints.get(identity.client_id)
        client, publication, version = row if row else (None, None, None)
        inbound = (
            next((i for i in version.editor["inbounds"] if i["id"] == identity.editor_id), None) if version else None
        )
        name = f"{client.name if client else '未发布客户端'}[{inbound['tag'] if inbound else identity.editor_id}]"
        if not client or not publication or not inbound:
            result["warnings"].append(f"{name}：缺少已发布的节点配置，无法导出。")
            continue
        if not client.enabled or not inbound.get("enable"):
            continue
        if require_available and (not _clients_service.is_online(clients, client) or publication.status != "applied"):
            result["warnings"].append(f"{name}：节点停用、离线或配置尚未发布，暂不导出。")
            continue
        host = client_host(client)
        if not host:
            result["warnings"].append(f"{name}：缺少连接域名或可用 IP，暂不导出。")
            continue
        try:
            selected = _plans_service.get_client(plans.credential_key, grant, identity, inbound)
            target_names = set(used_names)
            names = {
                protocol: unique_name(
                    render_name(name_template, context_for(client, inbound, host, protocol)), target_names
                )
                for protocol in export_protocols(inbound)
            }
            links = share_links(inbound, selected, host, names)
            used_names.update(target_names)
            nodes = [
                {"key": f"{key}:{protocol}", "name": title, "protocol": protocol, "link": link}
                for protocol, title, link in links
            ]
            result["nodes"].extend(nodes)
            result["entries"].append(
                {
                    "key": key,
                    "name": next(iter(names.values())),
                    "host": host,
                    "links": [
                        {"key": node["key"], "label": node["protocol"].upper(), "link": node["link"]} for node in nodes
                    ],
                }
            )
        except (KeyError, ValueError, TypeError):
            result["warnings"].append(f"{name}：当前协议或传输配置无法导出分享链接。")
    return result
