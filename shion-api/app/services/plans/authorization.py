"""编译用户套餐与直绑授权，实现 Xray 的独立授权 Provider。"""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.core.vault import derive_key
from app.models import Client, InboundIdentity, XrayPublication, XrayVersion
from app.models.base import new_id
from app.models.plans import ClientAuthorization, PlanUsage
from app.schemas.authorization import AuthorizationReceipt, LeaseSettings
from app.services.plans.ledger import ingest, publish_receipt
from app.services.system.settings import read_setting
from app.services.xray.policies import route_credential, server_credential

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
            i.editor_id: i
            for i in await session.scalars(select(InboundIdentity).where(InboundIdentity.client_id == cid))
        }
        byid = {i.id: eid for eid, i in identities.items()}
        active = await grants(session, inbound_ids=byid) if client.enabled else []
        active = [g for g in active if g.period.enabled and g.user.enabled]
        usages = {
            (u.user_id, u.inbound_id): u
            for u in await session.scalars(
                select(PlanUsage).where(
                    PlanUsage.user_id.in_([g.user.id for g in active]), PlanUsage.inbound_id.in_(byid)
                )
            )
        }
        configurations = {}
        for publication_id, published in sorted(publications.items()):
            inbounds = {i["id"]: i for i in versions[published.version].editor["inbounds"] if i["enable"]}
            entries = {
                eid: {
                    "key": f"{cid}:{eid}",
                    "tag": i["tag"],
                    "protocol": i["protocol"],
                    "clients": [],
                    "policies": [],
                    **(
                        {"route_client": server_credential(route_credential(derive_key("route-credential"), i))}
                        if client.enabled
                        else {}
                    ),
                }
                for eid, i in inbounds.items()
                if i["protocol"] in PROTOCOLS
            }
            for grant in active:
                user = grant.user
                eid = byid.get(grant.inbound_id)
                if eid is None or eid not in entries:
                    continue
                inbound = inbounds[eid]
                identity = identities[eid]
                entry = entries[eid]
                terms = policy_terms(grant, usages.get((user.id, identity.id)))
                restricted = terms["ip_limit"] != "0" or terms["ip_filter"]["mode"] != "off"
                uses_geoip = any(token.startswith("geoip:") for token in terms["ip_filter"]["entries"])
                if uses_geoip and not report.get("source_geoip"):
                    continue
                if report.get("ip_policy_version") != 1:
                    if restricted:
                        continue
                    del terms["ip_limit"], terms["ip_filter"]
                credential = await get_client(runtime_state, user, identity, inbound, session=session)
                entry["clients"].append(server_credential(credential))
                usage = usages.get((user.id, identity.id))
                if usage is None:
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
            if sum(len(e["policies"]) for e in entries.values()) > 1024:
                raise Conflict("当前单客户端最多支持 1024 个用户入站授权", code="authorization_policy_limit")
            configurations[publication_id] = [entries[key] for key in sorted(entries)]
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
                "block_percent": client.traffic_block_percent,
                "reset_day": client.traffic_reset_day,
            }
        elif client.traffic_block_percent:
            raise Conflict("当前 Agent 尚未确认支持客户端流量阻断，需升级 Agent", code="agent_upgrade_required")
        body.update(ledger_generation=report["generation"], ledger_recovery_id=report.get("recovery_id", ""))
        encoded = encode(body)
        if len(encoded.encode()) > 2 * 1024 * 1024:
            raise Conflict("授权载荷超过限制", code="authorization_payload_limit")
        digest = hashlib.sha256(encoded.encode()).hexdigest()
        if state.digest != digest:
            state.revision = new_id()
            state.digest = digest
            state.payload = body
        await publish_receipt(session, cid, state)
        return {"revision": state.revision, **body}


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
