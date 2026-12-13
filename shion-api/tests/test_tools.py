"""Tests for extensible shell tool registry, validation, remote execution, polling, and cancellation."""

from __future__ import annotations

import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from support import SQLiteCase

from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps
from app.api.v1 import tools as tools_api
from app.common.errors import AgentResponseError, Conflict, Invalid, NotFound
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
            session.add(
                Client(
                    id="2",
                    name="offline-02",
                    enabled=True,
                    token_hash="b" * 64,
                    token_ciphertext="enc",
                    runtime=ClientRuntime(id="2", last_seen_at=None),
                )
            )

    def test_builtin_catalog_loads_all_five_tools_and_validates_params(self):
        catalog = tools_service.list_catalog(self.tools)["items"]
        ids = [item["id"] for item in catalog]
        self.assertEqual(ids, ["bbr", "swap", "net_diag", "sys_cleanup", "time_sync"])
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

    async def test_inspect_online_offline_and_legacy_agent(self):
        offline = await tools_service.inspect_tool(self.tools, "2", "bbr")
        self.assertFalse(offline["online"])
        self.assertEqual(offline["status"], "offline")

        agent_reply = {
            "tool_id": "bbr",
            "status": "succeeded",
            "exit_code": 0,
            "output": "Kernel: 6.8.0\n",
            "truncated": False,
            "duration_ms": 42,
            "result": {
                "summary": "已开启",
                "tone": "ok",
                "facts": [{"label": "拥塞控制", "value": "bbr"}],
                "notes": [],
            },
        }
        with patch("app.services.fleet.tools.xray_service.send_managed", AsyncMock(return_value=agent_reply)) as send:
            res = await tools_service.inspect_tool(self.tools, "1", "bbr")
            self.assertTrue(res["online"])
            self.assertTrue(res["supported_by_agent"])
            self.assertEqual(res["result"]["summary"], "已开启")
            assert send.await_args is not None
            sent = send.await_args.args[2]
            self.assertEqual(sent["kind"], "tool")
            self.assertEqual(sent["payload"]["action"], "inspect")
            self.assertEqual(sent["payload"]["tool_id"], "bbr")

        with patch(
            "app.services.fleet.tools.xray_service.send_managed",
            AsyncMock(side_effect=AgentResponseError(404, "Unknown operation kind")),
        ):
            legacy = await tools_service.inspect_tool(self.tools, "1", "bbr")
            self.assertTrue(legacy["online"])
            self.assertFalse(legacy["supported_by_agent"])
            self.assertEqual(legacy["error_code"], "agent_upgrade_required")

    async def test_lost_start_receipt_preserves_identity_for_status_and_cancel(self):
        async def lost(state, client_id, payload, **kwargs):
            listing = await tools_service.list_executions(state, client_id)
            self.assertEqual(listing["items"][0]["id"], payload["id"])
            raise TimeoutError

        with patch.object(tools_service, "_call_agent", side_effect=lost):
            started = await tools_service.run_tool(
                self.tools, "1", "bbr", ToolRunRequest(action="enable", params={"profile": "bbr_tuned"})
            )
        self.assertEqual(started["status"], "unknown")
        with patch.object(
            tools_service, "_call_agent", side_effect=[{"status": "running"}, {"status": "cancelled"}]
        ) as send:
            await tools_service.get_execution(self.tools, "1", started["id"])
            cancelled = await tools_service.cancel_execution(self.tools, "1", started["id"])
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertEqual([call.args[2]["id"] for call in send.await_args_list], [started["id"]] * 2)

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

        # Offline client rejected.
        with self.assertRaises(Conflict):
            await tools_service.run_tool(
                self.tools, "2", "bbr", ToolRunRequest(action="enable", params={}), actor="admin"
            )

        # Deleting client cleans up executions via registered hook.
        async with self.db.session(write=True) as session:
            await tools_service.delete_client_records(session, "1")
        async with self.db.session() as session:
            self.assertIsNone(await session.get(ClientToolExecution, exec_id))

        with self.assertRaises(NotFound):
            await tools_service.get_execution(self.tools, "1", exec_id)

    async def test_http_routes_and_audit_binding(self):
        app = FastAPI()
        app.state.resources = SimpleNamespace(database=self.db, tools=self.tools)
        register_exception_handlers(app)
        app.include_router(tools_api.router, prefix="/api/v1")
        app.dependency_overrides[deps.require_admin] = lambda: {"sub": "1", "username": "admin", "role": "admin"}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://shion.example") as http:
            resp = await http.get("/api/v1/tools")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(len(resp.json()["data"]["items"]), 5)

            with (
                patch("app.api.audit.record_intent", AsyncMock(return_value="99")) as intent,
                patch("app.api.audit.complete", AsyncMock()),
                patch(
                    "app.services.fleet.tools.xray_service.send_managed",
                    AsyncMock(return_value={"status": "running", "output": ""}),
                ),
            ):
                run_resp = await http.post(
                    "/api/v1/clients/1/tools/bbr/run",
                    json={"action": "enable", "params": {"profile": "bbr_tuned"}},
                )
            self.assertEqual(run_resp.status_code, 200)
            self.assertEqual(intent.call_args.kwargs["action"], "clients.tools.run")
