"""Read-only account delivery and post-render grant verification."""

from __future__ import annotations

from sqlalchemy import func, select

import app.services.fleet.clients as _clients_service
import app.services.plans.service as _plans_service
from app.common.errors import Conflict, Forbidden, Invalid
from app.models import Client, InboundIdentity, User, XrayPublication
from app.models.base import utc_now
from app.models.plans import PlanUsage
from app.services.plans import relays
from app.services.plans.access import grants
from app.services.subscription.links import export_protocols, share_links
from app.services.subscription.names import context_for, next_region_index, render_name, unique_name
from app.services.subscription.settings import TEMPLATE_DATA, client_host, published_endpoints, read_in


def row_values(row):
    if row is None:
        return ()
    return tuple((column.name, str(getattr(row, column.name))) for column in row.__table__.columns)


def relay_ids(rows):
    return {ref["client_id"] for grant in rows for ref in grant.limits.relay_forwards}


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
            .where(Client.id.in_(clients) | Client.id.in_(relay_ids(rows)))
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
                    row_values(grant.plan),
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
        limit = _plans_service.effective(grant, "traffic_limit_bytes")
        if usage and ((limit and usage.billed_bytes >= limit) or (for_editor and usage.state != "active")):
            continue
        result.append(grant)
    return result


def append_endpoint(
    result,
    used_names,
    settings,
    key,
    client,
    inbound,
    credential,
    host,
    *,
    port=None,
    relay=None,
    sni_fallback=None,
    region_counts=None,
    region_indices=None,
):
    next_counts = dict(region_counts) if region_counts is not None else {}
    next_used = set(used_names)
    allocated = {}
    names = {}
    for protocol in export_protocols(inbound):
        if region_indices is not None and protocol in region_indices:
            index = region_indices[protocol]
        else:
            index = next_region_index(next_counts, client)
        allocated[protocol] = index
        context = context_for(client, inbound, host, protocol, port=port, relay=relay, region_index=index)
        name = render_name(
            settings.node_name_template, context, prefix=settings.node_name_prefix, suffix=settings.node_name_suffix
        )
        names[protocol] = unique_name(name, next_used)
    links = share_links(inbound, credential, host, names, port=port, sni_fallback=sni_fallback)
    used_names.update(next_used)
    if region_counts is not None and region_indices is None:
        region_counts.update(next_counts)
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
            "links": [{"key": node["key"], "label": node["protocol"].upper(), "link": node["link"]} for node in nodes],
        }
    )
    return allocated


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
        raise Conflict("授权入站身份缺失，请核对套餐入站记录")
    pairs = [(g, identities[g.inbound_id]) for g in access]
    pairs.sort(key=lambda pair: (pair[1].client_id, pair[1].editor_id))
    relay_clients = relay_ids(access)
    endpoints = await published_endpoints(session, {identity.client_id for _, identity in pairs} | relay_clients)
    forwards = {cid: relays.by_id(endpoints[cid][2].editor) for cid in relay_clients if cid in endpoints}
    relay_warnings = []

    settings = await read_in(session)
    used_names = {"DIRECT", "REJECT", *(module["name"] for module in TEMPLATE_DATA["modules"])}
    region_counts: dict[str, int] = {}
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
        if not client.enabled or not inbound.get("enable") or inbound.get("forbidDirectUse"):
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
            region_indices = append_endpoint(
                result, used_names, settings, key, client, inbound, selected, host, region_counts=region_counts
            )
        except (KeyError, ValueError, TypeError):
            result["warnings"].append(f"{name}：当前协议或传输配置无法导出分享链接。")
            continue
        for ref in grant.limits.relay_forwards:
            cid, fid = ref["client_id"], ref["forward_id"]
            forward = forwards.get(cid, {}).get(fid)
            if not forward or relays.target_key(forward) != key:
                relay_warnings.append(f"{name}：中转 {cid}:{fid} 尚未发布、已停用或目标已变更，已跳过。")
                continue
            relay, relay_pub, _ = endpoints[cid]
            relay_host = client_host(relay)
            label = f"{name}：中转 {relay.name}[{fid}]"
            if not relay.enabled or not relay_host:
                relay_warnings.append(f"{label} 已停用或缺少连接地址，已跳过。")
                continue
            if require_available and (not _clients_service.is_online(clients, relay) or relay_pub.status != "applied"):
                relay_warnings.append(f"{label} 离线或配置尚未生效，已跳过。")
                continue
            try:
                append_endpoint(
                    result,
                    used_names,
                    settings,
                    f"{key}:relay:{cid}:{fid}",
                    client,
                    inbound,
                    selected,
                    relay_host,
                    port=forward["port"],
                    relay=relay,
                    sni_fallback=host,
                    region_counts=region_counts,
                    region_indices=region_indices,
                )
            except (Invalid, KeyError, ValueError, TypeError):
                relay_warnings.append(f"{label} 无法生成节点名称或分享链接，已跳过。")
    # Only failures of the original endpoints should prevent a complete download.
    result["direct_errors"] = result["warnings"]
    result["warnings"] = result["direct_errors"] + relay_warnings
    return result
