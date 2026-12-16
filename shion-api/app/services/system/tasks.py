"""持久化后台任务：登记处理器、创建并执行任务记录；单进程运行。

各业务服务在构造时通过 `TaskState.register` 登记自己的任务类型及领域钩子（锁范围、登记前校验、
登记后关联、结束时的默认文案与未知结果判定）；执行器本身只维护通用流程，不依赖具体业务模型。
任务未成功结束时通知已订阅的监听器（如通知服务）。
"""

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from loguru import logger
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import AgentResponseError, Conflict, Invalid, NotFound, ServiceError, Unauthorized, Unavailable
from app.core.database import Database
from app.core.safe_fetch import FetchError
from app.models import Log, Schedule, Task, User
from app.models.base import utc_now
from app.models.storage_types import utc_timestamp

ACTIVE = ("pending", "running")


def cancelable(row: Task) -> bool:
    return row.status == "pending" or (
        row.status == "running" and row.kind == "xray.control" and row.payload.get("action") == "sync"
    )


def record(row) -> dict[str, Any]:
    return {c.name: getattr(row, c.name) for c in row.__table__.columns}


def later(seconds: int) -> str:
    return utc_timestamp(datetime.now(UTC) + timedelta(seconds=seconds))


def unfinished_message(task_id, kind, label, status, code, detail):
    state = "中断" if status == "interrupted" else "失败"
    return (
        f"后台任务{state}：{label}"[:200],
        f"任务 ID：{task_id}\n类型：{kind}\n状态：{state}\n错误码：{code or 'unknown'}\n"
        f"原因：{detail or '执行结果待确认，请检查任务记录'}\n请核对任务记录及实际结果；不会自动重试。",
    )


class TaskFailure(Exception):
    """处理器提供的安全、固定失败原因；不能传入外部响应或原始异常正文。"""

    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code
        self.detail = detail


def failure_detail(exc: Exception) -> tuple[str, str]:
    """只从异常类型和受控状态码生成可公开的原因。"""
    if isinstance(exc, AgentResponseError):
        return "agent_response_error", f"Agent 返回错误（HTTP {exc.status}），请核对远端状态与日志"
    if isinstance(exc, ConnectionError):
        return "agent_connection_error", "Agent 连接中断或不可达，请检查客户端在线状态与网络"
    if isinstance(exc, TaskFailure):
        return exc.code, exc.detail
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        return "upstream_http_error", f"远端服务返回 HTTP {status}，请核对服务状态和请求配置"
    if isinstance(exc, httpx.TimeoutException):
        return "upstream_timeout", "连接远端服务或等待响应超时，请检查网络和远端服务状态"
    if isinstance(exc, httpx.RequestError):
        return "upstream_connection_error", "无法完成远端请求，请检查网络、地址和证书"
    if isinstance(exc, PermissionError):
        return "filesystem_permission_error", "文件或目录权限不足，请检查运行目录权限"
    if isinstance(exc, FileNotFoundError):
        return "required_file_missing", "所需文件或程序不存在，请检查安装和路径"
    if isinstance(exc, OSError):
        return "filesystem_error", "文件或系统操作失败，请检查目录、磁盘空间和权限"
    if isinstance(exc, SQLAlchemyError):
        return "database_error", "数据库读写失败，请检查数据库连接和表结构"
    if isinstance(exc, ServiceError):
        return exc.code or "business_precondition_failed", exc.detail
    if isinstance(exc, FetchError):
        return exc.code, exc.safe_detail
    if isinstance(exc, (ValueError, TypeError, KeyError)):
        return "invalid_task_data", f"任务数据或远端返回内容无效（{type(exc).__name__}），请核对配置和远端版本"
    return "unexpected_task_error", f"任务处理发生 {type(exc).__name__}，请按任务 ID 查看日志中的调用位置"


@dataclass(frozen=True)
class TaskHandler:
    """任务处理器及领域钩子；钩子均在任务登记或结束的同一写事务内执行。"""

    run: Callable[[dict], Awaitable[dict]]
    label: str
    retryable: bool = False
    timeout: int = 300
    # A per-kind limit opts this handler into a dedicated pool.
    concurrency: int | None = None
    # 按任务内容计算执行上限（秒），参数为 (session, payload)；在开始执行前的只读会话内调用，缺省使用 timeout。
    deadline: Callable[[Any, dict], Awaitable[int]] | None = None
    # 锁范围：同一 kind 内按返回值互斥；默认整类任务互斥。
    scope: Callable[[dict], str] | None = None
    # 登记前校验（关联资源、跨任务互斥），参数为 (session, payload)。
    check: Callable[[Any, dict], Awaitable[None]] | None = None
    # 登记后关联业务记录，参数为 (session, task)。
    attach: Callable[[Any, Task], Awaitable[None]] | None = None
    started: Callable[[Any, Task], Awaitable[None]] | None = None
    # 结束时补充默认文案并返回结果是否未知，参数为 (session, task, status, explicit_message)。
    settle: Callable[[Any, Task, str, bool], Awaitable[bool]] | None = None
    # 业务结果是否算作成功（默认处理器正常返回即成功），参数为 (payload, result)。
    confirmed: Callable[[dict, dict], bool] | None = None
    # 执行超时时写入任务结果的固定内容。
    timeout_result: dict | None = None


