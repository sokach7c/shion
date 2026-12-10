"""审计动作定义与审计记录：操作意图先保存为 pending，执行结束后回写同一条记录。"""

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import Database
from app.models import Log
from app.models.base import new_id

ACTIONS = {
    ("PUT", "/settings/fake-sites"): "settings.fake_sites.update",
    ("POST", "/fake-sites/sync"): "fake_sites.sync.create",
    ("POST", "/clients/{client_id}/fake-site/operations"): "clients.fake_site.operation",
    ("POST", "/clients/{client_id}/fake-site/reconcile"): "clients.fake_site.reconcile",
    ("POST", "/certificates/self-signed"): "certificates.self_signed.create",
    ("PUT", "/certificates/{cert_id}/self-signed"): "certificates.self_signed.update",
    ("DELETE", "/backups/{backup_id}"): "backups.delete",
    ("DELETE", "/certificates/providers/{provider_id}"): "certificates.providers.delete",
    ("DELETE", "/certificates/{cert_id}"): "certificates.delete",
    ("GET", "/backups/{backup_id}/download"): "backups.download.read",
    ("GET", "/certificates/{cert_id}/download/{kind}"): "certificates.download.read",
    ("PATCH", "/certificates/{cert_id}"): "certificates.patch",
    ("POST", "/backups"): "backups.create",
    ("POST", "/certificates/acme"): "certificates.acme.create",
    ("POST", "/certificates/manual"): "certificates.manual.create",
    ("POST", "/certificates/providers"): "certificates.providers.create",
    ("POST", "/certificates/{cert_id}/deploy"): "certificates.deploy.create",
    ("POST", "/certificates/{cert_id}/executions/{execution_id}/reconcile"): "certificates.executions.reconcile.create",
    (
        "POST",
        "/certificates/{cert_id}/executions/{execution_id}/retry-command",
    ): "certificates.executions.retry_command.create",
    ("POST", "/certificates/{cert_id}/issue"): "certificates.issue.create",
    ("POST", "/clients/{client_id}/warp/draft"): "clients.warp.draft.create",
    ("POST", "/clients/{client_id}/warp/operations"): "clients.warp.operations.create",
    ("POST", "/clients/{client_id}/warp/reconcile"): "clients.warp.reconcile.create",
    ("PUT", "/certificates/providers/{provider_id}"): "certificates.providers.update",
    ("PUT", "/certificates/{cert_id}"): "certificates.update",
    ("PUT", "/certificates/{cert_id}/deployments"): "certificates.deployments.update",
    ("PUT", "/certificates/{cert_id}/material"): "certificates.material.update",
    ("PUT", "/settings/monitoring"): "settings.metrics.update",
    ("PUT", "/settings/monitoring/probes"): "settings.metrics.probes.update",
    ("PUT", "/settings/monitoring/storage"): "settings.metrics.storage.update",
    ("POST", "/monitoring/clients/{client_id}/display-reset"): "clients.metrics.display_reset.create",
    ("POST", "/clients/{client_id}/xray/metrics/display-reset"): "clients.xray.metrics.display_reset.create",
    ("POST", "/alerts/rules"): "alerts.rules.create",
    ("PUT", "/alerts/rules/{rule_id}"): "alerts.rules.update",
    ("DELETE", "/alerts/rules/{rule_id}"): "alerts.rules.delete",
    ("POST", "/shared-files"): "shared_files.create",
    ("PATCH", "/shared-files/{file_id}"): "shared_files.update",
    ("DELETE", "/shared-files/{file_id}"): "shared_files.delete",
    ("PATCH", "/shared-files/directory"): "shared_files.directory.update",
    ("POST", "/auth/login"): "auth.login",
    ("POST", "/auth/logout"): "auth.logout",
    ("POST", "/setup/initialize"): "setup.initialize",
    ("PATCH", "/profile"): "profile.update",
    ("PUT", "/profile/password"): "profile.password.update",
    ("POST", "/users"): "users.create",
    ("PATCH", "/users/{user_id}"): "users.update",
    ("PUT", "/users/{user_id}/password"): "users.password.update",
    ("DELETE", "/users/{user_id}"): "users.delete",
    ("POST", "/tasks/{task_id}/retry"): "tasks.retry.create",
    ("POST", "/tasks/{task_id}/cancel"): "tasks.cancel",
    ("PUT", "/settings/notifications"): "settings.update",
    ("POST", "/settings/notifications/test"): "settings.notifications.test.create",
    ("POST", "/clients/{client_id}/master-url"): "clients.master_url.update",
    ("POST", "/clients"): "clients.create",
    ("PUT", "/clients/{client_id}"): "clients.update",
    ("PATCH", "/clients/{client_id}"): "clients.patch",
    ("DELETE", "/clients/{client_id}"): "clients.delete",
    ("POST", "/clients/{client_id}/token/rotate"): "clients.token.rotate",
    ("POST", "/clients/{client_id}/machine/unbind"): "clients.machine.unbind",
    ("DELETE", "/clients/{client_id}/token-conflict"): "clients.token_conflict.clear",
    ("POST", "/clients/{client_id}/tools/{tool_id}/run"): "clients.tools.run",
    ("POST", "/clients/{client_id}/tools/executions/{execution_id}/cancel"): "clients.tools.cancel",
    ("POST", "/clients/{client_id}/refresh"): "clients.refresh.post",
    ("POST", "/clients/{client_id}/installation"): "clients.installation.create",
    ("POST", "/clients/{client_id}/uninstallation"): "clients.uninstallation.create",
    ("PUT", "/settings/storage"): "settings.storage.update",
    ("POST", "/clients/{client_id}/agent-upgrade"): "clients.agent_upgrade.create",
    ("POST", "/clients/{client_id}/logs/files/cleanup"): "clients.logs.files.create",
    ("PUT", "/settings/geodata"): "settings.geodata.settings.update",
    ("POST", "/geodata/sync"): "settings.geodata.sync.create",
    ("PUT", "/settings/turnstile"): "settings.turnstile.update",
    ("PUT", "/settings/security"): "settings.security.update",
    ("PUT", "/settings/agent-releases"): "settings.agent_updates.update",
    ("POST", "/agent-releases/check"): "agent_releases.check.post",
    ("PUT", "/settings/access"): "settings.access.update",
    ("PUT", "/settings/history"): "settings.history.update",
    ("POST", "/external-nodes/import"): "external_nodes.import.create",
    ("PATCH", "/external-nodes/{node_id}"): "external_nodes.patch",
    ("DELETE", "/external-nodes"): "external_nodes.delete",
    ("POST", "/clients/{client_id}/xray/control/{action}"): "clients.xray.control.create",
    ("POST", "/clients/{client_id}/xray/geodata/download"): "clients.geodata.download",
    ("POST", "/clients/{client_id}/xray/versions"): "clients.xray.versions.create",
    ("POST", "/clients/{client_id}/xray/publications"): "clients.xray.publications.create",
    ("PUT", "/settings/xray-lease"): "settings.xray_lease.update",
    ("PUT", "/settings/clash"): "clash.settings.update",
    ("PUT", "/settings/user-subscription"): "settings.user_subscription.update",
    ("POST", "/users/{user_id}/portal-link"): "users.portal_link.create",
    ("POST", "/users/{user_id}/portal-link/rotate"): "users.portal_link.rotate",
    ("POST", "/plans"): "plans.create",
    ("PUT", "/plans/{plan_id}"): "plans.update",
    ("PATCH", "/plans/{plan_id}"): "plans.patch",
    ("DELETE", "/plans/{plan_id}"): "plans.delete",
    ("PUT", "/plans/users/{user_id}"): "plans.assign",
    ("PUT", "/plans/users/{user_id}/{assignment_id}"): "plans.assign",
    ("PATCH", "/plans/assignments/{assignment_id}/enabled"): "plans.assignments.enabled.update",
    ("POST", "/plans/assignments/{assignment_id}/renew"): "plans.assignments.renew",
    ("DELETE", "/plans/assignments/{assignment_id}"): "plans.assignments.delete",
    ("POST", "/plans/assignments/{assignment_id}/usage/reset"): "plans.assignments.usage.reset",
    ("PUT", "/plans/users/{user_id}/inbounds"): "plans.users.inbounds.update",
    ("DELETE", "/plans/users/{user_id}/inbounds/{binding_id}"): "plans.users.inbounds.remove",
    ("POST", "/plans/users/{user_id}/rotate-credentials"): "plans.users.credentials.rotate",
    ("POST", "/plans/users/{user_id}/source-ips/release"): "plans.users.source_ips.release",
    ("POST", "/plans/users/{user_id}/subscription/reset-link"): "plans.users.subscription.reset_link",
    ("POST", "/plans/users/{user_id}/subscription/renew-link"): "plans.users.subscription.renew_link",
    ("POST", "/my/subscription/reset-link"): "my_subscription.reset_link",
    ("POST", "/my/subscription/renew-link"): "my_subscription.renew_link",
    ("POST", "/clash/templates"): "clash.templates.create",
    ("PATCH", "/clash/templates/{template_id}"): "clash.templates.update",
    ("DELETE", "/clash/templates/{template_id}"): "clash.templates.delete",
    ("POST", "/clash/subscriptions"): "clash.subscriptions.create",
    ("PATCH", "/clash/subscriptions/{subscription_id}"): "clash.subscriptions.update",
    ("DELETE", "/clash/subscriptions/{subscription_id}"): "clash.subscriptions.delete",
    ("POST", "/clash/subscriptions/{subscription_id}/refresh"): "clash.subscriptions.refresh",
    ("POST", "/clash/subscriptions/{subscription_id}/reset-link"): "clash.subscriptions.reset_link",
}


