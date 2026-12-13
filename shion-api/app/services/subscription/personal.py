"""Personal delivery: account-scoped queries and revocable encrypted URL credentials."""

from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime, timedelta

import yaml
from loguru import logger
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.fleet.clients as _clients_service
import app.services.plans.service as _plans_service
import app.services.subscription.settings as _subscription_settings
from app.common.errors import Conflict, Forbidden, Invalid, NotFound, TooLarge, Unavailable
from app.core.database import Database
from app.models import (
    Client,
    InboundIdentity,
    User,
    XrayPublication,
    XrayVersion,
)
from app.models.base import utc_now
from app.models.plans import ClientAuthorization, Plan, PlanUsage, UserPlan
from app.models.storage_types import utc_timestamp
from app.parsers.links import parse_node_link
from app.parsers.util import UnsupportedTransport
from app.services.clash.publishing import response_headers
from app.services.fleet.clients import ClientState
from app.services.plans.access import grants as access_grants
from app.services.plans.access import has_access
from app.services.plans.service import ASSIGN_FIELDS, PlanResources, fields
from app.services.subscription import delivery, short_links
from app.services.subscription.delivery import generate as generate_subscription
from app.services.subscription.names import compact
from app.services.subscription.settings import BUILTIN_TEMPLATES, apply_clash_template, apply_singbox_template


def fresh(value):
    if not value:
        return False
    try:
        age = (datetime.now(UTC) - datetime.fromisoformat(value)).total_seconds()
        return 0 <= age <= 30
    except (ValueError, TypeError):
        return False


def credential(row):
    return {"token": row.token_secret, "expires_at": row.expires_at} if row else None


async def link_row(session, uid):
    return await short_links.get(session, "personal", uid)


class SubscriptionResources:
    def __init__(self, db: Database, plans: PlanResources, clients: ClientState):
        self.db = db
        self.plans = plans
        self.clients = clients

    async def list_inbounds(self, user_id: str):
        return await editor_inbounds(self, user_id)

    async def export_inbounds(self, user_id: str, keys: list[str]):
        return await export_editor_inbounds(self, user_id, keys)


async def account(session: AsyncSession, uid, assignment_id=None):
    user = await session.get(User, uid)
    if not user or not user.enabled:
        raise Forbidden("账号不可用")
    assignment = await session.scalar(
        select(UserPlan).join(Plan, Plan.id == UserPlan.plan_id).where(UserPlan.user_id == uid)
    )
    if assignment_id is not None and (not assignment or assignment.id != assignment_id):
        raise Conflict("用户套餐已变化，请刷新后重新获取订阅")
    return user, assignment


def _link_expiry(minutes: int) -> str | None:
    return utc_timestamp(datetime.now(UTC) + timedelta(minutes=minutes)) if minutes > 0 else None


async def ensure_link(runtime_state: SubscriptionResources, uid, rotate=False, *, assignment_id=None):
    config = await _subscription_settings.get(runtime_state.db)
    async with runtime_state.db.session(write=True, lock_key=("plans", f"user:{uid}")) as session:
        await account(session, uid, assignment_id)
        row = await link_row(session, uid)
        if row and not rotate:
            return
        if not await has_access(session, uid):
            if rotate:
                raise Conflict("尚未关联入站，无法刷新订阅地址")
            return
        expires = _link_expiry(config["link_minutes"])
        if row is None:
            await short_links.issue(session, "personal", uid, expires)
        else:
            short_links.rotate(row, expires)


async def renew_link(runtime_state: SubscriptionResources, uid, *, assignment_id=None):
    config = await _subscription_settings.get(runtime_state.db)
    async with runtime_state.db.session(write=True, lock_key=("plans", f"user:{uid}")) as session:
        await account(session, uid, assignment_id)
        if not await has_access(session, uid):
            raise Conflict("尚未关联入站，无法重新启用订阅地址")
        row = await link_row(session, uid)
        if row is None:
            raise Conflict("订阅地址不存在，请刷新外链")
        short_links.renew(row, _link_expiry(config["link_minutes"]))


async def resolve(runtime_state: SubscriptionResources, token):
    async with runtime_state.db.session() as session:
        link = await short_links.resolve(session, token)
        if link is None or link["kind"] != "personal":
            raise NotFound("订阅地址无效或已过期")
        user = await session.get(User, link["target_id"])
        if not user or not user.enabled or not await has_access(session, user.id):
            raise NotFound("订阅地址无效或已过期")
        return user.id


