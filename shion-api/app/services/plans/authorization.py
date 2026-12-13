"""编译用户套餐与直绑授权，实现 Xray 的独立授权 Provider。"""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.core.vault import derive_key
from app.models import Client, InboundIdentity, XrayPublication, XrayVersion
from app.models.base import new_id
from app.models.plans import ClientAuthorization, PlanUsage
from app.schemas.authorization import AuthorizationReceipt, LeaseSettings
from app.schemas.plans import IPFilter
from app.services.plans.ledger import ingest, publish_receipt
from app.services.system.settings import read_setting
from app.services.xray.policies import route_credential, server_credential
from app.services.xray.queries import latest_many, protected_publications, versions_by_pair
from app.services.xray.resources import requested

from .access import grants
from .service import PlanResources, get_client
from .usage import PROTOCOLS, new_usage, policy_terms, require

if TYPE_CHECKING:
    from app.services.plans.service import PlanResources


async def get_settings(state: PlanResources):
    return await read_setting(state.db, "xray.lease", LeaseSettings)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


async def authorization(runtime_state: PlanResources, cid, *, revisions=()):
    settings = await get_settings(runtime_state)
    async with runtime_state.db.session(write=True, lock_key=("plans", f"client:{cid}")) as session:
        client = await require(session, Client, cid)
        state = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
        report = state.report if state else {}
        if report.get("recovery_pending"):
            raise Conflict("账本恢复等待确认", code="ledger_recovery_pending")
        if (
            not report.get("generation")
            or report.get("ledger_protocol") != 1
            or report.get("ledger_error")
            or report.get("client_traffic_fault")
            or not report.get("reported_at")
            or (datetime.now(UTC) - datetime.fromisoformat(report["reported_at"])).total_seconds() > 35
        ):
            raise Conflict("等待健康账本回执", code="ledger_baseline_required")
        assert state is not None  # 编译必须基于已持久化的健康回执。
        publication = await session.scalar(
            select(XrayPublication).where(XrayPublication.client_id == cid).order_by(XrayPublication.id.desc()).limit(1)
        )
        # The Agent needs current grants for its target, cache and running snapshot.
        # Rebuild each view from that immutable editor, sharing the same usage ledger.
        publications = {publication.id: publication} if publication else {}
        for row in await session.scalars(
            select(XrayPublication).where(XrayPublication.client_id == cid, XrayPublication.id.in_(revisions))
        ):
            publications[row.id] = row
        if len(publications) > 3 or any(revision not in publications for revision in revisions):
            raise Conflict("授权引用的发布版本不存在", code="authorization_publication_missing")
        versions = {
            row.version: row
            for row in await session.scalars(
                select(XrayVersion).where(
                    XrayVersion.client_id == cid,
                    XrayVersion.version.in_([row.version for row in publications.values()]),
                )
            )
        }
        if any(row.version not in versions for row in publications.values()):
            raise Conflict("授权引用的配置版本不存在", code="authorization_version_missing")
        identities = {
            i.id: i for i in await session.scalars(select(InboundIdentity).where(InboundIdentity.client_id == cid))
        }
        active = await grants(session, inbound_ids=identities) if client.enabled else []
        active = [g for g in active if g.period.enabled and g.user.enabled]
        usages = {
            (u.user_id, u.inbound_id): u
            for u in await session.scalars(
                select(PlanUsage).where(
                    PlanUsage.user_id.in_([g.user.id for g in active]), PlanUsage.inbound_id.in_(identities)
                )
            )
        }
        callers = {
            (row.client_id, row.version)
            for row in await protected_publications(session)
            if row.client_id != cid
            and row.status not in {"failed", "recovery_failed"}
            and not row.report.get("delivery_retired")
        }
        editors = (
            await session.scalars(
                select(XrayVersion.editor)
                .join(Client, Client.id == XrayVersion.client_id)
                .where(Client.enabled.is_(True), tuple_(XrayVersion.client_id, XrayVersion.version).in_(callers))
            )
            if callers
            else []
        )
        route_inbounds = {
            ref["resourceId"]
            for editor in editors
            for mode, ref in requested(editor)
            if mode == "proxy" and ref.get("clientId") == cid
        }
        configurations = {
            publication_id: configuration(
                cid,
                versions[published.version].editor,
                active,
                identities,
                usages,
                route_inbounds if client.enabled else set(),
                runtime_state.credential_key,
                report,
                session,
            )
            for publication_id, published in sorted(publications.items())
        }
        body = {
            "configurations": configurations,
            "offline_tolerance_seconds": max(settings.offline_tolerance_seconds, settings.maintenance_grace_seconds)
            if client.maintenance
            else settings.offline_tolerance_seconds,
            **({"offline_action": settings.offline_action} if settings.offline_action == "keep_running" else {}),
        }
        if report.get("client_traffic_supported"):
            body["client_traffic"] = {
                "limit_bytes": str(client.traffic_limit_bytes or 0),
                # 限额为 0（不限）时不阻断。
                "block_percent": client.traffic_block_percent if client.traffic_limit_bytes else 0,
                "reset_day": client.traffic_reset_day,
            }
            if report.get("client_traffic_source") == "interface":
                body["client_traffic"]["count_mode"] = client.traffic_count_mode
        elif client.traffic_block_percent:
            raise Conflict("当前 Agent 尚未确认支持客户端流量阻断，需升级 Agent", code="agent_upgrade_required")
        body.update(ledger_generation=report["generation"], ledger_recovery_id=report.get("recovery_id", ""))
        encoded = encode(body)
        if len(encode({"revision": "9" * 19, **body}).encode()) > 2 * 1024 * 1024:
            raise Conflict("授权载荷超过限制", code="authorization_payload_limit")
        digest = hashlib.sha256(encoded.encode()).hexdigest()
        if state.digest != digest:
            state.revision = new_id()
            state.digest = digest
            state.payload = body
        await publish_receipt(session, cid, state)
        return {"revision": state.revision, **body}


