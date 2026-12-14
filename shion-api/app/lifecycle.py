"""Single-process resource ownership, explicit domain hooks and orderly shutdown."""

import asyncio
from contextlib import AsyncExitStack
from dataclasses import dataclass
from functools import partial

from app.core.database import Database
from app.core.listener import ListenerState
from app.schemas.config import AppConfig
from app.services.certificates import service as certificate_service
from app.services.certificates.service import CertificateState
from app.services.clash import service as clash_service
from app.services.clash.service import ClashState
from app.services.fleet import fake_sites as fake_site_service
from app.services.fleet import master_migration, releases
from app.services.fleet.clients import ClientState
from app.services.fleet.config_sync import synchronize
from app.services.fleet.fake_sites import FakeSiteState
from app.services.fleet.master_migration import MigrationState
from app.services.fleet.releases import ReleaseState
from app.services.fleet.tools import ToolState
from app.services.fleet.transport import TransportState
from app.services.fleet.upgrades import UpgradeState
from app.services.identity import auth as auth_service
from app.services.identity import turnstile
from app.services.identity.auth import AuthState
from app.services.identity.security import SecurityState
from app.services.observability import alerts as alerts_service
from app.services.observability import metrics as metrics_service
from app.services.observability.alerts import AlertState
from app.services.observability.metrics import MetricsState
from app.services.plans.authorization import PlansAuthorizationProvider
from app.services.plans.service import PlanResources
from app.services.subscription.personal import SubscriptionResources
from app.services.subscription.short_links import require_origin as link_origin
from app.services.system import access, history, initialization, notifications, setup
from app.services.system import backups as backup_service
from app.services.system import geodata as geodata_service
from app.services.system.access import AccessState
from app.services.system.backups import BackupState
from app.services.system.geodata import GeoDataState
from app.services.system.history import HistoryState
from app.services.system.notifications import NotificationState
from app.services.system.scheduler import SchedulerState, ensure_schedule
from app.services.system.storage import StorageState
from app.services.system.tasks import TaskState
from app.services.xray import warp as warp_service
from app.services.xray.external_nodes import NodeState
from app.services.xray.policies import AuthorizationState
from app.services.xray.references import protect_client_removal
from app.services.xray.service import XrayState
from app.services.xray.warp import WarpState


@dataclass
class RuntimeState:
    database: Database
    listener: ListenerState
    tasks: TaskState
    scheduler: SchedulerState
    security: SecurityState
    auth: AuthState
    access: AccessState
    storage: StorageState
    notifications: NotificationState
    history: HistoryState
    geodata: GeoDataState
    clients: ClientState
    transport: TransportState
    external_nodes: NodeState
    releases: ReleaseState
    upgrades: UpgradeState
    xray: XrayState
    migration: MigrationState
    bootstrap_slots: asyncio.Semaphore
    metrics: MetricsState
    alerts: AlertState
    certificates: CertificateState
    fake_sites: FakeSiteState
    warp: WarpState
    tools: ToolState
    backups: BackupState
    plans: PlanResources
    subscription: SubscriptionResources
    clash: ClashState
    setup_lock: asyncio.Lock


