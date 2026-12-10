"""Administrator notification inbox: abnormal tasks, active tasks, and live system issues."""

from __future__ import annotations

import hashlib
import math
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import or_, select

from app.core.database import Database
from app.models import AlertEvent, Certificate, CertificateVersion, MetricMaintenanceState, Setting, Task
from app.models.storage_types import parse_utc
from app.schemas.alerts import METRICS
from app.schemas.persistent_settings import (
    AccessSetting,
    AgentReleaseSetting,
    FakeSiteRepoSetting,
    GeoDataSetting,
)
from app.schemas.storage import StorageConfiguration
from app.services.fleet.fake_site_repo import KEY as FAKE_SITES_REPO_KEY
from app.services.fleet.releases import CONFIG_KEY as AGENT_RELEASES_KEY
from app.services.fleet.releases import source_digest
from app.services.system.access import KEY as ACCESS_KEY
from app.services.system.geodata import KEY as GEODATA_KEY
from app.services.system.geodata import KINDS as GEODATA_KINDS
from app.services.system.settings import read_in_session
from app.services.system.storage import KEY as STORAGE_KEY
from app.services.system.storage import configured as storage_configured
from app.services.system.tasks import record as task_record

TASK_LIMIT = 20
ALERT_LIMIT = 50
GEO_LABELS = {"geoip": "GeoIP", "geosite": "GeoSite", "geoip_city": "城市库"}
_SEVERITY_RANK = {"error": 0, "warning": 1}
_CATEGORY_RANK = {"alert": 0, "certificate": 1, "system": 2}


def _alert_summary(event: AlertEvent) -> str:
    if event.metric == "offline":
        return f"{event.client_name} · 节点离线"
    label = METRICS.get(event.metric, event.metric)
    return f"{event.client_name} · {label} {event.value}"