def configuration(cid, editor, active, identities, usages, routes, credential_key, report, session=None):
    inbounds = {
        item["id"]: item for item in editor.get("inbounds", []) if item["enable"] and item["protocol"] in PROTOCOLS
    }
    entries = {}
    for eid, inbound in inbounds.items():
        entry = {
            "key": f"{cid}:{eid}",
            "tag": inbound["tag"],
            "protocol": inbound["protocol"],
            "clients": [],
            "policies": [],
        }
        ip_filter = IPFilter.model_validate(inbound.get("ipFilter") or inbound.get("ip_filter") or {}).model_dump(
            mode="json"
        )
        if ip_filter["mode"] != "off":
            needs_geoip = any(token.startswith("geoip:") for token in ip_filter["entries"])
            if not report.get("inbound_ip_filter") or (needs_geoip and not report.get("source_geoip")):
                raise Conflict("当前 Agent 尚未支持入站来源 IP 名单，需升级 Agent", code="agent_upgrade_required")
            entry["ip_filter"] = ip_filter
        if eid in routes:
            entry["route_client"] = server_credential(route_credential(derive_key("route-credential"), cid, inbound))
        entries[eid] = entry
    for grant in active:
        user = grant.user
        identity = identities[grant.inbound_id]
        eid = identity.editor_id
        if eid not in entries:
            continue
        inbound, entry = inbounds[eid], entries[eid]
        usage = usages.get((user.id, identity.id))
        terms = policy_terms(grant, usage)
        if not report.get("source_geoip") and any(
            token.startswith("geoip:") for token in terms["ip_filter"]["entries"]
        ):
            continue
        if report.get("ip_policy_version") != 1:
            if terms["ip_limit"] != "0" or terms["ip_filter"]["mode"] != "off":
                continue
            del terms["ip_limit"], terms["ip_filter"]
        credential = get_client(credential_key, grant, identity, inbound)
        entry["clients"].append(server_credential(credential))
        if session is not None and usage is None:
            usage = new_usage(user.id, identity.id)
            session.add(usage)
            usages[(user.id, identity.id)] = usage
        entry["policies"].append(
            {
                "user_id": user.id,
                "user_uuid": user.uuid,
                "inbound_id": identity.id,
                "tag": inbound["tag"],
                "email": credential["email"],
                **terms,
            }
        )
    for entry in entries.values():
        entry["clients"].sort(key=lambda item: item["email"])
        entry["policies"].sort(key=lambda item: (item["user_uuid"], item["inbound_id"]))
    if sum(len(entry["policies"]) for entry in entries.values()) > 1024:
        raise Conflict("当前单客户端最多支持 1024 个用户入站授权", code="authorization_policy_limit")
    return [entries[key] for key in sorted(entries)]