# 任务 ID、任务类型、标题、正文
UnfinishedListener = Callable[[str, str, str, str], Awaitable[None]]


class TaskState:
    def __init__(self, db: Database):
        self.db = db
        self.slot_owners: set[tuple[asyncio.Task, asyncio.Semaphore]] = set()
        self.active: set[asyncio.Task] = set()
        self.slots = asyncio.Semaphore(4)
        self.pools: dict[str, asyncio.Semaphore] = {}
        self.closing = False
        self.handlers: dict[str, TaskHandler] = {}
        self.listeners: list[UnfinishedListener] = []
        self.launched: set[str] = set()
        self.running_tasks: dict[str, asyncio.Task] = {}

    def register(self, kind: str, run: Callable[[dict], Awaitable[dict]], *, label: str | None = None, **options):
        if kind in self.handlers:
            raise RuntimeError(f"任务处理器重复登记：{kind}")
        handler = TaskHandler(run, label or kind, **options)
        if handler.concurrency is not None:
            if handler.concurrency < 1:
                raise ValueError("任务并发数必须为正数")
            self.pools[kind] = asyncio.Semaphore(handler.concurrency)
        self.handlers[kind] = handler

    def label(self, kind: str) -> str:
        handler = self.handlers.get(kind)
        return handler.label if handler else kind

    def lock_key(self, kind: str, payload: dict) -> str:
        handler = self.handlers[kind]
        return f"{kind}:{handler.scope(payload) if handler.scope else ''}"

    def on_unfinished(self, listener: UnfinishedListener):
        """订阅未成功结束（失败、中断）的任务。"""
        self.listeners.append(listener)

    async def report_unfinished(self, task_id, kind, status, code, detail):
        title, body = unfinished_message(task_id, kind, self.label(kind), status, code, detail)
        for listener in self.listeners:
            try:
                await listener(task_id, kind, title, body)
            except Exception as exc:  # noqa: BLE001 - 通知失败不影响任务结果
                logger.opt(exception=True).error(
                    "任务结果通知失败：id={}，类型={}，异常={}", task_id, kind, type(exc).__name__
                )

    def track(self, task: asyncio.Task | None):
        if task is not None and task not in self.active:
            self.active.add(task)
            task.add_done_callback(self.active.discard)

    async def recover(self):
        """进程启动：未结束任务标记中断，保留未知结果供人工核对。"""
        recovered = 0
        async with self.db.session(write=True) as session:
            for task in await session.scalars(select(Task).where(Task.status.in_(ACTIVE))):
                task.status = "interrupted"
                task.finished_at = utc_now()
                task.error_code = "process_interrupted"
                task.error_message = "进程中断，执行结果待确认"
                recovered += 1
            for log in await session.scalars(select(Log).where(Log.status == "pending")):
                log.status = "unknown"
        if recovered:
            logger.warning("启动时标记未完成任务为中断：数量={}", recovered)

    async def close(self):
        self.closing = True
        pending = list(self.active)
        if pending:
            _, unfinished = await asyncio.wait(pending, timeout=10)
            for task in unfinished:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    async def enqueue(self, kind, source, actor=None, log=None, schedule=None, parent=None, payload=None):
        cid = (payload or {}).get("client_id")
        async with self.db.session(write=True, lock_key=("default", f"client:{cid}") if cid else "default") as session:
            return await self.enqueue_in_session(
                session, kind, source, actor=actor, log=log, schedule=schedule, parent=parent, payload=payload
            )

    async def enqueue_in_session(
        self, session: AsyncSession, kind, source, actor=None, log=None, schedule=None, parent=None, payload=None
    ):
        """Register a task atomically with its domain snapshot in the caller's write transaction."""
        if self.closing:
            raise Unavailable("服务正在关闭")
        handler = self.handlers.get(kind)
        if handler is None:
            raise Invalid("任务处理器不可用")
        if source == "retry" and not handler.retryable:
            raise Conflict("此任务不支持人工重试")
        payload = payload or {}
        lock = self.lock_key(kind, payload)
        if handler.check:
            await handler.check(session, payload)
        # 所有引用在创建任务的同一写事务内校验，不依赖数据库外键。
        if actor is not None:
            user = await session.get(User, actor)
            if user is None or not user.enabled:
                raise Unauthorized("发起账号不存在或已停用")
        if log is not None and await session.get(Log, log) is None:
            raise Conflict("关联审计记录不存在")
        schedule_row = await session.get(Schedule, schedule) if schedule is not None else None
        if schedule is not None and (schedule_row is None or schedule_row.kind != kind):
            raise Conflict("关联定时配置不存在或任务类型不匹配")
        if parent is not None:
            previous = await session.get(Task, parent)
            if previous is None or previous.kind != kind:
                raise Conflict("原任务不存在或类型不匹配")
            if source == "retry" and (
                previous.status not in ("failed", "interrupted")
                or previous.schedule_id != schedule
                or previous.payload != payload
            ):
                raise Conflict("原任务状态或参数已变化，不能重试")
        if source == "retry" and parent is None:
            raise Invalid("重试必须关联原任务")
        if await session.scalar(select(Task.id).where(Task.lock_key == lock, Task.status.in_(ACTIVE))):
            raise Conflict("同一任务正在等待或执行", code="task_active")
        row = Task(
            kind=kind,
            source=source,
            actor_id=actor,
            log_id=log,
            schedule_id=schedule,
            parent_id=parent,
            lock_key=lock,
            status="pending",
            payload=payload,
            result={},
        )
        session.add(row)
        await session.flush()
        if schedule_row is not None:
            schedule_row.last_run_at = utc_now()
        if handler.attach:
            await handler.attach(session, row)
        task_id = row.id
        logger.debug("后台任务已登记：id={}，类型={}，来源={}", task_id, kind, source)
        return task_id

    def launch(self, task_id):
        if not self.closing and task_id not in self.launched:
            self.launched.add(task_id)
            task = asyncio.create_task(self.execute(task_id))
            task.add_done_callback(lambda _: self.launched.discard(task_id))
            self.track(task)
            return task
        return None

    async def cancel(self, task_id) -> dict:
        handle = None
        async with self.db.session(write=True, lock_key=f"task:{task_id}") as session:
            row = await session.get(Task, task_id)
            if row is None:
                raise NotFound("任务不存在")
            if row.status not in ACTIVE:
                raise Conflict("任务已结束，无需取消", code="task_already_finished")
            if not cancelable(row):
                raise Conflict("该任务已发送远端变更，不能直接取消，请等待结果或人工核对", code="task_not_cancelable")
            pending = row.status == "pending"
            message = "已由管理员取消排队任务" if pending else "已由管理员取消等待"
            handle = self.running_tasks.get(task_id)
            # Mark intent under the same lock as start/finish. A racing normal
            # completion must preserve the administrator's cancellation reason.
            requested = row.error_code == "cancelled_by_admin"
            row.error_code, row.error_message = "cancelled_by_admin", message
            if pending or handle is None:
                await self._finish_row(session, row, "interrupted", {}, row.error_code, message)
            await session.flush()
        if not pending and handle is not None:
            if not requested:
                handle.cancel()
            await asyncio.shield(asyncio.gather(handle, return_exceptions=True))
        async with self.db.session() as session:
            row = await session.get(Task, task_id)
            return record(row)

    async def execute(self, task_id):
        current = asyncio.current_task()
        outermost = current not in self.active
        acquired = None
        if current:
            self.active.add(current)
        try:
            # Never wait for a slot with a transaction open. Recheck status under the task lock below.
            async with self.db.session() as session:
                task_kind = await session.scalar(select(Task.kind).where(Task.id == task_id))
            if task_kind is None:
                return
            pool = self.pools.get(task_kind, self.slots)
            nested = (current, pool) in self.slot_owners
            async with nullcontext() if nested else pool:
                if current and not nested:
                    acquired = (current, pool)
                    self.slot_owners.add(acquired)
                async with self.db.session(write=True, lock_key=f"task:{task_id}") as session:
                    row = await session.get(Task, task_id)
                    if row is None or row.status != "pending":
                        return
                    if current:
                        self.running_tasks[task_id] = current
                    row.status = "running"
                    row.started_at = utc_now()
                    kind, payload = row.kind, row.payload
                    handler = self.handlers.get(kind)
                    if handler and handler.started:
                        await handler.started(session, row)
                if handler is None:
                    logger.error("后台任务处理器不存在：id={}，类型={}", task_id, kind)
                    await self.finish(
                        task_id,
                        "failed",
                        {},
                        error_code="handler_unavailable",
                        error_message="任务处理器未登记，请检查服务启动和任务类型",
                    )
                    return
                limit = handler.timeout
                if handler.deadline:
                    # 任务已标记执行中；上限计算失败只回退默认值，不能让任务停留在执行状态。
                    try:
                        async with self.db.session() as session:
                            limit = max(handler.timeout, await handler.deadline(session, payload))
                    except Exception:  # noqa: BLE001
                        logger.opt(exception=True).warning(
                            "任务执行上限计算失败，使用默认值：id={}，类型={}", task_id, kind
                        )
                logger.debug("后台任务开始：id={}，类型={}，超时={}秒", task_id, kind, limit)
                timeout_scope = asyncio.timeout(limit)
                try:
                    async with timeout_scope:
                        result = await handler.run(payload)
                    if not isinstance(result, dict):
                        raise TypeError("Task handler result must be a dictionary")
                    confirmed = handler.confirmed(payload, result) if handler.confirmed else True
                    status = "succeeded" if confirmed else "failed"
                except asyncio.CancelledError:
                    logger.warning("后台任务被取消：id={}，类型={}", task_id, kind)
                    raise
                except TimeoutError:
                    if timeout_scope.expired():
                        logger.warning("后台任务执行超时：id={}，类型={}，上限={}秒", task_id, kind, limit)
                        message = f"任务执行超过 {limit} 秒；请核对远端实际结果后决定是否重试"
                    else:
                        logger.warning("后台任务处理器报告超时：id={}，类型={}", task_id, kind)
                        message = "任务内部等待超时；请核对远端状态和连接后决定是否重试"
                    await self.finish(
                        task_id,
                        "failed",
                        dict(handler.timeout_result or {}),
                        error_code="execution_timeout",
                        error_message=message,
                        log_outcome=False,
                    )
                except Exception as exc:  # noqa: BLE001 - 错误记录禁止保存外部响应或凭据
                    code, message = failure_detail(exc)
                    if isinstance(exc, TaskFailure):
                        # 业务层已给出稳定错误码；底层若有诊断日志则不再重复打栈。
                        logger.warning("后台任务失败：id={}，类型={}，错误码={}，原因={}", task_id, kind, code, message)
                    else:
                        logger.opt(exception=True).error(
                            "后台任务执行失败：id={}，类型={}，异常={}，原因={}",
                            task_id,
                            kind,
                            type(exc).__name__,
                            message,
                        )
                    await self.finish(task_id, "failed", {}, error_code=code, error_message=message, log_outcome=False)
                else:
                    await self.finish(task_id, status, result)
        except asyncio.CancelledError:
            await self.finish(task_id, "interrupted", {})
            raise
        except Exception as exc:  # noqa: BLE001 - 保留未确认记录供重启处理
            logger.opt(exception=True).error("任务状态处理失败：id={}，异常={}", task_id, type(exc).__name__)
        finally:
            if self.running_tasks.get(task_id) is current:
                self.running_tasks.pop(task_id, None)
            if acquired:
                self.slot_owners.discard(acquired)
            if current and outermost:
                self.active.discard(current)

    async def _finish_row(self, session: AsyncSession, row, status, result, error_code, error_message):
        if row.error_code == "cancelled_by_admin":
            status, error_code, error_message = "interrupted", row.error_code, row.error_message
            result = {}
        row.status, row.result, row.finished_at = status, result, utc_now()
        if status == "succeeded":
            row.error_code, row.error_message = None, None
        else:
            row.error_code = error_code or ("interrupted" if status == "interrupted" else "execution_failed")
            row.error_message = error_message or (
                "执行中断，结果待确认" if status == "interrupted" else "执行失败，请按任务 ID 检查日志后重试"
            )
        uncertain = status == "interrupted" and row.error_code != "cancelled_by_admin"
        handler = self.handlers.get(row.kind)
        if handler and handler.settle:
            uncertain |= await handler.settle(session, row, status, error_message is not None)
        if row.log_id:
            log = await session.get(Log, row.log_id)
            if log:
                log.status = "unknown" if uncertain else status
            else:
                logger.error("任务关联审计记录缺失：task={}，log={}", row.id, row.log_id)

    async def finish(self, task_id, status, result, *, error_code=None, error_message=None, log_outcome=True):
        async with self.db.session(write=True, lock_key=f"task:{task_id}") as session:
            row = await session.get(Task, task_id)
            if row is None or row.status not in ACTIVE:
                return
            await self._finish_row(session, row, status, result, error_code, error_message)
            kind, status = row.kind, row.status
            outcome_code, outcome_message = row.error_code, row.error_message
        if status == "succeeded":
            logger.debug("后台任务完成：id={}，类型={}", task_id, kind)
        elif log_outcome:
            logger.warning(
                "后台任务结束：id={}，类型={}，状态={}，错误码={}，原因={}",
                task_id,
                kind,
                status,
                outcome_code,
                outcome_message,
            )
        else:
            logger.debug("后台任务已落库：id={}，类型={}，状态={}，错误码={}", task_id, kind, status, outcome_code)
        if status != "succeeded" and outcome_code != "cancelled_by_admin":
            await self.report_unfinished(task_id, kind, status, outcome_code, outcome_message)
