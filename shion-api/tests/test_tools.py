"""Tests for extensible shell tool registry, validation, remote execution, polling, and cancellation."""

from __future__ import annotations

import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from support import SQLiteCase

from app.common.errors import Conflict, Invalid, NotFound
from app.models import Client, ClientRuntime, ClientToolExecution
from app.models.base import utc_now
from app.schemas.tools import ToolRunRequest
from app.services.fleet import tools as tools_service
from app.services.fleet.clients import ClientState
from app.services.fleet.tool_registry import ToolRegistry
from app.services.fleet.tools import ToolState
from app.services.system.geodata import GeoDataState
from app.services.system.tasks import TaskState


class ToolRegistryAndServiceTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.tasks = TaskState(self.db)
        self.addAsyncCleanup(self.tasks.close)
        self.geodata = GeoDataState(self.db, self.tasks)
        self.clients = ClientState(self.db, self.geodata)
        self.xray = SimpleNamespace()
        self.tools = ToolState(self.db, self.clients, self.xray)  # type: ignore[arg-type]
        self.clients.seen["1"] = time.monotonic()

        async with self.db.session(write=True) as session:
            session.add(
                Client(
                    id="1",
                    name="tokyo-01",
                    enabled=True,
                    token_hash="a" * 64,
                    token_ciphertext="enc",
                    runtime=ClientRuntime(id="1", last_seen_at=utc_now()),
                )
            )

    def test_builtin_catalog_validates_action_parameters(self):
        catalog = tools_service.list_catalog(self.tools)["items"]
        ids = [item["id"] for item in catalog]
        self.assertTrue({"bbr", "swap", "net_diag", "sys_cleanup", "time_sync"}.issubset(ids))
        for item in catalog:
            self.assertTrue(item["actions"])
            for act in item["actions"]:
                self.assertEqual(len(act["script_sha256"]), 64)
                self.assertTrue(act["script_preview"].startswith("#!/bin/sh"))

        registry = ToolRegistry()
        bbr = registry.get("bbr")
        enable_action, _ = registry.get_action(bbr, "enable")
        norm, env = registry.validate_params(enable_action, {"profile": "bbr_only"})
        self.assertEqual(norm, {"profile": "bbr_only"})
        self.assertEqual(env, {"SHION_ACTION": "enable", "SHION_PARAM_PROFILE": "bbr_only"})

        with self.assertRaises(Invalid):
            registry.validate_params(enable_action, {"profile": "invalid"})
        with self.assertRaises(Invalid):
            registry.validate_params(enable_action, {"extra": "1"})

        net_diag = registry.get("net_diag")
        run_action, _ = registry.get_action(net_diag, "run")
        with self.assertRaises(Invalid):
            registry.validate_params(run_action, {"target": "example.com; rm -rf /"})

    async def test_run_poll_incremental_logs_cancel_and_client_delete_cleanup(self):
        with patch(
            "app.services.fleet.tools.xray_service.send_managed",
            AsyncMock(return_value={"status": "running", "output": "step 1\n", "duration_ms": 5}),
        ):
            started = await tools_service.run_tool(
                self.tools,
                "1",
                "bbr",
                ToolRunRequest(action="enable", params={"profile": "bbr_tuned"}),
                actor="admin",
            )
        self.assertEqual(started["status"], "running")
        self.assertEqual(started["output"], "step 1\n")
        exec_id = started["id"]

        # Poll returns incremental delta and transitions to succeeded.
        poll_reply = {
            "status": "succeeded",
            "exit_code": 0,
            "output": "step 2\n",
            "duration_ms": 180,
            "result": {"summary": "已开启", "tone": "ok", "facts": [], "notes": []},
        }
        with patch("app.services.fleet.tools.xray_service.send_managed", AsyncMock(return_value=poll_reply)):
            polled = await tools_service.get_execution(self.tools, "1", exec_id, log_offset=started["next_offset"])
        self.assertEqual(polled["status"], "succeeded")
        self.assertEqual(polled["output"], "step 2\n")
        self.assertEqual(polled["exit_code"], 0)
        self.assertIsNotNone(polled["finished_at"])

        # Reading with log_offset=0 returns full persisted log without hitting Agent again.
        with patch("app.services.fleet.tools.xray_service.send_managed", AsyncMock()) as send:
            full = await tools_service.get_execution(self.tools, "1", exec_id, log_offset=0)
            send.assert_not_awaited()
        self.assertEqual(full["output"], "step 1\nstep 2\n")

        # Cancel flow on a running execution.
        with patch(
            "app.services.fleet.tools.xray_service.send_managed",
            AsyncMock(return_value={"status": "running", "output": "pinging...\n"}),
        ):
            diag = await tools_service.run_tool(
                self.tools, "1", "net_diag", ToolRunRequest(action="run", params={"target": "1.1.1.1"}), actor="admin"
            )
        with patch(
            "app.services.fleet.tools.xray_service.send_managed",
            AsyncMock(
                return_value={"status": "cancelled", "exit_code": -1, "output": "pinging...\n", "error": "执行已取消"}
            ),
        ):
            cancelled = await tools_service.cancel_execution(self.tools, "1", diag["id"])
        self.assertEqual(cancelled["status"], "cancelled")

        listed = await tools_service.list_executions(self.tools, "1")
        self.assertEqual(len(listed["items"]), 2)

        # Disabled tools on Agent returns clear Conflict.
        with patch(
            "app.services.fleet.tools.xray_service.send_managed",
            AsyncMock(return_value={"status": "failed", "error_code": "tools_disabled"}),
        ):
            with self.assertRaises(Conflict):
                await tools_service.run_tool(
                    self.tools, "1", "net_diag", ToolRunRequest(action="run", params={}), actor="admin"
                )

        # Deleting client cleans up executions via registered hook.
        async with self.db.session(write=True) as session:
            await tools_service.delete_client_records(session, "1")
        async with self.db.session() as session:
            self.assertIsNone(await session.get(ClientToolExecution, exec_id))

        with self.assertRaises(NotFound):
            await tools_service.get_execution(self.tools, "1", exec_id)
