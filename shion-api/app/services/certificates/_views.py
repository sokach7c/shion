"""Certificate lifecycle and immutable deployment snapshots over encrypted Agent RPC."""

from __future__ import annotations

import io
import zipfile
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import select

from app.common.errors import Conflict
from app.models import (
    Certificate,
    CertificateDnsCredential,
    CertificateExecution,
    CertificateTarget,
    CertificateVersion,
    Task,
)
from app.services.certificates._records import get

if TYPE_CHECKING:
    from app.services.certificates.service import CertificateState

ACTIVE = ("pending", "running")


async def list_items(state: CertificateState):
    now = datetime.now(UTC)
    async with state.db.session() as session:
        certs = list(await session.scalars(select(Certificate).order_by(Certificate.id.desc())))
        versions = {
            v.id: v
            for v in await session.scalars(
                select(CertificateVersion).where(
                    CertificateVersion.id.in_([c.current_version_id for c in certs if c.current_version_id])
                )
            )
        }
        targets = list(await session.scalars(select(CertificateTarget)))
        executions = list(
            await session.scalars(select(CertificateExecution).order_by(CertificateExecution.id.desc()).limit(500))
        )
        tasks = list(
            await session.scalars(
                select(Task)
                .where(Task.kind.in_(["certificates.issue", "certificates.deploy"]))
                .order_by(Task.id.desc())
                .limit(200)
            )
        )
        providers = [
            {
                "id": p.id,
                "name": p.name,
                "type": p.provider,
                "token_configured": bool(p.secret),
                "token_hint": "",
                "created_at": p.created_at,
            }
            for p in await session.scalars(select(CertificateDnsCredential))
        ]
        result = []
        for c in certs:
            v = versions.get(c.current_version_id)
            task = next((t for t in tasks if t.payload.get("certificate_id") == c.id and t.status in ACTIVE), None)
            status = (
                "issuing"
                if task and task.kind.endswith("issue")
                else "error"
                if c.last_error
                else "expired"
                if v and datetime.fromisoformat(v.expires_at) <= now
                else "valid"
                if v
                else "pending"
            )
            deployments = []
            for t in targets:
                if t.certificate_id != c.id or t.managed_site_id:
                    continue
                e = next((e for e in executions if e.target_id == t.id), None)
                deployments.append(
                    {
                        "id": t.id,
                        "type": "agent",
                        "client_id": t.client_id,
                        "cert_path": t.cert_path,
                        "private_key_path": t.private_key_path,
                        "reload": t.reload,
                        "command": "",
                        "command_configured": bool(t.command),
                        "command_timeout": t.command_timeout,
                        "expected_revision": t.revision,
                        "last_status": (
                            "success" if e.status == "success" else "pending" if e.status in ACTIVE else "error"
                        )
                        if e
                        else None,
                        "last_deployed_at": e.updated_at if e else None,
                        "last_error": e.error_code if e else None,
                        "execution": execution(e) if e else None,
                    }
                )
            result.append(
                {
                    **{
                        k: getattr(c, k)
                        for k in (
                            "id",
                            "name",
                            "source",
                            "domains",
                            "ip_addresses",
                            "validity_days",
                            "email",
                            "dns_provider_id",
                            "staging",
                            "auto_renew",
                            "auto_deploy",
                            "propagation_seconds",
                            "renew_before_days",
                            "created_at",
                            "updated_at",
                        )
                    },
                    "deployments": deployments,
                    "status": status,
                    "operation": ("issue" if task.kind.endswith("issue") else "deploy") if task else None,
                    "version_staging": bool(v and v.staging),
                    "needs_reissue": bool(
                        v
                        and (
                            v.staging != c.staging
                            or set(v.domains) != set(c.domains)
                            or set(v.ip_addresses) != set(c.ip_addresses)
                            or (
                                c.source == "self_signed"
                                and (
                                    datetime.fromisoformat(v.expires_at) - datetime.fromisoformat(v.issued_at)
                                ).total_seconds()
                                != c.validity_days * 86400 + 300
                            )
                        )
                    ),
                    "issuer": v.issuer if v else None,
                    "issued_at": v.issued_at if v else None,
                    "expires_at": v.expires_at if v else None,
                    "last_attempt_at": c.updated_at if c.next_attempt_at else None,
                    "error": c.last_error,
                }
            )
        cert_for_target = {t.id: t.certificate_id for t in targets}
        events = [
            {
                "id": e.id,
                "certId": cert_for_target[e.target_id],
                "at": int(datetime.fromisoformat(e.updated_at).timestamp() * 1000),
                "title": "证书部署 · " + e.status,
                "detail": e.error_code or f"文件 {e.file_status} / 重载 {e.reload_status} / 命令 {e.command_status}",
                "tone": "ok" if e.status == "success" else "info" if e.status in ACTIVE else "warn",
            }
            for e in executions
            if e.target_id in cert_for_target
        ]
        events += [
            {
                "id": t.id,
                "certId": t.payload["certificate_id"],
                "at": int(datetime.fromisoformat(t.updated_at).timestamp() * 1000),
                "title": "证书任务 · " + t.status,
                "detail": " · ".join(part for part in (t.error_code, t.error_message) if part) or None,
                "tone": ("ok" if t.status == "succeeded" else "error" if t.status == "failed" else "warn"),
            }
            for t in tasks
            if t.payload.get("certificate_id")
        ]
        return {"certs": result, "providers": providers, "events": events}


def execution(e):
    return {
        k: getattr(e, k)
        for k in (
            "id",
            "version_id",
            "target_revision",
            "status",
            "file_status",
            "reload_status",
            "command_status",
            "exit_code",
            "duration_ms",
            "error_code",
            "updated_at",
        )
    }


async def history(state: CertificateState, cid, offset):
    async with state.db.session() as session:
        await get(session, cid)
        rows = await session.scalars(
            select(CertificateExecution)
            .join(CertificateVersion, CertificateVersion.id == CertificateExecution.version_id)
            .where(CertificateVersion.certificate_id == cid)
            .order_by(CertificateExecution.id.desc())
            .offset(offset)
            .limit(21)
        )
        items = [{**execution(e), "client_id": e.client_id, "target_id": e.target_id} for e in rows]
        return {"items": items[:20], "has_more": len(items) > 20}


async def download(state: CertificateState, cid, kind):
    async with state.db.session() as session:
        c = await get(session, cid)
        v = await session.get(CertificateVersion, c.current_version_id) if c.current_version_id else None
        if v is None:
            raise Conflict("尚未签发或导入证书")
        from app.services.certificates.issuer import parse_material

        material = parse_material(v.material["fullchain"], v.material["private_key"], allow_expired=True)
    if kind != "bundle":
        return material["fullchain" if kind == "fullchain" else "private_key"].encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("fullchain.pem", material["fullchain"])
        archive.writestr("privkey.pem", material["private_key"])
    return out.getvalue()
