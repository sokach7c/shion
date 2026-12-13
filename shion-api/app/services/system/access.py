"""Persisted access intent, verified listener changes and certificate renewal."""

from __future__ import annotations

import asyncio
from ipaddress import ip_address
from urllib.parse import urlsplit

from cryptography import x509
from loguru import logger

from app.common.errors import Conflict
from app.core.database import Database
from app.models import Log
from app.models.base import new_id
from app.schemas.persistent_settings import AccessSetting
from app.services.certificates.issuer import matches_hostname, material
from app.services.identity import audit as _audit_log
from app.services.system import settings

KEY = "system.access"
FIELDS = (
    "public_url",
    "https_enabled",
    "certificate_id",
    "version_id",
    "subscription_enabled",
    "subscription_url",
    "subscription_certificate_id",
    "subscription_version_id",
)


def normalized_host(url: str) -> str:
    host = urlsplit(url).hostname
    return host.encode("idna").decode().lower() if host else ""


def _effective_sub_url(value) -> str:
    return value["subscription_url"] if value.get("subscription_enabled") else ""


# 常见的二级公共后缀（如 com.cn、co.uk），仅用于「同主域」提示的近似判断。
_SECOND_LEVEL_SUFFIXES = frozenset({"com", "net", "org", "gov", "edu", "co", "ac", "or", "ne", "go", "mil"})
CERTIFICATE_OVERLAP = (
    "独立订阅域名与主控共用证书，或其中一张证书同时覆盖了另一个域名（含通配符）："
    "任何拿到订阅链接的人都能从证书中读出主控域名。请为两个域名分别签发只包含自身域名的证书。"
)


def _site(host: str) -> str:
    """近似的可注册主域（eTLD+1）；IP 原样返回。"""
    try:
        ip_address(host)
        return host
    except ValueError:
        pass
    labels = host.split(".")
    keep = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in _SECOND_LEVEL_SUFFIXES else 2
    return ".".join(labels[-keep:])


def _covers(tls, host: str) -> bool:
    return matches_hostname(x509.load_pem_x509_certificate(tls.fullchain.encode()), host)


def certificate_overlap(tls_map, public_url: str, subscription_url: str) -> bool:
    """订阅域名证书覆盖主控域名（或反之）时，握手证书会把两个域名关联起来。"""
    master, sub = normalized_host(public_url), normalized_host(subscription_url)
    if not master or not sub or master == sub:
        return False
    master_tls, sub_tls = tls_map.get(master), tls_map.get(sub)
    return bool((sub_tls and _covers(sub_tls, master)) or (master_tls and _covers(master_tls, sub)))


def isolation_warnings(value, tls_map) -> list[str]:
    """独立订阅域名仍可能与主控关联或明文传输的风险提示（基于已生效配置与当前证书）。"""
    sub_url = _effective_sub_url(value)
    public = value.get("public_url", "")
    master, sub = normalized_host(public), normalized_host(sub_url)
    if not master or not sub:
        return []
    warnings = []
    if certificate_overlap(tls_map, public, sub_url):
        warnings.append(CERTIFICATE_OVERLAP)
    if _site(master) == _site(sub):
        warnings.append(
            f"订阅域名与主控域名同属 {_site(master)}：按主域检索证书透明日志即可同时查到两者。建议订阅域名使用不同的主域。"
        )
    if urlsplit(sub_url).scheme != "https":
        warnings.append(
            "独立订阅域名未启用 HTTPS：订阅链接与订阅内容（含节点凭据）会以明文传输。若已由前置代理或 CDN 提供 HTTPS 可忽略。"
        )
    return warnings


async def stored(db):
    return (await settings.read_setting(db, KEY, AccessSetting)).model_dump()


async def get_state(db, server, tls_map=None):
    value = await stored(db)
    return {
        "public_url": value.get("public_url", ""),
        "subscription_enabled": bool(value.get("subscription_enabled", False)),
        "subscription_url": value["subscription_url"],
        "subscription_certificate_id": value["subscription_certificate_id"],
        "https_enabled": bool(value.get("https_enabled", False)),
        "certificate_id": value.get("certificate_id"),
        "revision": value.get("revision", ""),
        "status": value.get("status", "applied"),
        "operation_id": value.get("operation_id"),
        "error": value.get("error", ""),
        "target_url": (value.get("desired") or {}).get("public_url", value.get("public_url", "")),
        "port": server.port,
        "route_prefix": server.route_prefix,
        "warnings": isolation_warnings(value, tls_map or {}),
    }