def add_log(
    db: AsyncSession,
    *,
    action: str,
    resource: str,
    actor_name: str,
    actor_id: str | None = None,
    target_id: str | None = None,
    source_ip: str | None = None,
    status: str = "pending",
    http_status: int | None = None,
    details: dict | None = None,
) -> Log:
    """在调用方事务中登记一条审计记录。"""
    row = Log(
        id=new_id(),
        actor_id=actor_id,
        actor_name=actor_name,
        action=action,
        resource=resource,
        target_id=target_id,
        source_ip=source_ip,
        status=status,
        http_status=http_status,
        details=details or {},
    )
    db.add(row)
    return row


async def record_intent(db: Database, **fields) -> str:
    """独立事务保存操作意图（pending），返回审计记录 ID。"""
    async with db.session(write=True) as session:
        return add_log(session, **fields).id


async def complete(db: Database, log_id, status, code, *, actor=None):
    try:
        async with db.session(write=True) as session:
            row = await session.get(Log, log_id)
            if row:
                # A background worker may finish before the accepted HTTP response is sent.
                if status != "pending" or row.status == "pending":
                    row.status = status
                row.http_status = code
                if actor is not None:
                    row.actor_id, row.actor_name = actor["id"], actor["username"]
    except Exception:  # noqa: BLE001 - 失败保留意图
        logger.error("审计结果写入失败：{}", log_id)
