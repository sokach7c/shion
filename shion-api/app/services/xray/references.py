"""Validate resource references across canonical client drafts and published snapshots."""

from types import SimpleNamespace

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound
from app.core.database import Database
from app.models import Client, ExternalInbound, InboundIdentity, XrayPublication, XrayVersion
from app.models.plans import UserInbound
from app.services.plans import relays
from app.services.plans.grants import inbound_plan_usages
from app.services.xray import queries
from app.services.xray.resources import requested, target


def references(editor):
    for _, _, ref in reference_owners(editor):
        yield ref


def resource_enabled(scope, item):
    return item.get("enable" if scope in {"inbounds", "forwards"} else "enabled", True)


def resource_name(item):
    if item.get("targetType") == "inbound":
        return "端口转发 " + (item.get("remark") or item["id"])
    return item.get("name") or item.get("tag") or item["id"]


def reference_owners(editor):
    """Stopping a caller does not detach its reference."""
    for scope, field in (("outbounds", "target"), ("rules", "outboundTarget"), ("forwards", "targetInbound")):
        for item in editor.get(scope, []):
            if item.get(field):
                yield scope, item, item[field]


def local_references(editor):
    for rule in editor.get("rules", []):
        for tag in rule.get("inboundTags", []):
            yield "路由 " + resource_name(rule), rule["enabled"], "inbounds", tag
        if rule.get("outboundTag"):
            yield "路由 " + resource_name(rule), rule["enabled"], "outbounds", rule["outboundTag"]
    default = editor.get("settings", {}).get("defaultOutbound")
    if default:
        yield "默认出站", True, "outbounds", default


def validate_local(editor):
    by_tag = {scope: {item["tag"]: item for item in editor.get(scope, [])} for scope in ("inbounds", "outbounds")}
    for owner, enabled, scope, tag in local_references(editor):
        target = by_tag[scope].get(tag)
        if target is None:
            raise Conflict(f"{owner} 仍引用 {tag}，请先解除引用，停用规则不等于解除引用")
        if enabled and not resource_enabled(scope, target):
            raise Conflict(f"{owner} 仍在使用 {tag}，请先停用依赖或修改引用")


async def current_drafts(db: AsyncSession):
    client_ids = list(await db.scalars(select(Client.id)))
    return await queries.latest_many(db, XrayVersion, client_ids)


def published_inbound_references(published, cid, removed, disabled):
    for caller, versions in published.items():
        if caller == cid:
            continue
        for version in versions:
            for scope, owner, ref in reference_owners(version.editor):
                if ref.get("clientId") != cid or ref["kind"] != "inbound":
                    continue
                if ref["resourceId"] in removed or (
                    scope == "forwards" and owner.get("enable") and ref["resourceId"] in disabled
                ):
                    yield f"客户端 {caller} 发布的 {resource_name(owner)}（需先解除引用并确认发布）"