def build_resources(config: AppConfig, database: Database, *, configured_secret_key: str | None = None) -> RuntimeState:
    tasks = TaskState(database)
    security = SecurityState(database)
    listener = ListenerState(config)
    scheduler = SchedulerState(database, tasks)
    storage = StorageState(database)
    geodata = GeoDataState(database, tasks)
    clients = ClientState(database, geodata)
    clients.removal_guards.append(protect_client_removal)
    transport = TransportState(clients)
    nodes = NodeState(database)
    release = ReleaseState(database, storage, tasks)
    plans = PlanResources(database, clients)
    xray = XrayState(
        database,
        clients,
        transport,
        tasks,
        AuthorizationState(database, provider=PlansAuthorizationProvider(plans)),
        nodes,
    )
    metrics = MetricsState(database, transport)
    notifier = NotificationState(database, tasks)
    alerts = AlertState(database, clients, notifier)
    certificates = CertificateState(database, clients, tasks, xray, listener)
    sites = FakeSiteState(database, clients, tasks, xray, certificates, base_path=config.server.base_path)
    certificates.fake_sites = sites
    subscription = SubscriptionResources(
        database,
        plans,
        clients,
    )
    clash = ClashState(
        database,
        tasks,
        my_inbounds_provider=subscription,
        origin_provider=partial(link_origin, database),
        agent_call=transport.call,
    )
    return RuntimeState(
        database,
        listener,
        tasks,
        scheduler,
        security,
        AuthState(config.auth, database, security, tasks),
        AccessState(database, listener, certificates),
        storage,
        notifier,
        HistoryState(database),
        geodata,
        clients,
        transport,
        nodes,
        release,
        UpgradeState(database, clients, transport, storage, release, tasks),
        xray,
        MigrationState(database, clients, transport, tasks, xray, base_path=config.server.base_path),
        asyncio.Semaphore(8),
        metrics,
        alerts,
        certificates,
        sites,
        WarpState(database, clients, tasks, xray),
        ToolState(database, clients, xray),
        BackupState(
            database,
            config,
            tasks,
            sites.repo_lock,
            configured_secret_key=configured_secret_key or config.auth.secret_key,
        ),
        plans,
        subscription,
        clash,
        asyncio.Lock(),
    )


async def start_resources(state: RuntimeState) -> bool:
    await initialization.initialize(state.database, port=state.listener.config.server.port)
    await turnstile.initialize(state.database)
    await state.security.initialize()
    await auth_service.initialize(state.auth)
    initialized = await auth_service.is_initialized(state.database)
    setup.prepare_token(state.database.data_dir, initialized)
    await access.restore(state.access)
    await state.tasks.recover()
    await certificate_service.recover(state.certificates)
    await certificate_service.initialize(state.certificates)
    await fake_site_service.recover(state.fake_sites)
    await warp_service.recover(state.warp)
    await notifications.recover(state.notifications)
    await geodata_service.initialize(state.geodata)
    await releases.initialize(state.releases)
    await metrics_service.initialize(state.metrics)
    await clash_service.start(state.clash)
    await ensure_schedule(state.database, "sessions.cleanup", "清理过期会话", "sessions.cleanup", 3600)
    state.scheduler.every(partial(synchronize, state.xray), 10, "clients.sync")
    state.scheduler.every(partial(master_migration.scan, state.migration), 15, "agent.migration")
    state.scheduler.every(partial(history.clean, state.history), 60, "history.cleanup")

    async def maintain_metrics():
        state.tasks.track(asyncio.current_task())
        await metrics_service.maintain(state.metrics)

    async def evaluate_alerts():
        state.tasks.track(asyncio.current_task())
        await alerts_service.scan(state.alerts)

    async def reconcile_operations():
        state.tasks.track(asyncio.current_task())
        await certificate_service.reconcile_pending(state.certificates)
        await fake_site_service.reconcile_pending(state.fake_sites)

    state.scheduler.every(reconcile_operations, 60, "operations.reconcile")
    state.scheduler.every(maintain_metrics, 15, "monitoring.maintenance")
    state.scheduler.every(evaluate_alerts, 15, "alerts.evaluate")
    await state.transport.start()
    state.scheduler.start()
    return initialized


async def close_resources(state: RuntimeState) -> None:
    state.listener.closing = True

    async def stop_releases():
        state.metrics.closing = True
        if state.releases.task:
            state.releases.task.cancel()
            await asyncio.gather(state.releases.task, return_exceptions=True)

    async with AsyncExitStack() as stack:
        stack.push_async_callback(metrics_service.close, state.metrics)
        stack.push_async_callback(clash_service.stop, state.clash)
        stack.push_async_callback(backup_service.close, state.backups)
        stack.push_async_callback(state.transport.stop)
        stack.push_async_callback(state.tasks.close)
        stack.push_async_callback(stop_releases)
        stack.push_async_callback(state.scheduler.close)
        await state.listener.close()
