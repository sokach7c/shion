"""Public Xray service facade and shared state lifecycle.

Domain implementations live in private modules. Cross-domain operations resolve
through this facade when called, retaining the existing integration/patch boundary
without circular top-level imports.
"""

from __future__ import annotations

import asyncio
import json
from functools import partial
from typing import TYPE_CHECKING, TypeGuard

import app.services.fleet.clients as _clients_service
import app.services.system.geodata as _geodata_service
import app.services.xray.policies as authorization_service
from app.common.errors import Conflict
from app.core.database import Database
from app.core.diagnostics import FailureThrottler
from app.services.fleet.clients import ClientState
from app.services.fleet.maintenance import client_task, maintenance_busy
from app.services.fleet.transport import TransportState
from app.services.system.tasks import TaskState
from app.services.xray._commands import (
    _await_command,
    _managed_once,
    command_response,
    control,
    force_authorization_sync,
    logs,
    request_control,
    send_managed,
    settle_control,
)
from app.services.xray._observations import (
    PRESERVED_REPORT_KEYS,
    REPORT_PERSIST_SECONDS,
    RUNTIME_ERRORS,
    VOLATILE_REPORT_KEYS,
    _observed_publication,
    _persist_due,
    _stable_report,
    get_state,
    observe,
    preserved_report,
)
from app.services.xray._synchronization import (
    FALLBACK_SYNC_SECONDS,
    GEODATA_RESEND_SECONDS,
    _geodata_due,
    current_authorization,
    exchange,
    fallback_due,
    notification_in_session,
    notify_pending,
    notify_publication,
    notify_published,
    pull_publication,
    sync,
    sync_route_targets,
)
from app.services.xray._versions import (
    get_detail,
    history,
    publish,
    redact,
    save,
    save_in_session,
    validate,
    wire_config,
)
from app.services.xray.external_nodes import NodeState
from app.services.xray.geodata import register
from app.services.xray.policies import AuthorizationState
from app.services.xray.resources import ResourceState

if TYPE_CHECKING:
    from app.models import XrayPublication

# Historical dependency aliases remain available to callers and offline tests.
__all__ = [
    "XrayState",
    "settle_control",
    "lock",
    "resumable_publication",
    "busy",
    "get_state",
    "save",
    "save_in_session",
    "publish",
    "history",
    "get_detail",
    "validate",
    "observe",
    "preserved_report",
    "_stable_report",
    "_observed_publication",
    "_persist_due",
    "_geodata_due",
    "current_authorization",
    "fallback_due",
    "sync",
    "notification_in_session",
    "notify_publication",
    "notify_published",
    "notify_pending",
    "sync_route_targets",
    "pull_publication",
    "command_response",
    "exchange",
    "force_authorization_sync",
    "logs",
    "request_control",
    "control",
    "send_managed",
    "_managed_once",
    "_await_command",
    "redact",
    "wire_config",
    "authorization_failed",
    "authorization_recovered",
    "sync_failed",
    "disconnected",
    "deleted",
    "RUNTIME_ERRORS",
    "PRESERVED_REPORT_KEYS",
    "VOLATILE_REPORT_KEYS",
    "REPORT_PERSIST_SECONDS",
    "GEODATA_RESEND_SECONDS",
    "FALLBACK_SYNC_SECONDS",
    "json",
    "_geodata_service",
    "authorization_service",
]


class XrayState:
    def __init__(
        self,
        db: Database,
        clients: ClientState,
        transport: TransportState,
        tasks: TaskState,
        authorization: AuthorizationState,
        external_nodes: NodeState,
    ):
        self.db, self.clients, self.transport, self.tasks, self.authorization = (
            db,
            clients,
            transport,
            tasks,
            authorization,
        )
        self.resources = ResourceState(db, clients, external_nodes)
        self.observed = {}
        self.commands = {}
        self.scan_lock = asyncio.Lock()
        self.failures = FailureThrottler()
        self.sync_success = {}
        self.manual_syncs = set()
        self.fallback_sync_at: dict[str, float] = {}
        # 客户端 → (发布 ID, 最近落库时间)，用于限制易变运行报告的写入频率。
        self.persisted_reports: dict[str, tuple[str, float]] = {}
        # 客户端 → (GEO 配置摘要, 下发时间, WS 连接标识)，配置未变时不在每轮同步重复下发。
        self.geodata_sent: dict[str, tuple[str, float, int | None]] = {}
        tasks.register(
            "xray.control",
            partial(control, self),
            label="Xray 操作与授权同步",
            timeout=90,
            confirmed=lambda payload, result: payload.get("action") != "sync" or result.get("confirmed") is True,
            **client_task(settle=settle_control),
        )

        register(self)
        transport.route("xray/sync", partial(exchange, self))
        _clients_service.on_disconnect(clients, partial(disconnected, self))
        _clients_service.on_delete(clients, partial(deleted, self))


def lock(state: XrayState, cid):
    return _clients_service.operation_lock(state.clients, cid)


def resumable_publication(publication: XrayPublication | None) -> TypeGuard[XrayPublication]:
    return bool(
        publication
        and not publication.report.get("delivery_retired")
        and (
            publication.status in {"pending", "applying", "unknown", "applied", "cached"}
            or publication.status == "failed"
            and publication.report.get("offline_protection") is True
        )
    )


async def busy(db, cid, *, allow_sync_task=False):
    return await maintenance_busy(db, cid, exclude=("xray.control",) if allow_sync_task else ())


def authorization_failed(state: XrayState, cid, source, stage, exc):
    state.failures.failed((cid, source), stage, exc)


def authorization_recovered(state: XrayState, cid, source):
    state.failures.recovered((cid, source))


def sync_failed(state: XrayState, cid, pid, stage, exc):
    state.failures.failed((cid, "sync"), stage, exc)


async def disconnected(state: XrayState, cid):
    state.observed.pop(cid, None)
    state.sync_success.pop(cid, None)
    state.geodata_sent.pop(cid, None)
    command = state.commands.pop(cid, None)
    if command and not command["future"].done():
        command["future"].set_exception(Conflict("连接已断开，操作结果需核对", code="agent_unconfirmed"))


async def deleted(state: XrayState, cid):
    await disconnected(state, cid)
    state.persisted_reports.pop(cid, None)
    state.fallback_sync_at.pop(cid, None)
    state.manual_syncs.discard(cid)
    for key in tuple(state.failures.entries):
        if key[0] == cid:
            state.failures.entries.pop(key, None)