async def snapshot(runtime_state: SubscriptionResources, uid):
    """Scope reads to this account; never compile grants or publish from a subscription request."""
    async with runtime_state.db.session() as session:
        user, assignment = await account(session, uid)
        plan = await session.get(Plan, assignment.plan_id) if assignment else None
        result = {"plan": None, "assignment": None, "nodes": [], "warnings": []}
        access = await access_grants(session, uid)
        if not access:
            return result, None
        identity_rows = {
            i.id: i
            for i in await session.scalars(
                select(InboundIdentity).where(InboundIdentity.id.in_([g.inbound_id for g in access]))
            )
        }
        pairs = [(g, identity_rows[g.inbound_id]) for g in access if g.inbound_id in identity_rows]
        identities = {identity.id: identity for _, identity in pairs}
        cids = {identity.client_id for identity in identities.values()}
        clients = {c.id: c for c in await session.scalars(select(Client).where(Client.id.in_(cids)))}
        # Reports qualify the usage display only. Delivery does not require a
        # healthy ledger or an applied quota/reset revision on the Agent.
        auths = {
            a.client_id: a
            for a in await session.scalars(select(ClientAuthorization).where(ClientAuthorization.client_id.in_(cids)))
        }
        latest = (
            select(func.max(XrayPublication.id))
            .where(XrayPublication.client_id.in_(cids))
            .group_by(XrayPublication.client_id)
        )
        publications = {
            p.client_id: p for p in await session.scalars(select(XrayPublication).where(XrayPublication.id.in_(latest)))
        }
        versions = {
            v.client_id: v
            for v in await session.scalars(
                select(XrayVersion)
                .join(
                    XrayPublication,
                    (XrayVersion.client_id == XrayPublication.client_id)
                    & (XrayVersion.version == XrayPublication.version),
                )
                .where(XrayPublication.id.in_([p.id for p in publications.values()]))
            )
        }
        usages = {
            u.inbound_id: u
            for u in await session.scalars(
                select(PlanUsage).where(PlanUsage.user_id == uid, PlanUsage.inbound_id.in_(identities))
            )
        }
        if plan:
            result["plan"] = await _plans_service.serialize_plan(session, plan, identities)
        result["direct_bindings"] = []
        usage_data, override_data = {}, {}
        grants = {}
        for cid, auth in auths.items():
            report = auth.report or {}
            pub = publications.get(cid)
            if (
                not pub
                or pub.status != "applied"
                or report.get("applied_revision") != auth.revision
                or not fresh(report.get("reported_at"))
                or report.get("error")
                or report.get("recovery_pending")
            ):
                continue
            grant = _plans_service.open_grant(runtime_state.plans, auth)
            grants[cid] = {
                e["key"]: e
                for e in grant.get("configurations", {}).get(pub.id, [])
                if e["key"] in report.get("keys", [])
            }
        for access_grant, identity in pairs:
            cid = identity.client_id
            key = f"{cid}:{identity.editor_id}"
            client, version, usage = (
                clients.get(cid),
                versions.get(cid),
                usages.get(identity.id),
            )
            inbound = (
                next((i for i in version.editor["inbounds"] if i["id"] == identity.editor_id), None)
                if version
                else None
            )
            name = f"{compact(client.name) if client else '已移除客户端'}[{compact(inbound['tag']) if inbound else '未发布入站'}]"
            connected = bool(client and _clients_service.is_online(runtime_state.clients, client))
            enabled = bool(client and client.enabled and inbound and inbound.get("enable"))
            result["nodes"].append(
                {
                    "key": key,
                    "name": name,
                    "protocol": inbound["protocol"] if inbound else "",
                    "region": " · ".join(filter(None, (client.runtime.country, client.runtime.city))) if client else "",
                    "enabled": enabled,
                    "connected": connected,
                }
            )
            entry = grants.get(cid, {}).get(key)
            policy = (
                next(
                    (p for p in entry["policies"] if p["user_uuid"] == user.uuid and p["inbound_id"] == identity.id),
                    None,
                )
                if entry
                else None
            )
            expected = _plans_service.policy_terms(access_grant, usage)
            confirmed = bool(policy and all(policy.get(k) == v for k, v in expected.items()))
            if usage:
                usage_data[key] = _plans_service.usage_fields(usage)
                if not confirmed or not connected:
                    usage_data[key]["reported_at"] = None
            if access_grant.direct:
                result["direct_bindings"].append(
                    {
                        **fields(
                            access_grant.period,
                            ("id", "enabled", "updated_at", *ASSIGN_FIELDS, *_plans_service.RULE_FIELDS),
                        ),
                        "key": key,
                        "usage": usage_data.get(key),
                    }
                )
            if access_grant.override:
                override_data[key] = fields(
                    access_grant.override,
                    ("traffic_limit_gb", "speed_limit_mbps", "connection_limit", "ip_limit", "ip_filter"),
                )
            if not client or not inbound:
                result["warnings"].append(f"{name}：缺少已发布的节点配置，无法导出。")
        if assignment:
            result["assignment"] = {
                **fields(assignment, ("id", "user_id", "plan_id", "enabled", "updated_at", *ASSIGN_FIELDS)),
                "usage": usage_data,
                "limit_overrides": override_data,
            }
        return result, credential(await link_row(session, uid))