async def validate_drafts(db: AsyncSession, replacements, *, previous=None, published=None):
    external = {
        ref["resourceId"] for editor in replacements.values() for ref in references(editor) if ref["kind"] == "external"
    }
    if external and external != set(
        await db.scalars(select(ExternalInbound.id).where(ExternalInbound.id.in_(external)))
    ):
        raise Conflict("引用的外部节点不存在，请先解除引用")
    if previous is None:
        previous = await current_drafts(db)
    editors = {cid: version.editor for cid, version in previous.items()}
    editors.update(replacements)
    if published is None:
        published, _ = await published_versions(db)
    for cid, editor in replacements.items():
        before = previous[cid].editor if cid in previous else {}
        validate_local(editor)
        after_forwards = relays.by_id(editor)
        await relays.protect_removal(
            db,
            cid,
            {
                fid
                for fid, forward in relays.by_id(before).items()
                if relays.target_key(forward) != relays.target_key(after_forwards.get(fid))
            },
            remarks={item["id"]: item.get("remark", "") for item in before.get("forwards", [])},
        )
        # Empty default means the first enabled outbound; never silently switch it on deletion.
        implicit = next((item for item in before.get("outbounds", []) if item["enabled"]), None)
        if (
            implicit
            and not before.get("settings", {}).get("defaultOutbound")
            and not editor["settings"]["defaultOutbound"]
        ):
            if not any(item["id"] == implicit["id"] and item["enabled"] for item in editor["outbounds"]):
                raise Conflict("此出站是当前默认出口，请先明确选择并保存新的默认出站")
        problems = []
        for scope in ("inbounds", "outbounds", "rules"):
            after = {item["id"]: item for item in editor.get(scope, [])}
            removed = {item["id"] for item in before.get(scope, [])} - after.keys()
            if scope == "inbounds" and removed:
                plans = await inbound_plan_usages(db, cid, removed)
                problems.extend(f"套餐 {plan['name']}" for plan in plans)
                users = await db.scalars(
                    select(UserInbound.user_id)
                    .join(InboundIdentity, InboundIdentity.id == UserInbound.inbound_id)
                    .where(InboundIdentity.client_id == cid, InboundIdentity.editor_id.in_(removed))
                    .distinct()
                )
                problems.extend(f"用户 {uid} 的直绑入站" for uid in users)
            if removed and scope in {"inbounds", "outbounds"}:
                removed_tags = {item["tag"] for item in before.get(scope, []) if item["id"] in removed}
                for owner, _, target_scope, tag in local_references(editor):
                    if target_scope == scope and tag in removed_tags:
                        problems.append(f"{owner}：{tag}（不能用同名新资源替换被引用的身份）")
            if scope == "inbounds":
                disabled = {key for key, item in after.items() if not resource_enabled(scope, item)}
                if removed or disabled:
                    problems.extend(published_inbound_references(published, cid, removed, disabled))
        if problems:
            raise Conflict("资源仍被引用，无法删除或停用；" + "；".join(dict.fromkeys(problems)))
    for cid, editor in editors.items():
        for scope, owner, ref in reference_owners(editor):
            target = ref.get("clientId")
            if not target or (cid not in replacements and target not in replacements):
                continue
            if scope == "forwards" and cid == target:
                raise Invalid("端口转发不能指向当前客户端自身")
            target_scope = "inbounds"
            item = next(
                (item for item in editors.get(target, {}).get(target_scope, []) if item["id"] == ref["resourceId"]),
                None,
            )
            if item is None:
                raise Conflict(f"客户端 {cid} 的 {resource_name(owner)} 引用的目标不存在，请先解除引用")
            if resource_enabled(scope, owner) and not resource_enabled(target_scope, item):
                raise Conflict(f"客户端 {cid} 的 {resource_name(owner)} 仍在使用目标，请先停用依赖或解除引用")
    validate_proxy_cycles({cid: [editor] for cid, editor in editors.items()}, replacements)


def validate_proxy_cycles(editors, replacements):
    visiting, visited = set(), set()

    def visit(cid):
        if cid in visiting:
            raise Invalid("客户端资源依赖存在环路")
        if cid in visited:
            return
        visiting.add(cid)
        for editor in editors[cid]:
            for mode, ref in requested(editor):
                target = ref.get("clientId")
                if mode == "proxy" and target in editors:
                    visit(target)
        visiting.remove(cid)
        visited.add(cid)

    for cid in replacements:
        visit(cid)


async def published_versions(db: AsyncSession, *, targets=None, applied=None):
    if applied is None:
        applied = await queries.latest_many(db, XrayPublication, statuses={"applied"})
    pairs = {
        (p.client_id, p.version) for p in await queries.protected_publications(db, targets=targets, applied=applied)
    }
    result = {}
    for row in (await queries.versions_by_pair(db, pairs)).values():
        result.setdefault(row.client_id, []).append(row)
    return result, applied


async def affected_publication_callers(db: AsyncSession, resources, cid, editor):
    """Find callers whose retained published connection parameters would change."""
    client = await db.get(Client, cid)

    source = (client, SimpleNamespace(editor=editor))
    versions, applied = await published_versions(db)
    editors = {caller: [snapshot.editor for snapshot in snapshots] for caller, snapshots in versions.items()}
    editors[cid] = [editor]
    validate_proxy_cycles(editors, [cid])
    previous = applied.get(cid)
    original = await queries.version(db, cid, previous.version) if previous else None
    affected = set()
    for caller, caller_versions in versions.items():
        if caller == cid:
            continue
        for version in caller_versions:
            for mode, ref in requested(version.editor):
                if ref.get("clientId") != cid:
                    continue
                if not previous:
                    affected.add(caller)
                    continue
                try:
                    before = await target(resources, db, caller, ref, mode, source=(client, original))
                    after = await target(resources, db, caller, ref, mode, source=source)
                except (Conflict, Invalid, NotFound):
                    # Removed targets also require reviewing their callers.
                    # Candidate validation still rejects surviving invalid refs.
                    affected.add(caller)
                    continue
                if {k: v for k, v in before.items() if k != "label"} != {
                    k: v for k, v in after.items() if k != "label"
                }:
                    affected.add(caller)
    return affected


async def protect_publications(db, resources, cid, editor):
    """A standalone endpoint change cannot silently invalidate a running caller."""
    if await affected_publication_callers(db, resources, cid, editor):
        raise Conflict("目标仍被其他客户端发布配置引用，请先解除引用并发布相关客户端")