async def public_url(db):
    return (await stored(db)).get("public_url", "")


async def subscription_origin(db) -> str:
    value = await stored(db)
    return _effective_sub_url(value) or value["public_url"]


async def persist(db: Database, value, audit_status=None):
    async with db.session(write=True) as session:
        await settings.write_in_session(session, KEY, AccessSetting.model_validate(value))
        if audit_status and value.get("audit_id"):
            audit = await session.get(Log, value["audit_id"])
            if audit:
                audit.status = audit_status


class AccessState:
    def __init__(self, db, listener, certificates=None):
        self.db, self.listener, self.certificates = db, listener, certificates


async def materials(certificates, value, *, restoring=False, renewing=None):
    result = {}
    if value["https_enabled"]:
        for prefix in ("", "subscription_"):
            url = _effective_sub_url(value) if prefix else value["public_url"]
            if prefix and not url:
                continue
            cid = value[prefix + "certificate_id"]
            if renewing is not None and cid != renewing:
                continue
            key = prefix + "version_id"
            try:
                vid, tls = await material(
                    certificates,
                    cid,
                    url,
                    value.get(key) if restoring else None,
                    allow_expired=restoring and not prefix,
                )
            except Exception as error:
                if not restoring or not prefix:
                    raise
                logger.warning("独立订阅证书不可用，已停用该 SNI 路由：证书={}，异常={}", cid, type(error).__name__)
                continue
            value[key] = vid
            result[tls.hostname] = tls
    return result


async def restore(state: AccessState):
    value = await stored(state.db)
    state.listener.public_url = value.get("public_url", "")
    state.listener.subscription_url = _effective_sub_url(value)
    state.listener.tls_map = await materials(state.certificates, value, restoring=True)
    if state.listener.config.server.route_prefix and value.get("public_url") and not value.get("https_enabled"):
        logger.warning(
            "已启用主控路由后缀但未开启 HTTPS：后缀会以明文出现在请求路径中；若已由前置代理或 CDN 提供 HTTPS 可忽略"
        )
    for warning in isolation_warnings(value, state.listener.tls_map):
        logger.warning("独立订阅域名隔离风险：{}", warning)
    if value.get("status") == "pending":
        value = {**value, "status": "unknown", "error": "上次切换中断，已恢复最后确认配置，请主动核对"}
        await persist(state.db, value, "unknown")


def validate_addresses(data):
    scheme = "https" if data.https_enabled else "http"
    if data.public_url and urlsplit(data.public_url).scheme != scheme:
        raise Conflict("公共地址协议必须与 HTTPS 开关一致")
    if data.https_enabled and not data.public_url:
        raise Conflict("开启 HTTPS 前请填写公共地址")
    if data.subscription_enabled:
        if not data.subscription_url:
            raise Conflict("开启独立订阅域名请填写订阅地址")
        if urlsplit(data.subscription_url).scheme != scheme:
            raise Conflict("订阅地址协议必须与 HTTPS 开关一致")
        if data.public_url and normalized_host(data.subscription_url) == normalized_host(data.public_url):
            raise Conflict("独立订阅地址不能与主控公共地址使用相同域名")


async def prepare(state: AccessState, data, audit_id):
    listener = state.listener
    async with listener.lock:
        if listener.closing or listener.switching or len(listener.active) != listener.expected_count:
            raise Conflict("监听正在切换或关闭，请稍后核对状态")
        previous = await stored(state.db)
        if previous.get("revision", "") != data.revision:
            raise Conflict("访问设置已变化，请刷新后重试")
        validate_addresses(data)
        desired = data.model_dump(exclude={"revision"})
        desired["version_id"] = None
        desired["subscription_version_id"] = None
        tls = await materials(state.certificates, desired)
        if certificate_overlap(tls, desired["public_url"], _effective_sub_url(desired)):
            raise Conflict(CERTIFICATE_OVERLAP, code="subscription_certificate_overlap")
        intent = {
            **previous,
            "revision": new_id(),
            "operation_id": new_id(),
            "status": "pending",
            "error": "",
            "desired": desired,
            "audit_id": audit_id,
        }
        await persist(state.db, intent)
        value = await get_state(state.db, listener.config.server, listener.tls_map)
        listener.switching = True
        listener.changed.set()
        return value, intent, tls


async def launch(state: AccessState, intent, tls):
    # The response callback invokes this AFTER sending the response. Do not await the
    # switch here: Uvicorn must be able to drain this request before rebinding.
    state.listener.operation = asyncio.create_task(apply(state, intent, tls))