def link_fields(value, origin):
    return {
        "formats": short_links.build_subscription_formats(value["token"], origin, kind="personal") if value else [],
        "links_expires_at": value["expires_at"] if value else None,
        "public_url_configured": bool(origin),
    }


async def links(runtime_state: SubscriptionResources, uid, *, assignment_id=None):
    """Read the user's shared expiring links without extending an existing lifetime."""
    origin = await short_links.public_origin(runtime_state.db)
    await ensure_link(runtime_state, uid, assignment_id=assignment_id)
    async with runtime_state.db.session() as session:
        user, _ = await account(session, uid, assignment_id)
        value = credential(await link_row(session, uid))
        return link_fields(value, origin)


async def overview(runtime_state: SubscriptionResources, uid):
    await ensure_link(runtime_state, uid)
    result, value = await snapshot(runtime_state, uid)
    result.update(link_fields(value, await short_links.public_origin(runtime_state.db)))
    if not value and (result["assignment"] or result.get("direct_bindings")):
        result["warnings"].append("订阅地址尚不可用，请手动刷新外链。")
    return result


async def export(runtime_state: SubscriptionResources, uid):
    async with runtime_state.db.session() as session:
        expected = await delivery.fingerprint_in(session, uid)
        user, assignment = await account(session, uid)
        result = await generate_subscription(
            runtime_state.plans, runtime_state.clients, session, user, assignment, require_available=False
        )
    await delivery.verify(runtime_state.db, uid, expected)
    return {"nodes": result["nodes"], "warnings": result["warnings"]}


async def _editor_entries(runtime_state: SubscriptionResources, uid):
    async with runtime_state.db.session() as session:
        user, assignment = await account(session, uid)
        return await generate_subscription(
            runtime_state.plans, runtime_state.clients, session, user, assignment, for_editor=True
        )


async def editor_inbounds(runtime_state: SubscriptionResources, uid):
    result = await _editor_entries(runtime_state, uid)
    return {
        "items": [
            {
                "key": entry["key"],
                "name": entry["name"],
                "host": entry["host"],
                "protocols": [link["label"] for link in entry["links"]],
            }
            for entry in result["entries"]
        ],
        "warnings": result["warnings"],
    }


async def export_editor_inbounds(runtime_state: SubscriptionResources, uid, keys: list[str]):
    expected = await delivery.fingerprint(runtime_state.db, uid)
    result = await _editor_entries(runtime_state, uid)
    entries = {entry["key"]: entry for entry in result["entries"]}
    if any(key not in entries for key in keys):
        raise Conflict("所选入站的授权或可用状态已变化，请刷新列表后重新选择")
    sources = []
    for key in dict.fromkeys(keys):
        entry = entries[key]
        proxies = generate_proxies({"nodes": entry["links"]})
        sources.append(
            {"key": key, "content": yaml.safe_dump({"proxies": proxies}, allow_unicode=True, sort_keys=False)}
        )
    await delivery.verify(runtime_state.db, uid, expected)
    return sources