async def summary(db: Database) -> dict[str, Any]:
    """Collect active tasks, recent abnormal tasks, and current system issues in one read transaction."""
    now = datetime.now(UTC)
    async with db.session() as session:
        active_rows = list(
            await session.scalars(
                select(Task)
                .where(Task.status.in_(("pending", "running")))
                .order_by(Task.created_at.desc(), Task.id.desc())
                .limit(TASK_LIMIT)
            )
        )
        error_rows = list(
            await session.scalars(
                select(Task)
                .where(
                    Task.status.in_(("failed", "interrupted")),
                    or_(Task.error_code.is_(None), Task.error_code != "cancelled_by_admin"),
                )
                .order_by(Task.created_at.desc(), Task.id.desc())
                .limit(TASK_LIMIT)
            )
        )

        issues: list[dict[str, Any]] = []

        # 1. Active firing alerts.
        alerts = list(
            await session.scalars(
                select(AlertEvent)
                .where(AlertEvent.status == "firing")
                .order_by(AlertEvent.created_at.desc(), AlertEvent.id.desc())
                .limit(ALERT_LIMIT)
            )
        )
        for event in alerts:
            issues.append(
                {
                    "id": f"alert:{event.id}",
                    "category": "alert",
                    "severity": "error",
                    "title": event.rule_name,
                    "summary": _alert_summary(event),
                    "occurred_at": event.created_at,
                    "href": f"/system/alerts?event={event.id}",
                }
            )

        # 2. Certificate expiry / issuance errors (never loads encrypted certificate material).
        certs = list(
            await session.execute(
                select(
                    Certificate.id,
                    Certificate.name,
                    Certificate.renew_before_days,
                    Certificate.current_version_id,
                    Certificate.last_error,
                    Certificate.updated_at,
                ).order_by(Certificate.id.desc())
            )
        )
        version_ids = [row.current_version_id for row in certs if row.current_version_id]
        version_expires = (
            dict(
                (
                    await session.execute(
                        select(CertificateVersion.id, CertificateVersion.expires_at).where(
                            CertificateVersion.id.in_(version_ids)
                        )
                    )
                ).all()
            )
            if version_ids
            else {}
        )
        for cert in certs:
            expires_at = version_expires.get(cert.current_version_id) if cert.current_version_id else None
            left = math.floor((parse_utc(expires_at) - now).total_seconds() / 86_400) if expires_at else None
            if left is not None and left < 0:
                issues.append(
                    {
                        "id": f"cert:expired:{cert.id}",
                        "category": "certificate",
                        "severity": "error",
                        "title": f"证书「{cert.name}」已过期",
                        "summary": f"已过期 {-left} 天，请及时续签或替换",
                        "occurred_at": expires_at,
                        "href": "/certs",
                    }
                )
            elif cert.last_error:
                issues.append(
                    {
                        "id": f"cert:error:{cert.id}",
                        "category": "certificate",
                        "severity": "error",
                        "title": f"证书「{cert.name}」签发异常",
                        "summary": cert.last_error,
                        "occurred_at": cert.updated_at,
                        "href": "/certs",
                    }
                )
            elif left is not None and left <= max(cert.renew_before_days, 14):
                issues.append(
                    {
                        "id": f"cert:expiring:{cert.id}",
                        "category": "certificate",
                        "severity": "warning",
                        "title": f"证书「{cert.name}」即将到期",
                        "summary": "今天到期，请注意续签状态" if left == 0 else f"剩余 {left} 天到期",
                        "occurred_at": cert.updated_at,
                        "href": "/certs",
                    }
                )

        # 3. Persisted system setting health states.
        setting_times = dict(
            (
                await session.execute(
                    select(Setting.key, Setting.updated_at).where(
                        Setting.key.in_((ACCESS_KEY, GEODATA_KEY, FAKE_SITES_REPO_KEY, AGENT_RELEASES_KEY))
                    )
                )
            ).all()
        )

        access_cfg = await read_in_session(session, ACCESS_KEY, AccessSetting)
        if access_cfg.status in {"failed", "unknown"}:
            failed = access_cfg.status == "failed"
            issues.append(
                {
                    "id": f"access:{access_cfg.status}:{access_cfg.operation_id or access_cfg.revision}",
                    "category": "system",
                    "severity": "error" if failed else "warning",
                    "title": "公共访问与 HTTPS 切换失败" if failed else "公共访问与 HTTPS 状态待核对",
                    "summary": access_cfg.error
                    or ("请检查监听地址、端口与证书配置" if failed else "上次切换状态未确认，请前往设置核对"),
                    "occurred_at": setting_times.get(ACCESS_KEY),
                    "href": "/system/settings#access",
                }
            )

        geo_cfg = await read_in_session(session, GEODATA_KEY, GeoDataSetting)
        for kind in GEODATA_KINDS:
            url = getattr(geo_cfg, f"{kind}_url")
            file_state = geo_cfg.files.get(kind)
            if not url or not file_state or not file_state.error:
                continue
            if file_state.source != hashlib.sha256(url.encode()).hexdigest():
                continue
            issues.append(
                {
                    "id": f"geodata:{kind}",
                    "category": "system",
                    "severity": "warning",
                    "title": f"GEO 数据库（{GEO_LABELS[kind]}）同步异常",
                    "summary": file_state.error,
                    "occurred_at": file_state.checked_at or setting_times.get(GEODATA_KEY),
                    "href": "/system/settings#geodata",
                }
            )

        fake_sites_cfg = await read_in_session(session, FAKE_SITES_REPO_KEY, FakeSiteRepoSetting)
        if fake_sites_cfg.repo_url and fake_sites_cfg.last_error:
            issues.append(
                {
                    "id": "fake_sites:repo",
                    "category": "system",
                    "severity": "warning",
                    "title": "伪装站点仓库同步失败",
                    "summary": fake_sites_cfg.last_error,
                    "occurred_at": setting_times.get(FAKE_SITES_REPO_KEY),
                    "href": "/system/settings#fake-sites",
                }
            )

        storage_cfg = await read_in_session(session, STORAGE_KEY, StorageConfiguration)
        if storage_configured(storage_cfg):
            release_cfg = await read_in_session(session, AGENT_RELEASES_KEY, AgentReleaseSetting)
            snapshot = release_cfg.snapshot
            if snapshot.source == source_digest(storage_cfg) and snapshot.status == "error" and snapshot.error:
                issues.append(
                    {
                        "id": "agent_releases:check",
                        "category": "system",
                        "severity": "warning",
                        "title": "Agent 版本检查失败",
                        "summary": snapshot.error,
                        "occurred_at": snapshot.checked_at or setting_times.get(AGENT_RELEASES_KEY),
                        "href": "/system/settings#agent-updates",
                    }
                )

        # 4. Monitoring maintenance job errors.
        maintenance_errors = list(
            await session.scalars(select(MetricMaintenanceState).where(MetricMaintenanceState.error_code.is_not(None)))
        )
        for row in maintenance_errors:
            if not row.error_code:
                continue
            issues.append(
                {
                    "id": f"monitoring:{row.job_key}",
                    "category": "system",
                    "severity": "warning",
                    "title": "监控历史维护异常",
                    "summary": f"维护任务 {row.job_key} 执行异常（{row.error_code}）",
                    "occurred_at": row.updated_at,
                    "href": "/system/settings#metric-storage",
                }
            )

        issues.sort(key=lambda item: item["occurred_at"] or "", reverse=True)
        issues.sort(key=lambda item: (_SEVERITY_RANK[item["severity"]], _CATEGORY_RANK[item["category"]]))
        return {
            "task_errors": [task_record(row) for row in error_rows],
            "active_tasks": [task_record(row) for row in active_rows],
            "issues": issues,
        }