async def apply(state: AccessState, intent, tls):
    listener = state.listener
    async with listener.lock:
        try:
            current = await stored(state.db)
        except BaseException:
            listener.switching = False
            listener.changed.set()
            raise
        if (
            current["status"] != "pending"
            or current["operation_id"] != intent["operation_id"]
            or current["revision"] != intent["revision"]
        ):
            if current["status"] != "pending":
                listener.switching = False
                listener.changed.set()
            return current
        old_tls = listener.tls_map
        old_url = listener.public_url
        old_sub_url = listener.subscription_url
        next_sub_url = _effective_sub_url(intent["desired"])
        in_place = bool(old_tls) == bool(tls)
        try:
            if listener.closing:
                raise RuntimeError("Listener is closing")
            if in_place:
                # Changing only the public authority does not change either listening socket.
                listener.public_url = intent["desired"]["public_url"]
                listener.subscription_url = next_sub_url
                listener.tls_map = tls
                await listener.verify()
            else:
                await listener.replace(tls, intent["desired"]["public_url"], next_sub_url)
            value = {
                **intent,
                **intent["desired"],
                "desired": None,
                "status": "applied",
                "error": "",
                "previous_version_id": intent.get("version_id"),
                "previous_subscription_version_id": intent.get("subscription_version_id"),
            }
            await persist(state.db, value, "succeeded")
        except Exception as error:
            logger.opt(exception=error).error("主控访问设置应用失败：操作={}", intent["operation_id"])
            recovered = False
            if not listener.closing:
                try:
                    if in_place:
                        listener.public_url = old_url
                        listener.subscription_url = old_sub_url
                        listener.tls_map = old_tls
                        await listener.verify()
                    else:
                        await listener.replace(old_tls, old_url, old_sub_url)
                    recovered = True
                except Exception as recovery_error:
                    logger.opt(exception=recovery_error).error("主控监听恢复未确认")
            value = {
                **intent,
                "status": "failed" if recovered else "unknown",
                "error": "切换失败，已恢复原配置" if recovered else "切换结果未知，请人工核对监听和日志",
            }
            try:
                await persist(state.db, value, value["status"])
            except Exception as persistence_error:
                logger.opt(exception=persistence_error).error("主控访问设置结果持久化失败，保留待核对意图")
        finally:
            listener.switching = False
            listener.changed.set()
    return value


async def renew_certificate(state: AccessState, cid):

    listener = state.listener
    async with listener.lock:
        previous = await stored(state.db)
        active_certs = (previous.get("certificate_id"),) + (
            (previous.get("subscription_certificate_id"),) if previous.get("subscription_enabled") else ()
        )
        if (
            listener.closing
            or listener.switching
            or len(listener.active) != listener.expected_count
            or not previous.get("https_enabled")
            or cid not in active_certs
            or previous.get("status") != "applied"
        ):
            return None
        audit_id = await _audit_log.record_intent(
            state.db, actor_name="system", action="certificates.master.renew", resource="certificates", target_id=cid
        )
        try:
            desired = {key: previous[key] for key in FIELDS}
            tls = listener.tls_map | await materials(state.certificates, desired, renewing=cid)
            if certificate_overlap(tls, desired["public_url"], _effective_sub_url(desired)):
                raise Conflict(CERTIFICATE_OVERLAP, code="subscription_certificate_overlap")
        except Exception as error:
            logger.opt(exception=error).error("主控续签证书校验失败：证书={}", cid)
            await persist(
                state.db,
                {
                    **previous,
                    "audit_id": audit_id,
                    "revision": new_id(),
                    "operation_id": new_id(),
                    "status": "failed",
                    "error": str(error)
                    if isinstance(error, Conflict)
                    else "续签证书校验失败，保留原证书；请人工核对后重新应用",
                },
                "failed",
            )
            raise
        if all(desired[key] == previous[key] for key in ("version_id", "subscription_version_id")):
            async with state.db.session(write=True) as session:
                audit = await session.get(Log, audit_id)
                if audit:
                    audit.status = "succeeded"
            return None
        intent = {
            **previous,
            "desired": desired,
            "revision": new_id(),
            "operation_id": new_id(),
            "status": "pending",
            "audit_id": audit_id,
            "error": "",
        }
        await persist(state.db, intent)
        listener.switching = True
        listener.operation = asyncio.create_task(apply(state, intent, tls))
    result = await asyncio.shield(listener.operation)
    return {"status": result["status"], "operation_id": result["operation_id"]}