async def download_by_user(
    runtime_state: SubscriptionResources,
    uid,
    target,
    *,
    head=False,
    attachment=False,
):
    async with runtime_state.db.session() as session:
        user = await session.get(User, uid)
        if not user or not user.enabled or not await has_access(session, uid):
            raise NotFound("订阅地址无效或已过期")
        expected = await delivery.fingerprint_in(session, uid)
        user, assignment = await account(session, uid)
        result = await generate_subscription(
            runtime_state.plans, runtime_state.clients, session, user, assignment, require_available=False
        )
        template = (await _subscription_settings.read_in(session)).template
        info = await download_info(session, uid, assignment)
    if result["warnings"]:
        raise Unavailable("部分授权入站无法生成订阅，请核对入口配置：" + "；".join(result["warnings"][:5]))
    if not result["nodes"]:
        raise Unavailable("当前没有可导出的授权节点，请稍后更新或联系管理员")
    raw = "\n".join(n["link"] for n in result["nodes"]).encode()
    if len(raw) > 4 * 1024 * 1024:
        raise TooLarge("订阅节点载荷超过限制")
    extension = ".yaml"
    if target == "base64":
        content, ctype, extension = base64.b64encode(raw), "text/plain", ".txt"
    elif target == "clash":
        proxies = await asyncio.to_thread(generate_proxies, result)
        if template not in BUILTIN_TEMPLATES:
            raise Conflict("个人订阅模板设置无效")
        try:
            content = await asyncio.to_thread(apply_clash_template, proxies, template)
        except (ValueError, RuntimeError) as exc:
            logger.warning("个人订阅 Clash 模板生成失败：异常={}", type(exc).__name__)
            raise Invalid(
                "无法生成 Clash 配置，请使用通用 Base64 格式或联系管理员",
                code="clash_template_failed",
            ) from None
        ctype = "application/yaml"
    elif target == "singbox":
        proxies = await asyncio.to_thread(generate_proxies, result)
        if template not in BUILTIN_TEMPLATES:
            raise Conflict("个人订阅模板设置无效")
        try:
            content, skipped = await asyncio.to_thread(apply_singbox_template, proxies, template)
        except (ValueError, RuntimeError) as exc:
            logger.warning("个人订阅 sing-box 配置生成失败：异常={}", type(exc).__name__)
            raise Invalid(
                "当前节点无法转换为 sing-box 配置（不支持 xhttp、mKCP 等传输），请使用其他格式或联系管理员",
                code="singbox_template_failed",
            ) from None
        if skipped:
            logger.info("个人订阅 sing-box 配置跳过 {} 项：{}", len(skipped), "；".join(skipped[:5]))
        ctype, extension = "application/json", ".json"
    else:
        raise Invalid("不支持的订阅格式", code="subscription_format_unsupported")
    await delivery.verify(runtime_state.db, uid, expected)
    headers = response_headers("Shion", info, None, attachment=attachment, extension=extension)
    if attachment and target == "base64":
        headers["content-disposition"] = 'attachment; filename="shion-base64.txt"'
    headers["content-length"] = str(len(content))
    return b"" if head else content, ctype, headers


async def download_info(session, uid, assignment):
    info = {}
    if assignment and assignment.enabled and assignment.starts_at <= utc_now() < assignment.expires_at:
        grants = [g for g in await access_grants(session, uid) if not g.direct]
        limits = [
            g.override.traffic_limit_bytes
            if g.override and g.override.traffic_limit_bytes is not None
            else g.limits.traffic_limit_bytes
            for g in grants
        ]
        used = await session.scalar(
            select(func.sum(PlanUsage.billed_bytes)).where(
                PlanUsage.user_id == uid, PlanUsage.inbound_id.in_([g.inbound_id for g in grants])
            )
        )
        info = {
            "upload": 0,
            "download": int(used or 0),
            "total": sum(limits) if all(limits) else 0,
            "expire": int(datetime.fromisoformat(assignment.expires_at).timestamp()),
        }
    return info


def generate_proxies(result):
    try:
        proxies = []
        # Mihomo uses Vision for the UDP/443-capable mode; retain the suffix in raw URI/Base64 exports.
        for node in result["nodes"]:
            try:
                proxy = parse_node_link(node["link"])
            except UnsupportedTransport:
                continue
            if proxy is None:
                raise ValueError("Unsupported link")
            if proxy["type"] == "vless" and proxy.get("flow") == "xtls-rprx-vision-udp443":
                proxy["flow"] = "xtls-rprx-vision"
            proxies.append(proxy)
        return proxies
    except (ValueError, TypeError, KeyError) as exc:
        logger.warning("个人订阅节点解析失败：异常={}", type(exc).__name__)
        raise Invalid(
            "部分节点无法转换，请使用通用 Base64 格式或联系管理员",
            code="subscription_node_parse_failed",
        ) from None