async def protect_client_removal(db: AsyncSession, cid):
    if await db.scalar(
        select(XrayPublication.id)
        .where(XrayPublication.client_id == cid, XrayPublication.status.in_(["pending", "applying", "unknown"]))
        .limit(1)
    ):
        raise Conflict("客户端存在未确认发布，请先核对结果")
    drafts = await current_drafts(db)
    await relays.protect_removal(
        db,
        cid,
        remarks={item["id"]: item.get("remark", "") for item in drafts[cid].editor.get("forwards", [])}
        if cid in drafts
        else None,
    )
    published, _ = await published_versions(db)
    if any(
        scope != "forwards" for version in published.get(cid, []) for scope, _, _ in reference_owners(version.editor)
    ):
        raise Conflict("客户端发布配置仍引用其他资源，请先解除引用并确认发布，再删除客户端")
    for caller in set(drafts) | set(published):
        if caller == cid:
            continue
        versions = [*published.get(caller, []), *([drafts[caller]] if caller in drafts else [])]
        if any(ref.get("clientId") == cid for version in versions for ref in references(version.editor)):
            raise Conflict("客户端仍被其他客户端的草稿或发布配置引用")


async def protect_external_removal(db: AsyncSession, node_ids):
    """外部节点被草稿或发布配置引用时拒绝删除，并返回具体引用方。"""
    targets = set(node_ids)
    names = {c.id: c.name for c in await db.scalars(select(Client))}
    owners = []
    drafts = await current_drafts(db)
    published, _ = await published_versions(db)
    for cid in set(drafts) | set(published):
        versions = [*([drafts[cid]] if cid in drafts else []), *published.get(cid, [])]
        for version in versions:
            for scope, item, ref in reference_owners(version.editor):
                if ref.get("kind") == "external" and ref.get("resourceId") in targets:
                    label = {"outbounds": "出站", "rules": "路由"}[scope]
                    owners.append(f"{names.get(cid, cid)} · {label} {resource_name(item)}")
    if owners:
        unique = list(dict.fromkeys(owners))
        raise Conflict("外部节点仍被引用，请先解除引用：" + "、".join(unique[:10]))


async def resource_usage(db: Database, cid, scope, resource_id):

    async with db.session() as session:
        version = await queries.latest(session, XrayVersion, cid)
        editor = version.editor if version else {}
        item = next((item for item in editor.get(scope, []) if item["id"] == resource_id), None)
        usages = []
        if item:
            for owner, _, target_scope, tag in local_references(editor):
                if target_scope == scope and tag == item.get("tag"):
                    usages.append({"client_id": cid, "name": owner, "stage": "draft"})
            if scope == "outbounds" and not editor.get("settings", {}).get("defaultOutbound"):
                first = next((out for out in editor.get("outbounds", []) if out["enabled"]), None)
                if first and first["id"] == resource_id:
                    usages.append({"client_id": cid, "name": "默认出站（首个启用出站）", "stage": "draft"})
        if scope == "inbounds":
            kind = "inbound"
            drafts = await current_drafts(session)
            published, _ = await published_versions(session)
            for caller in sorted(set(drafts) | set(published)):
                versions = [("draft", drafts[caller])] if caller in drafts else []
                versions.extend(("published", v) for v in published.get(caller, []))
                for stage, version in versions:
                    for _, owner, ref in reference_owners(version.editor):
                        if ref.get("clientId") == cid and ref["kind"] == kind and ref["resourceId"] == resource_id:
                            usage = {"client_id": caller, "name": resource_name(owner), "stage": stage}
                            if usage not in usages:
                                usages.append(usage)
        plans_used = []
        if scope == "inbounds":
            plans_used = await inbound_plan_usages(session, cid, [resource_id])
        return {
            "resources": usages,
            "plans": plans_used,
        }


async def protected_versions(db):
    """Both saved drafts and every publication that can still run/cache/execute."""
    latest = await queries.latest_many(db, XrayVersion)
    versions = {v.id: v for v in latest.values()}
    published, _ = await published_versions(db)
    for snapshots in published.values():
        versions.update({version.id: version for version in snapshots})
    return list(versions.values())


async def protect_certificate_paths(db, removed):
    if not removed:
        return
    for version in await protected_versions(db):
        for item in version.editor.get("inbounds", []):
            if item.get("security") == "tls" and any(
                (version.client_id, item["tls"][key]) in removed for key in ("certFile", "keyFile")
            ):
                raise Conflict(f"客户端 {version.client_id} 的 Xray 入站仍引用证书部署路径，请先解除引用并发布")