async def check_payloads(session, client_ids=None, *, target=None):
    query = select(InboundIdentity)
    if client_ids is not None:
        query = query.where(InboundIdentity.client_id.in_(client_ids))
    identities = {item.id: item for item in await session.scalars(query)}
    active = {}
    for grant in await grants(session, inbound_ids=identities if client_ids is not None else None):
        if grant.period.enabled and grant.user.enabled:
            assignments = active.setdefault(identities[grant.inbound_id].client_id, [])
            assignments.append(grant)
            if len(assignments) > 1024:
                raise Conflict("单客户端用户入站授权超过 1024 项，请减少关联", code="authorization_policy_limit")
    if target is not None:
        # Route-only listeners can carry inbound filters even without user grants.
        active.setdefault(target.client_id, [])
    if not active:
        return
    protected = await protected_publications(session)
    versions = await versions_by_pair(session, {(row.client_id, row.version) for row in protected})
    drafts = {target.client_id: target} if target else await latest_many(session, XrayVersion, list(active))
    routes = {}
    for version in versions.values():
        for mode, ref in requested(version.editor):
            if mode == "proxy" and ref.get("clientId") in active:
                routes.setdefault(ref["clientId"], set()).add(ref["resourceId"])
    usages = {
        (usage.user_id, usage.inbound_id): usage
        for usage in await session.scalars(
            select(PlanUsage).where(
                PlanUsage.inbound_id.in_({grant.inbound_id for group in active.values() for grant in group}),
                PlanUsage.user_id.in_({grant.user.id for group in active.values() for grant in group}),
            )
        )
    }
    key = derive_key("plan-credentials:")
    for cid, assignments in active.items():
        editors = {
            row.id: versions[cid, row.version].editor
            for row in protected
            if row.client_id == cid and (cid, row.version) in versions
        }
        if cid in drafts and (target or drafts[cid].editor not in editors.values()):
            editors["9" * 19] = drafts[cid].editor
        sizes = []
        for revision, editor in editors.items():
            entries = configuration(
                cid,
                editor,
                assignments,
                identities,
                usages,
                routes.get(cid, set()),
                key,
                {"ip_policy_version": 1, "source_geoip": True, "inbound_ip_filter": True},
            )
            sizes.append(len(encode({revision: entries}).encode()) - 1)
        if sum(sorted(sizes, reverse=True)[:3]) + 512 > 2 * 1024 * 1024:
            raise Conflict("客户端授权载荷超过 2 MiB，请减少授权或 IP 名单", code="authorization_payload_limit")


class PlansAuthorizationProvider:
    """可直接传入 AuthorizationState(db, provider=...)，不注册全局资源。"""

    def __init__(self, state: PlanResources):
        self.state = state

    async def ingest(self, cid: str, data: dict) -> dict | None:
        return await ingest(self.state, cid, data)

    async def compile(self, cid: str, revisions: set[str]) -> dict:
        return await authorization(self.state, cid, revisions=revisions)

    async def receipt(self, session: AsyncSession, cid: str) -> AuthorizationReceipt:
        row = await session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == cid))
        if row is None:
            return AuthorizationReceipt()
        return AuthorizationReceipt(revision=row.revision, digest=row.digest, report=row.report)
