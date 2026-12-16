"""编译用户套餐授权，实现 Xray 的独立授权 Provider。"""

from __future__ import annotations

import hashlib
import json

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.common.errors import Conflict
from app.core.vault import derive_key
from app.models import Client, InboundIdentity, XrayPublication, XrayVersion
from app.models.base import new_id
from app.models.plans import ClientAuthorization, PlanUsage
from app.schemas.authorization import AuthorizationReceipt, LeaseSettings
from app.schemas.plans import IPFilter
from app.services.plans.ledger import ingest, merge_days, new_authorization
from app.services.system.settings import read_in_session
from app.services.xray.policies import read_report, route_credential, server_credential
from app.services.xray.queries import latest, latest_many, protected_publications
from app.services.xray.resources import requested

from .access import grants
from .service import PlanResources, get_client
from .usage import PROTOCOLS, new_usage, policy_terms, require, usage_baseline

MAX_COMPILED_CLIENTS = 128
# Worst-case JSON sizes for the revision and 31 directional days, and for one policy's
# three int64 counters and two millisecond timestamps.
TRAFFIC_BASELINE_BYTES = 3072
POLICY_BASELINE_BYTES = 256


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


async def authorization(runtime_state: PlanResources, cid):
    result = await _compile(runtime_state, cid, write=False)
    if result is None:
        # Re-read all inputs under the writer lock. Cache only after commit.
        result = await _compile(runtime_state, cid, write=True)
        assert result is not None
        entry = result[0]
        cache = runtime_state.compiled_auth
        if cid not in cache and len(cache) >= MAX_COMPILED_CLIENTS:
            cache.pop(next(iter(cache)))
        cache[cid] = entry
    # Counters travel with full grants but never change the policy revision or restart Xray.
    entry, usages, days = result
    body = entry["body"]
    entries = []
    for inbound in body["entries"]:
        policies = [
            {**policy, **usage_baseline(usages.get((policy["user_id"], policy["inbound_id"])))}
            for policy in inbound["policies"]
        ]
        entries.append({**inbound, "policies": policies})
    return {
        **body,
        "revision": entry["revision"],
        "entries": entries,
        "client_traffic": {**body["client_traffic"], "baseline_days": days},
    }


async def _compile(runtime_state: PlanResources, cid, *, write: bool):
    db = runtime_state.db
    generation = runtime_state.route_generation
    transaction = db.session(write=True, lock_key=("plans", f"client:{cid}")) if write else db.session()
    async with transaction as session:
        settings = await read_in_session(session, "xray.lease", LeaseSettings)
        client = await require(session, Client, cid)
        state = await session.scalar(
            select(ClientAuthorization)
            .options(defer(ClientAuthorization.payload))
            .where(ClientAuthorization.client_id == cid)
        )
        if state is None:
            if not write:
                return None
            state = new_authorization(cid)
            session.add(state)
        report = state.report
        days = merge_days(report.get("client_traffic_days", {}), {})
        publication = await latest(session, XrayPublication, cid)
        # Only read the local immutable version stamp on a warm heartbeat.
        version = None
        if publication:
            version = (
                await session.execute(
                    select(XrayVersion.id, XrayVersion.updated_at, XrayVersion.digest).where(
                        XrayVersion.client_id == cid, XrayVersion.version == publication.version
                    )
                )
            ).one_or_none()
            if version is None:
                raise Conflict("授权引用的配置版本不存在", code="authorization_version_missing")
        identities = {
            i.id: i for i in await session.scalars(select(InboundIdentity).where(InboundIdentity.client_id == cid))
        }
        active = await grants(session, inbound_ids=identities) if client.enabled else []
        active = [g for g in active if g.period.enabled and g.user.enabled]
        usages = {
            (u.user_id, u.inbound_id): u
            for u in await session.execute(
                select(
                    PlanUsage.user_id,
                    PlanUsage.inbound_id,
                    PlanUsage.reset_sequence,
                    PlanUsage.uplink,
                    PlanUsage.downlink,
                    PlanUsage.billed_bytes,
                    PlanUsage.period_start,
                    PlanUsage.next_reset,
                ).where(PlanUsage.user_id.in_([g.user.id for g in active]), PlanUsage.inbound_id.in_(identities))
            )
        }
        missing = {(g.user.id, g.inbound_id) for g in active if (g.user.id, g.inbound_id) not in usages}
        routes = await cached_routes(runtime_state, session, generation) if client.enabled and publication else {}
        route_inbounds = routes.get(cid, set())
        # Compare values, including in-place edits that leave IDs and timestamps
        # intact. Heartbeats and counters do not change the grant.
        fingerprint = (
            runtime_state.credential_key,
            client.enabled,
            client.maintenance,
            client.traffic_limit_bytes,
            client.traffic_block_percent,
            client.traffic_reset_day,
            client.traffic_count_mode,
            settings,
            version,
            generation,
            {iid: identity.editor_id for iid, identity in identities.items()},
            route_inbounds,
            {
                (g.user.id, g.user.uuid, g.inbound_id): policy_terms(
                    g, usages.get((g.user.id, g.inbound_id)), include_baseline=False
                )
                for g in active
            },
        )
        if not write:
            cached = runtime_state.compiled_auth.get(cid)
            if (
                cached is not None
                and cached["revision"] == state.revision
                and cached["digest"] == state.digest
                and cached["input_fingerprint"] == fingerprint
                and not missing
            ):
                return cached, usages, days
            return None

        for uid, iid in missing:
            session.add(new_usage(uid, iid))
        editor = await session.scalar(select(XrayVersion.editor).where(XrayVersion.id == version.id)) if version else {}
        if editor is None:
            raise Conflict("授权引用的配置版本不存在", code="authorization_version_missing")
        entries = configuration(
            cid,
            editor,
            active,
            identities,
            usages,
            route_inbounds,
            runtime_state.credential_key,
            include_baseline=False,
        )
        body = {
            "entries": entries,
            "offline_tolerance_seconds": max(settings.offline_tolerance_seconds, settings.maintenance_grace_seconds)
            if client.maintenance
            else settings.offline_tolerance_seconds,
            "offline_action": settings.offline_action,
            "client_traffic": {
                "limit_bytes": str(client.traffic_limit_bytes or 0),
                "block_percent": client.traffic_block_percent if client.traffic_limit_bytes else 0,
                "reset_day": client.traffic_reset_day,
                "count_mode": client.traffic_count_mode,
            },
        }
        encoded = encode(body).encode()
        check_size(len(encoded), entries)
        digest = hashlib.sha256(encoded).hexdigest()
        if state.digest != digest:
            state.revision = new_id()
            state.digest = digest
            state.payload = body
        return (
            {"revision": state.revision, "digest": digest, "input_fingerprint": fingerprint, "body": body},
            usages,
            days,
        )


