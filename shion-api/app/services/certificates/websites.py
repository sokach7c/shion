"""Version-bound website certificate installation through the existing managed channel."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING

from cryptography import x509
from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict
from app.models import Certificate, CertificateExecution, CertificateTarget, CertificateVersion, ClientFakeSite
from app.schemas.fake_sites import Operation
from app.services.certificates._execution import apply_result
from app.services.certificates.issuer import matches_hostname, parse_material
from app.services.xray import service as xray_service

if TYPE_CHECKING:
    from app.services.certificates.service import CertificateState


async def prepare(session: AsyncSession, state, row, access):
    cert = await session.get(Certificate, access["certificate_id"])
    version = (
        await session.get(CertificateVersion, cert.current_version_id) if cert and cert.current_version_id else None
    )
    if cert is None or version is None:
        raise Conflict("请选择已签发的有效证书")
    material = parse_material(version.material["fullchain"], version.material["private_key"])
    leaf = x509.load_pem_x509_certificate(material["fullchain"].encode())
    if not leaf.not_valid_before_utc <= datetime.now(UTC) < leaf.not_valid_after_utc:
        raise Conflict("证书未生效或已过期")
    if not matches_hostname(leaf, access["domain"]):
        raise Conflict("证书未覆盖网站域名")
    target = await session.scalar(
        select(CertificateTarget).where(
            CertificateTarget.managed_site_id == row.id,
            CertificateTarget.certificate_id == cert.id,
        )
    )
    directory = f"/etc/shion-agent/website-certificates/{row.id}/{version.id}"
    if target is None:
        target = CertificateTarget(
            certificate_id=cert.id,
            client_id=row.client_id,
            managed_site_id=row.id,
            cert_path=f"{directory}/fullchain.pem",
            private_key_path=f"{directory}/key.pem",
            reload="none",
            command="",
            command_timeout=60,
        )
        session.add(target)
        await session.flush()
    snapshot = {
        "fullchain": material["fullchain"],
        "private_key": material["private_key"],
        "cert_path": f"{directory}/fullchain.pem",
        "private_key_path": f"{directory}/key.pem",
        "reload": False,
        "command": "",
        "command_timeout": 60,
    }
    execution = CertificateExecution(
        target_id=target.id,
        client_id=row.client_id,
        version_id=version.id,
        target_revision=target.revision,
        snapshot=snapshot,
    )
    session.add(execution)
    await session.flush()
    return {
        **access,
        "version_id": version.id,
        "fingerprint": version.fingerprint,
        "certificate_name": cert.name,
        "expires_at": version.expires_at,
        "untrusted": version.staging or cert.source == "self_signed",
        "execution_id": execution.id,
    }


async def installation(state: CertificateState, access, *, reconcile=False):
    """Caller owns the client's maintenance lock; never acquire it recursively."""
    eid = access["execution_id"]
    async with state.db.session(write=True, lock_key="resources") as session:
        execution = await session.get(CertificateExecution, eid)
        if not execution or execution.version_id != access["version_id"]:
            raise Conflict("网站证书安装快照已变化")
        if execution.error_code == "receipt_expired":
            raise Conflict("证书回执已淘汰，请创建新部署", code="receipt_expired")
        cid = execution.client_id
        snapshot = execution.snapshot
        execution.status = "unknown"
    try:
        message = (
            {"kind": "certificate_receipt", "payload": {"id": eid}}
            if reconcile
            else {
                "kind": "certificate",
                "payload": {"id": eid, **snapshot},
            }
        )
        result = await xray_service.send_managed(state.xray, cid, message, timeout=120)
    except Exception:
        await apply_result(state, eid, {"status": "unknown", "error_code": "deployment_unconfirmed"})
        raise
    await apply_result(state, eid, result)
    return result


async def referenced(session: AsyncSession, cid):
    for row in await session.scalars(select(ClientFakeSite)):
        for access in (row.applied_access, row.desired_access):
            if access.get("https") and access.get("certificate_id") == cid:
                return True
    return False


async def renew(state: CertificateState, cid):

    async with state.db.session() as session:
        rows = list(await session.scalars(select(ClientFakeSite)))
    failures = []
    for row in rows:
        access = row.applied_access
        # Auto-renew only the confirmed binding; never publish a failed manual edit as a side effect.
        editable = (
            "https",
            "domain",
            "https_address",
            "https_port",
            "certificate_id",
            "auto_update",
            "address",
            "port",
        )
        if any(access.get(key) != row.desired_access.get(key) for key in editable):
            continue
        if not (access.get("https") and access.get("auto_update") and access.get("certificate_id") == cid):
            continue
        try:
            fields = {
                k: access[k]
                for k in (
                    "https",
                    "domain",
                    "https_address",
                    "https_port",
                    "certificate_id",
                    "auto_update",
                    "address",
                    "port",
                )
            }
            data = Operation(action="configure", expected_updated_at=row.updated_at, **fields)
            assert state.fake_sites is not None  # Wired by build_resources before any task runs.
            task = await _fake_sites_service().enqueue(state.fake_sites, row.client_id, data, None, None)
            state.tasks.launch(task)
        except Exception as exc:
            logger.opt(exception=True).warning("网站证书更新任务未创建：网站={}，异常={}", row.id, type(exc).__name__)
            failures.append(row.id)
    if failures:
        raise Conflict("部分网站证书更新未完成，请查看网站操作结果并核对")


def _fake_sites_service():
    """Lazy: fake_sites.service imports this module at load time (website certificate renewals)."""
    import app.services.fleet.fake_sites as service

    return service
