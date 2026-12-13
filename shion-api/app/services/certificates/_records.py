"""Certificate lifecycle and immutable deployment snapshots over encrypted Agent RPC."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, Invalid, NotFound
from app.models import (
    Certificate,
    CertificateDnsCredential,
    CertificateExecution,
    CertificateTarget,
    CertificateVersion,
    Client,
    Setting,
    Task,
)
from app.models.base import new_id
from app.schemas.certificates import DNS_PROVIDER_FIELDS, deployment_paths
from app.services.certificates import issuer as certificate_io
from app.services.xray.references import protect_certificate_paths

if TYPE_CHECKING:
    from app.services.certificates.service import CertificateState

ACTIVE = ("pending", "running")


async def get(session: AsyncSession, cid):
    row = await session.get(Certificate, cid)
    if row is None:
        raise NotFound("证书不存在")
    return row


async def idle(session: AsyncSession, cid, *, deploying=True):
    if deploying and await session.scalar(
        select(CertificateExecution.id)
        .join(CertificateVersion, CertificateVersion.id == CertificateExecution.version_id)
        .where(CertificateVersion.certificate_id == cid, CertificateExecution.status == "unknown")
    ):
        raise Conflict("证书部署结果待确认，请先核对回执")
    if await session.scalar(
        select(Task.id).where(
            Task.lock_key.in_([f"certificates.issue:{cid}", f"certificates.deploy:{cid}"]), Task.status.in_(ACTIVE)
        )
    ):
        raise Conflict("证书任务正在执行")


async def unique(session: AsyncSession, model, name, item_id=None):
    query = select(model.id).where(func.lower(model.name) == name.lower())
    if item_id:
        query = query.where(model.id != item_id)
    if await session.scalar(query):
        raise Conflict("名称已存在")


async def provider(state: CertificateState, item_id, data):
    async with state.db.session(write=True, lock_key="resources") as session:
        await unique(session, CertificateDnsCredential, data.name, item_id)
        p = (
            await session.get(CertificateDnsCredential, item_id)
            if item_id
            else CertificateDnsCredential(name=data.name)
        )
        if p is None:
            raise NotFound("DNS 凭据不存在")
        fields = data.credential_fields()
        if not item_id:
            if data.type is None:
                raise Invalid("请选择 DNS 厂商")
            if set(fields) != set(DNS_PROVIDER_FIELDS[data.type]):
                raise Invalid("请完整填写 DNS 凭据")
            p.provider = data.type
            p.secret = fields
        else:
            if data.type is not None and data.type != p.provider:
                raise Invalid("DNS 厂商不可更改")
            if fields:
                required = DNS_PROVIDER_FIELDS[p.provider]
                if set(fields) != set(required):
                    raise Invalid("请完整填写该 DNS 厂商所需凭据")
                p.secret = fields
        p.name = data.name
        session.add(p)
        await session.flush()
        return {"id": p.id}


async def remove_provider(state: CertificateState, item_id):
    async with state.db.session(write=True, lock_key="resources") as session:
        if await session.scalar(select(Certificate.id).where(Certificate.dns_provider_id == item_id)):
            raise Conflict("凭据仍被证书使用")
        p = await session.get(CertificateDnsCredential, item_id)
        if p is None:
            raise NotFound("DNS 凭据不存在")
        await session.delete(p)


async def acme(state: CertificateState, data, cid=None):
    values = data.model_dump(exclude={"terms_accepted", "issue_now"})
    async with state.db.session(write=True, lock_key="resources") as session:
        await unique(session, Certificate, data.name, cid)
        if not await session.get(CertificateDnsCredential, data.dns_provider_id):
            raise Invalid("DNS 凭据不存在")
        c = await get(session, cid) if cid else Certificate(source="acme")
        if cid:
            await idle(session, cid)
            if c.source != "acme":
                raise Conflict("证书来源不可更改")
        for k, v in values.items():
            setattr(c, k, v)
        c.revision = new_id()
        c.next_attempt_at = None
        c.last_error = None
        session.add(c)
        await session.flush()
        return {"id": c.id}


async def local(state: CertificateState, data, cid=None):
    async with state.db.session(write=True, lock_key="resources") as session:
        await unique(session, Certificate, data.name, cid)
        c = await get(session, cid) if cid else Certificate(source="self_signed", email="", dns_provider_id=None)
        if cid:
            await idle(session, cid)
            if c.source != "self_signed":
                raise Conflict("证书来源不可更改")
        for key, value in data.model_dump(exclude={"issue_now"}).items():
            setattr(c, key, value)
        c.revision = new_id()
        c.next_attempt_at = None
        c.last_error = None
        session.add(c)
        await session.flush()
        return {"id": c.id}


def version(state: CertificateState, c, material):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes

    fingerprint = x509.load_pem_x509_certificate(material["fullchain"].encode()).fingerprint(hashes.SHA256()).hex()
    return CertificateVersion(
        certificate_id=c.id,
        staging=c.staging,
        material=material,
        fingerprint=fingerprint,
        **{k: material[k] for k in ("domains", "ip_addresses", "issuer", "issued_at", "expires_at")},
    )


async def manual(state: CertificateState, data, cid=None):
    material = certificate_io.parse_material(data.fullchain, data.privateKey)
    async with state.db.session(write=True, lock_key="resources") as session:
        c = (
            await get(session, cid)
            if cid
            else Certificate(name=data.name, source="manual", domains=material["domains"])
        )
        if cid:
            await idle(session, cid)
        else:
            await unique(session, Certificate, data.name)
        if c.source != "manual":
            raise Conflict("ACME 证书请使用签发操作")
        if getattr(data, "domains", None) and set(data.domains) != set(material["domains"]):
            raise Invalid("填写域名与证书 SAN 不一致")
        session.add(c)
        await session.flush()
        v = version(state, c, material)
        session.add(v)
        await session.flush()
        c.current_version_id = v.id
        c.domains = material["domains"]
        c.ip_addresses = material["ip_addresses"]
        c.last_error = None
        c.revision = new_id()
        return {"id": c.id}


async def flags(state: CertificateState, cid, data):
    async with state.db.session(write=True, lock_key="resources") as session:
        c = await get(session, cid)
        await idle(session, cid)
        for key, value in data.model_dump(exclude_none=True).items():
            if key == "auto_renew" and value and c.source not in ("acme", "self_signed"):
                raise Invalid("手动证书不支持自动续期")
            setattr(c, key, value)


async def get_targets(state: CertificateState, cid, data):
    async with state.db.session(write=True, lock_key="resources") as session:
        c = await get(session, cid)
        await idle(session, cid)
        existing = {
            t.id: t
            for t in await session.scalars(
                select(CertificateTarget).where(
                    CertificateTarget.certificate_id == cid, CertificateTarget.managed_site_id.is_(None)
                )
            )
        }
        removed = {
            (target.client_id, path)
            for target in existing.values()
            for path in (target.cert_path, target.private_key_path)
        }
        occupied = {
            (t.client_id, p)
            for t in await session.scalars(select(CertificateTarget).where(CertificateTarget.certificate_id != cid))
            for p in (t.cert_path, t.private_key_path)
        }
        keep = set()
        for value in data.deployments:
            client = await session.get(Client, value.client_id)
            if client is None or not client.enabled:
                raise Invalid("部署客户端不存在或已停用")
            paths = deployment_paths(cid, value.cert_path, value.private_key_path)
            if any(p.startswith("/etc/shion-agent/website-certificates/") for p in paths):
                raise Conflict("网站证书目录由网站部署管理，请使用其他路径")
            for p in paths:
                if (value.client_id, p) in occupied:
                    raise Conflict("该客户端文件路径已被其他部署目标占用")
                occupied.add((value.client_id, p))
                removed.discard((value.client_id, p))
            t = existing.get(value.id) if value.id else CertificateTarget(certificate_id=cid)
            if t is None:
                raise Conflict("部署目标已变化")
            if value.id and t.revision != value.expected_revision:
                raise Conflict("部署配置已变化，请刷新")
            t.client_id = value.client_id
            t.cert_path, t.private_key_path = paths
            t.reload = value.reload
            t.command_timeout = value.command_timeout
            t.revision = new_id()
            if value.clear_command:
                t.command = ""
            elif value.command:
                t.command = value.command
            session.add(t)
            await session.flush()
            keep.add(t.id)
        await protect_certificate_paths(session, removed)
        for tid, t in existing.items():
            if tid not in keep:
                await session.delete(t)
        c.auto_deploy = data.auto_deploy


async def remove(state: CertificateState, cid):
    async with state.listener.lock:
        await remove_locked(state, cid)


async def remove_locked(state: CertificateState, cid):
    async with state.db.session(write=True, lock_key="resources") as session:
        row = await session.scalar(select(Setting).where(Setting.key == "system.access"))
        current = row.value or {} if row else {}
        desired = current.get("desired") or {}
        if cid in (
            current.get("certificate_id"),
            desired.get("certificate_id"),
            current.get("subscription_certificate_id"),
            desired.get("subscription_certificate_id"),
        ):
            raise Conflict("证书被主控设置引用，请先在系统设置中更换或解除绑定")
        from app.services.certificates.websites import referenced

        if await referenced(session, cid):
            raise Conflict("证书被网站引用，请先更换或关闭 HTTPS 并确认生效")
        c = await get(session, cid)
        await idle(session, cid)
        targets = await session.scalars(select(CertificateTarget).where(CertificateTarget.certificate_id == cid))
        await protect_certificate_paths(
            session,
            {(target.client_id, path) for target in targets for path in (target.cert_path, target.private_key_path)},
        )
        await session.execute(delete(CertificateTarget).where(CertificateTarget.certificate_id == cid))
        # Retain versions and execution snapshots for audit and receipt reconciliation.
        await session.delete(c)
