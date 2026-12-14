"""Subscription relay selection uses draft identities. Export uses published endpoints."""

from sqlalchemy import Text, cast, select

from app.common.errors import Conflict, Invalid
from app.models import Client, User, XrayVersion
from app.models.plans import Plan, PlanInbound, UserInbound
from app.services.fleet.clients import is_online
from app.services.subscription.settings import client_host, published_endpoints
from app.services.xray import queries


def target_key(forward):
    if not forward or not forward.get("enable") or forward.get("targetType") != "inbound":
        return None
    target = forward.get("targetInbound")
    if not target or target.get("kind") != "inbound" or not target.get("clientId") or not target.get("resourceId"):
        return None
    return f"{target['clientId']}:{target['resourceId']}"


def by_id(editor):
    return {item["id"]: item for item in editor.get("forwards", []) if target_key(item)}


async def catalog(plans):
    items = []
    async with plans.db.session() as session:
        drafts = await queries.latest_many(session, XrayVersion)
        relays = {cid: forwards for cid, version in drafts.items() if (forwards := by_id(version.editor))}
        if not relays:
            return {"items": []}
        published = await published_endpoints(session, list(relays))
        for client in await session.scalars(select(Client).where(Client.id.in_(list(relays))).order_by(Client.id)):
            row = published.get(client.id)
            active = by_id(row[2].editor) if row else {}
            for fid, forward in relays[client.id].items():
                key = target_key(forward)
                items.append(
                    {
                        "target_key": key,
                        "client_id": client.id,
                        "client_name": client.name,
                        "forward_id": fid,
                        "remark": forward.get("remark", ""),
                        "host": client_host(client) or "",
                        "port": forward["port"],
                        "network": forward["network"],
                        "online": is_online(plans.clients, client),
                        "published": target_key(active.get(fid)) == key,
                    }
                )
    return {"items": items}


async def validate(session, rules):
    ids = {ref["client_id"] for rule in rules for ref in rule["relay_forwards"]}
    if not ids:
        return
    existing = list(await session.scalars(select(Client.id).where(Client.id.in_(ids))))
    drafts = await queries.latest_many(session, XrayVersion, existing)
    forwards = {cid: by_id(version.editor) for cid, version in drafts.items()}
    for rule in rules:
        for ref in rule["relay_forwards"]:
            cid, fid = ref["client_id"], ref["forward_id"]
            forward = forwards.get(cid, {}).get(fid)
            if rule["key"].startswith(cid + ":") or target_key(forward) != rule["key"]:
                raise Invalid(f"中转转发 {cid}:{fid} 不存在、已停用或未指向入站 {rule['key']}")


async def protect_removal(session, cid, removed=None, *, remarks=None):
    """Check every subscription to this client on deletion, or just the changed forward IDs on edit."""
    if removed is not None and not removed:
        return
    remarks = remarks or {}
    plan_rows = (
        await session.execute(
            select(Plan.name, PlanInbound.relay_forwards)
            .join(Plan, Plan.id == PlanInbound.plan_id)
            .where(cast(PlanInbound.relay_forwards, Text) != "[]")
        )
    ).all()
    user_rows = (
        await session.execute(
            select(User.username, UserInbound.user_id, UserInbound.relay_forwards)
            .outerjoin(User, User.id == UserInbound.user_id)
            .where(cast(UserInbound.relay_forwards, Text) != "[]")
        )
    ).all()
    owners_by_fid: dict[str, list[str]] = {}
    for plan_name, refs in plan_rows:
        for ref in refs:
            if ref["client_id"] == cid and (removed is None or ref["forward_id"] in removed):
                owners_by_fid.setdefault(ref["forward_id"], []).append(f"套餐「{plan_name}」")
    for username, user_id, refs in user_rows:
        for ref in refs:
            if ref["client_id"] == cid and (removed is None or ref["forward_id"] in removed):
                owners_by_fid.setdefault(ref["forward_id"], []).append(f"用户直绑（{username or user_id}）")
    if owners_by_fid:
        fid, owners = next(iter(owners_by_fid.items()))
        remark = (remarks.get(fid) or "").strip()
        label = f"「{remark}」（{fid}）" if remark else fid
        unique_owners = "、".join(dict.fromkeys(owners))
        raise Conflict(f"端口转发 {label} 仍被 {unique_owners} 引用，请先取消该中转引用")
