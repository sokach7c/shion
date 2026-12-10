"""Periodic jobs wait, run serially, survive failures and finish cancellation before shutdown."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

from app.services.system.scheduler import SchedulerState


class SchedulerTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.state = SchedulerState(Mock(), Mock())
        self.addAsyncCleanup(self.state.close)

    async def test_default_interval_and_explicit_first_run(self):
        started = asyncio.get_running_loop().time()
        first_run = datetime.now(UTC) + timedelta(seconds=0.05)
        default_called, explicit_called = asyncio.Event(), asyncio.Event()

        async def default_job():
            self.assertGreaterEqual(asyncio.get_running_loop().time() - started, 0.02)
            default_called.set()

        async def explicit_job():
            self.assertGreaterEqual(datetime.now(UTC), first_run)
            explicit_called.set()

        self.state.every(default_job, 0.02, "default")
        self.state.every(explicit_job, 3600, "explicit", first_run)
        self.state.start()
        async with asyncio.timeout(1):
            await default_called.wait()
            await explicit_called.wait()
        self.assertEqual(set(self.state.jobs), {"default", "explicit", "scan"})
        self.assertTrue(self.state.running)

    async def test_slow_job_never_overlaps_or_catches_up(self):
        entered, release, repeated = asyncio.Event(), asyncio.Event(), asyncio.Event()
        calls = 0
        finished_at = 0.0

        async def job():
            nonlocal calls, finished_at
            calls += 1
            if calls == 1:
                entered.set()
                await release.wait()
                finished_at = asyncio.get_running_loop().time()
            else:
                self.assertGreaterEqual(asyncio.get_running_loop().time() - finished_at, 0.01)
                repeated.set()

        self.state.every(job, 0.01, "slow", datetime.now(UTC))
        self.state.start()
        async with asyncio.timeout(1):
            await entered.wait()
            await asyncio.sleep(0.04)
            self.assertEqual(calls, 1)
            release.set()
            await repeated.wait()

    async def test_exception_is_logged_and_next_iteration_runs(self):
        recovered = asyncio.Event()
        calls = 0

        async def job():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise RuntimeError("failure")
            recovered.set()

        self.state.every(job, 0.01, "failing", datetime.now(UTC))
        with patch("app.services.system.scheduler.logger") as logger:
            self.state.start()
            async with asyncio.timeout(1):
                await recovered.wait()
            await self.state.close()
            logger.opt.assert_called_once_with(exception=True)
            logger.opt.return_value.error.assert_called_once_with(
                "周期作业执行失败：作业={}，异常={}", "failing", "RuntimeError"
            )
        self.assertGreaterEqual(calls, 2)

    async def test_close_cancels_waiting_and_running_jobs_and_awaits_cleanup(self):
        entered, cleaned = asyncio.Event(), asyncio.Event()
        waiting = AsyncMock()

        async def job():
            try:
                entered.set()
                await asyncio.Event().wait()
            finally:
                await asyncio.sleep(0)
                cleaned.set()

        self.state.every(job, 3600, "running", datetime.now(UTC))
        self.state.every(waiting, 3600, "waiting")
        with patch("app.services.system.scheduler.logger") as logger:
            self.state.start()
            async with asyncio.timeout(1):
                await entered.wait()
                await self.state.close()
            logger.opt.assert_not_called()
        self.assertTrue(cleaned.is_set())
        self.assertFalse(self.state.running)
        waiting.assert_not_awaited()
