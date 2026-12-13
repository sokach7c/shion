"""单进程 asyncio 周期作业与持久化 schedules 扫描。"""

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from datetime import datetime

from loguru import logger
from sqlalchemy import select

from app.common.errors import Conflict
from app.core.database import Database
from app.models import Schedule
from app.models.base import utc_now
from app.services.system.tasks import TaskState, later


class SchedulerState:
    def __init__(self, db: Database, tasks: TaskState):
        self.db = db
        self.tasks = tasks
        self.jobs: dict[str, Callable[[], Coroutine[None, None, None]]] = {}
        self.running = False
        self._stop = asyncio.Event()
        self._workers: list[asyncio.Task] = []

    def every(self, job: Callable[[], Awaitable[object]], seconds: float, id: str, first_run: datetime | None = None):
        """每轮完成后等待一个周期；首次默认等待同样的间隔。"""
        if id in self.jobs:
            raise ValueError(f"周期作业已登记：{id}")

        async def run():
            delay = seconds if first_run is None else max(0, first_run.timestamp() - datetime.now().timestamp())
            while not self._stop.is_set():
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=delay)
                except TimeoutError:
                    pass
                else:
                    return
                try:
                    await job()
                except Exception as exc:
                    logger.opt(exception=True).error("周期作业执行失败：作业={}，异常={}", id, type(exc).__name__)
                delay = seconds

        self.jobs[id] = run
        if self.running:
            self._workers.append(asyncio.create_task(run(), name=id))

    def start(self):
        if "scan" not in self.jobs:
            self.every(self.tick, 15, "scan")
        self._stop.clear()
        self.running = True
        self._workers = [asyncio.create_task(run(), name=id) for id, run in self.jobs.items()]
        logger.debug("定时任务扫描已启动，间隔 15 秒")

    async def close(self):
        self.running = False
        self._stop.set()
        for worker in self._workers:
            worker.cancel()
        await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()

    async def tick(self):
        self.tasks.track(asyncio.current_task())
        await self.scan()

    async def scan(self):
        if self.tasks.closing:
            return
        async with self.db.session() as session:
            due = list(
                await session.scalars(
                    select(Schedule.id).where(Schedule.enabled.is_(True), Schedule.next_run_at <= utc_now())
                )
            )
        for schedule_id in due:
            try:
                async with self.db.session(write=True) as session:
                    schedule = await session.get(Schedule, schedule_id)
                    if (
                        not schedule
                        or not schedule.enabled
                        or not schedule.next_run_at
                        or schedule.next_run_at > utc_now()
                    ):
                        continue
                    try:
                        task_id = await self.tasks.enqueue_in_session(
                            session, schedule.kind, "schedule", schedule=schedule.id
                        )
                    except Conflict as error:
                        if error.code != "task_active":
                            raise
                        task_id = None
                    schedule.next_run_at = later(schedule.interval_seconds)
                if task_id:
                    self.tasks.launch(task_id)
            except Exception as error:
                logger.warning("定时任务登记失败：配置={}，异常={}", schedule_id, type(error).__name__)


async def ensure_schedule(
    db: Database,
    key: str,
    name: str,
    kind: str,
    interval_seconds: int,
    *,
    enabled: bool = True,
    first_run_seconds: int | None = None,
):
    """缺少时创建持久化定时配置；已存在则保留维护者修改的周期与开关。

    first_run_seconds 为首次执行延迟，默认一个周期；停用的配置不安排下次执行。
    """
    async with db.session(write=True) as session:
        if await session.scalar(select(Schedule.id).where(Schedule.key == key)) is None:
            delay = interval_seconds if first_run_seconds is None else first_run_seconds
            session.add(
                Schedule(
                    key=key,
                    name=name,
                    kind=kind,
                    enabled=enabled,
                    interval_seconds=interval_seconds,
                    next_run_at=later(delay) if enabled else None,
                )
            )
