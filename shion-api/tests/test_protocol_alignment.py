"""Agent protocol and UI alignment with backend routes and audit actions."""

import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI
from sqlalchemy.orm import Session
from support import MemoryCase, required_row

from app.api.v1 import clients as clients_api
from app.api.v1 import deps
from app.common.errors import Invalid
from app.models import Client
from app.schemas.clients import ClientRecord
from app.services.fleet import clients
from app.services.fleet.channel import Channel, encoded
from app.services.fleet.transport import (
    PeerState,
)
from app.services.identity.audit import ACTIONS
from app.services.xray import service as xray


class ProtocolTests(MemoryCase):
    async def test_validate_returns_same_false_for_direct_and_outbound_transports(self):
        self.clients.seen["1"] = time.monotonic()
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = "http://agent.invalid"
            session.commit()
        call = AsyncMock(return_value={"valid": False, "error": "configuration validation failed"})
        with patch.object(self.transport, "call", call):
            direct = await xray.validate(self.state, "1", 1)
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = None
            session.commit()
        with patch.object(xray, "_await_command", return_value=False):
            outbound = await xray.validate(self.state, "1", 1)
        self.assertEqual(direct, outbound)
        self.assertEqual(direct, {"ok": False, "error": "Agent 配置校验失败"})

    async def test_operation_receipts_use_top_level_path_and_flat_payload(self):
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = "http://agent.invalid"
            session.commit()
        call = AsyncMock(side_effect=[{"status": "running"}, {"status": "succeeded"}])
        payload = {"kind": "warp", "payload": {"id": "123", "action": "register"}}
        with (
            patch.object(self.transport, "call", call),
            patch("app.services.xray._commands.asyncio.sleep", new_callable=AsyncMock),
        ):
            result = await xray.send_managed(self.state, "1", payload)
        self.assertEqual(result, {"status": "succeeded"})
        self.assertEqual(len(call.await_args_list), 2)
        for invocation in call.await_args_list:
            self.assertEqual(invocation.args[:3], ("1", "POST", "/api/v1/operations/warp"))
        self.assertEqual(call.await_args_list[0].args[3], payload["payload"])
        self.assertEqual(call.await_args_list[1].args[3], {"id": "123", "action": "receipt"})

    async def test_ws_loop_dispatches_xray_sync_and_returns_correlated_reply(self):
        socket = AsyncMock()
        socket.headers = {"user-agent": "shion-agent/next-custom-build"}
        socket.receive_text.return_value = json.dumps(
            {"type": "key_exchange", "payload": {"agent_ephemeral_pub": encoded(bytes(32))}}
        )
        channel = Mock()
        channel.encrypt.side_effect = lambda data: data
        handler = AsyncMock(return_value={"acknowledged_receipt": "receipt-1"})
        self.transport.route("xray/sync", handler)
        data = {"state": {}, "receipt": {"id": "receipt-1", "success": True}}
        frames = [
            {"type": "auth", "payload": {"token": "token", "instance_id": "node-1", "machine_id": "a" * 64}},
            {"type": "xray_sync", "payload": {"request_id": "exchange-1", "data": data}},
            {"type": "heartbeat", "payload": {}},
            ConnectionError("offline test closed"),
        ]
        replied = asyncio.Event()

        async def sent(value):
            if json.loads(value)["type"] == "xray_sync_reply":
                replied.set()

        async def receive(*args):
            frame = frames.pop(0)
            if isinstance(frame, Exception):
                # Disconnect only after the independently scheduled exchange replies.
                await asyncio.wait_for(replied.wait(), 1)
                raise frame
            return frame

        socket.send_bytes.side_effect = sent
        with (
            patch.object(Channel, "exchange", return_value=(channel, bytes(32))),
            patch.object(clients, "authenticate", return_value=SimpleNamespace(id="1")),
            patch.object(clients, "ingest", new_callable=AsyncMock) as ingest,
            patch.object(self.transport, "receive", side_effect=receive),
        ):
            await self.transport.websocket(socket)
        handler.assert_awaited_once_with("1", data)
        replies = [json.loads(call.args[0]) for call in socket.send_bytes.await_args_list]
        reply = next(frame for frame in replies if frame["type"] == "xray_sync_reply")
        self.assertEqual(
            reply["payload"], {"request_id": "exchange-1", "status": 200, "data": {"acknowledged_receipt": "receipt-1"}}
        )
        self.assertEqual(ingest.await_count, 2)
        self.assertNotIn("1", self.transport.peers)

    async def test_sync_errors_are_correlated_without_leaking_internal_errors(self):
        peer = Mock(spec=PeerState)
        peer.send = AsyncMock()
        self.transport.route("xray/sync", AsyncMock(side_effect=Invalid("同步消息无效", code="invalid_xray_sync")))
        await self.transport.exchange_xray(peer, "1", {"request_id": "r1", "data": {}})
        reply = peer.send.await_args.args[1]
        self.assertEqual(reply["request_id"], "r1")
        self.assertEqual(reply["status"], 422)
        self.assertEqual(reply["code"], "invalid_xray_sync")
        with self.assertRaises(ValueError):
            await self.transport.exchange_xray(peer, "1", {"request_id": "", "data": {}})

    async def test_client_response_model_keeps_public_fields_and_string_capacities(self):
        row = await clients.get(self.clients, "1")
        public = clients.public(self.clients, row)
        self.assertEqual(ClientRecord.model_validate(public).model_dump(mode="json"), public)
        app = FastAPI()
        app.include_router(clients_api.router)
        app.dependency_overrides[deps.require_admin] = lambda: {"sub": "1"}
        app.dependency_overrides[deps.clients_state] = lambda: self.clients
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/clients/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"], public)

    async def test_audit_targets_use_domain_parameter_names(self):
        from fastapi import Request

        from app.api import audit

        routes = [
            ("/clients/{client_id}", "DELETE", {"client_id": "11"}, "11"),
            ("/users/{user_id}", "DELETE", {"user_id": "12"}, "12"),
            ("/external-nodes/{node_id}", "PATCH", {"node_id": "13"}, "13"),
            ("/tasks/{task_id}/retry", "POST", {"task_id": "14"}, "14"),
            (
                "/clients/{client_id}/tools/{tool_id}/run",
                "POST",
                {"client_id": "15", "tool_id": "bbr"},
                "15",
            ),
            (
                "/clients/{client_id}/tools/executions/{execution_id}/cancel",
                "POST",
                {"client_id": "15", "execution_id": "16"},
                "16",
            ),
        ]
        for path, method, params, target in routes:
            request = Request(
                {
                    "type": "http",
                    "method": method,
                    "path": path,
                    "headers": [],
                    "route": SimpleNamespace(path="/api/v1" + path),
                    "path_params": params,
                }
            )
            request.state.authenticated_claims = {"sub": "1", "user": {"username": "admin"}}
            with (
                patch.object(audit, "get_database", return_value=self.db),
                patch.object(audit, "record_intent", return_value="100") as record,
            ):
                await audit.audit_intent(request)
            assert record.await_args is not None
            self.assertEqual(record.await_args.kwargs["target_id"], target)

        for path, method, params, expected_details in (
            (
                "/clients/{client_id}/xray/control/{action}",
                "POST",
                {"client_id": "11", "action": "restart"},
                {"route": "/clients/{client_id}/xray/control/{action}", "action": "restart"},
            ),
            (
                "/certificates/{cert_id}/download/{kind}",
                "GET",
                {"cert_id": "12", "kind": "fullchain"},
                {"route": "/certificates/{cert_id}/download/{kind}", "kind": "fullchain"},
            ),
            (
                "/fake-sites/sync",
                "POST",
                {},
                {"route": "/fake-sites/sync"},
            ),
        ):
            request = Request(
                {
                    "type": "http",
                    "method": method,
                    "path": path,
                    "headers": [],
                    "route": SimpleNamespace(path="/api/v1" + path),
                    "path_params": params,
                }
            )
            request.state.authenticated_claims = {"sub": "1", "user": {"username": "admin"}}
            with (
                patch.object(audit, "get_database", return_value=self.db),
                patch.object(audit, "record_intent", return_value="100") as record,
            ):
                await audit.audit_intent(request)
            assert record.await_args is not None
            self.assertEqual(record.await_args.kwargs["details"], expected_details)

    def test_ui_audit_translations_cover_all_backend_actions_and_resources(self):
        import re
        from pathlib import Path

        source = (Path(__file__).resolve().parents[2] / "shion-ui/src/services/audit.ts").read_text(encoding="utf-8")
        actions_block = re.search(r"export const actionLabels:.*?=\s*\{(.*?)\n\};", source, re.S)
        resources_block = re.search(r"export const resourceLabels:.*?=\s*\{(.*?)\n\};", source, re.S)
        assert actions_block is not None and resources_block is not None

        ui_actions = set(re.findall(r"'([^']+)':\s*'", actions_block.group(1)))
        ui_resources = set(re.findall(r"(?:'([^']+)'|([A-Za-z0-9_-]+)):\s*'", resources_block.group(1)))
        ui_resource_keys = {quoted or bare for quoted, bare in ui_resources}

        backend_actions = set(ACTIONS.values()) | {
            "certificates.issue",
            "certificates.deploy",
            "certificates.website_update",
            "certificates.master.renew",
            "clash.auto_refresh",
            "clients.ledger_recovery.prepared",
            "clients.ledger_recovery.confirmed",
            "setup.restore",
        }
        backend_resources = {
            "sessions"
            if route.startswith("/auth/")
            else "users"
            if route.startswith(("/users", "/profile"))
            else route.strip("/").split("/")[0]
            for _, route in ACTIONS
        } | {"clash_subscriptions"}

        self.assertEqual(ui_actions, backend_actions)
        self.assertEqual(ui_resource_keys, backend_resources)