def check_size(size, entries):
    baseline = TRAFFIC_BASELINE_BYTES + POLICY_BASELINE_BYTES * sum(len(entry["policies"]) for entry in entries)
    if size + baseline > 2 * 1024 * 1024:
        raise Conflict("客户端授权载荷超过 2 MiB，请减少授权或 IP 名单", code="authorization_payload_limit")


async def cached_routes(state: PlanResources, session, generation):
    async with state.route_lock:
        if state.routes is not None and generation == state.route_generation:
            return state.routes
        routes = await route_targets(session, None)
        # A concurrent commit invalidates this transaction's snapshot.
        if generation == state.route_generation:
            state.routes = routes
        return routes


async def route_targets(session, client_ids):
    # A relay must keep serving callers still using their previous publication.
    callers = {
        (row.client_id, row.version)
        for row in await protected_publications(session)
        if (client_ids is None or len(client_ids) > 1 or row.client_id not in client_ids)
        and row.status not in {"failed", "recovery_failed"}
        and not row.report.get("delivery_retired")
    }
    if not callers:
        return {}
    routes = {}
    for caller, editor in await session.execute(
        select(XrayVersion.client_id, XrayVersion.editor)
        .join(Client, Client.id == XrayVersion.client_id)
        .where(Client.enabled.is_(True), tuple_(XrayVersion.client_id, XrayVersion.version).in_(callers))
    ):
        for mode, ref in requested(editor):
            target = ref.get("clientId")
            if mode == "proxy" and (client_ids is None or target in client_ids) and target != caller:
                routes.setdefault(target, set()).add(ref["resourceId"])
    return routes


def configuration(cid, editor, active, identities, usages, routes, credential_key, *, include_baseline=True):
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
            entry["ip_filter"] = ip_filter
        if eid in routes:
            entry["route_client"] = server_credential(route_credential(derive_key("route-credential"), cid, inbound))
        entries[eid] = entry
    for grant in active:
        user = grant.user
        identity = identities[grant.inbound_id]
        eid = identity.editor_id
        if eid not in entries or inbounds[eid].get("forbidDirectUse"):
            continue
        inbound, entry = inbounds[eid], entries[eid]
        usage = usages.get((user.id, identity.id))
        terms = policy_terms(grant, usage, include_baseline=include_baseline)
        credential = get_client(credential_key, grant, identity, inbound)
        entry["clients"].append(server_credential(credential))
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
            active.setdefault(identities[grant.inbound_id].client_id, []).append(grant)
    if target is not None:
        # Route-only listeners can carry inbound filters even without user grants.
        active.setdefault(target.client_id, [])
    if not active:
        return
    drafts = {target.client_id: target} if target else await latest_many(session, XrayVersion, list(active))
    routes = await route_targets(session, set(active))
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
    for cid, draft in drafts.items():
        entries = configuration(
            cid, draft.editor, active[cid], identities, usages, routes.get(cid, set()), key, include_baseline=False
        )
        # Reserve space for the lease, revision and traffic settings around the list.
        check_size(len(encode(entries).encode()) + 512, entries)


class PlansAuthorizationProvider:
    """可直接传入 AuthorizationState(db, provider=...)，不注册全局资源。"""

    def __init__(self, state: PlanResources):
        self.state = state

    async def ingest(self, cid: str, data: dict) -> None:
        await ingest(self.state, cid, data)

    async def compile(self, cid: str) -> dict:
        return await authorization(self.state, cid)

    async def receipt(self, session: AsyncSession, cid: str) -> AuthorizationReceipt:
        return await read_report(session, cid)
