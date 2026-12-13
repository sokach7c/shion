"""Single-node admission and machine-ID binding over real encrypted WS/HTTP envelopes."""

import asyncio
import base64
import hashlib
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from fastapi import FastAPI, Request
from sqlalchemy import text
from sqlalchemy.orm import Session
from support import MemoryCase, required_row
from test_probe_api import ProbeSocket, agent_channel

from app.api import audit
from app.api.exceptions import register_exception_handlers
from app.api.v1 import clients as clients_api
from app.api.v1 import deps, metrics
from app.common.errors import Conflict, Forbidden, Invalid, NotFound, Unauthorized
from app.models import Client, Task
from app.services.fleet import clients
from app.services.fleet.channel import (
    HANDSHAKE_HTTP_PUSH,
    HANDSHAKE_WEBSOCKET,
    encoded,
    handshake_message,
    push_aad,
    push_identity,
    raw,
)
from app.services.fleet.transport import PeerState, PushChannelState, instance_id, machine_id, pack, unpack
from tests.support import http_proof

MACHINE_A = "a" * 64
MACHINE_B = "b" * 64
# shion-agent internal/securechan handshake_vector_test.go
HANDSHAKE_VECTOR_SHA256 = "ab140a40a6299eb84d637001c48f7497ecf00195828fdd4f814317a0cead4cee"


class TokenSocket(ProbeSocket):
    def __init__(self, ip="192.0.2.1", *, responds=True, status=200):
        super().__init__()
        self.client = SimpleNamespace(host=ip)
        self.responds, self.status = responds, status
        self.closed = []
        self.probes = []

    async def close(self, code=1000):
        self.closed.append(code)
        await self.incoming.put(None)

    async def send_bytes(self, value):
        assert self.channel is not None
        message = unpack(self.channel.decrypt(value))
        if message["type"] == "rpc_call":
            self.probes.append(message["payload"])
            if self.responds:
                await self.send("rpc_reply", {"request_id": message["payload"]["request_id"], "status": self.status})
        else:
            await self.outgoing.put(message)


class SingleNodeTests(MemoryCase):
    def setUp(self):
        super().setUp()
        self.connections = []
        self.authenticate = clients.authenticate
        self.enterContext(patch.object(clients, "authenticate", return_value=SimpleNamespace(id="1")))

    async def asyncTearDown(self):
        for task in self.connections:
            task.cancel()
        await asyncio.gather(*self.connections, return_exceptions=True)

    async def connect(
        self,
        identity,
        ip="192.0.2.1",
        *,
        host_id=MACHINE_A,
        hostname="",
        os_name="",
        responds=True,
        status=200,
    ):
        socket = TokenSocket(ip, responds=responds, status=status)
        task = asyncio.create_task(self.transport.websocket(socket))
        self.connections.append(task)
        await socket.receive()
        payload = {"token": "unused", "instance_id": identity, "machine_id": host_id}
        if hostname:
            payload["hostname"] = hostname
        if os_name:
            payload["os_name"] = os_name
        await socket.send("auth", payload)
        result = await socket.receive()
        self.assertEqual(result["type"], "auth_result")
        return socket, result["payload"], task

    def request(self, body, ip="192.0.2.2", **headers):
        binding = base64.b64decode(headers.get("x-key-exchange", "")) + headers.get("x-push-identity", "").encode()
        values = {"authorization": http_proof("unused", binding), **headers}

        async def receive():
            return {"type": "http.request", "body": body, "more_body": False}

        return Request(
            {
                "type": "http",
                "client": (ip, 1234),
                "headers": [(key.encode(), value.encode()) for key, value in values.items()],
            },
            receive,
        )

    async def handshake(self, identity, ip="192.0.2.2", *, host_id=MACHINE_A, hostname="", os_name=""):
        private = X25519PrivateKey.generate()
        payload = {"instance_id": identity, "machine_id": host_id}
        if hostname:
            payload["hostname"] = hostname
        if os_name:
            payload["os_name"] = os_name
        digest = push_identity(identity, host_id)
        hello = {"handshake": True, "instance_id": identity, "machine_id": host_id}
        body, headers = await self.transport.report(
            self.request(
                pack(hello), ip, **{"x-key-exchange": encoded(raw(private.public_key())), "x-push-identity": digest}
            ),
            "heartbeat",
        )
        self.assertTrue(unpack(body)["success"])
        agent = agent_channel(private, base64.b64decode(headers["X-Key-Exchange"].split("|")[0]))
        request = agent.encrypt(pack(payload), push_aad("heartbeat", digest))
        response, _ = await self.transport.report(self.request(request, ip, **{"x-encrypted": "1"}), "heartbeat")
        self.assertTrue(unpack(agent.decrypt(response, push_aad("heartbeat", digest, request)))["success"])
        return agent

    async def test_slow_exchanges_do_not_block_rpc_or_heartbeat_and_are_cancelled(self):
        socket, _, connection = await self.connect("node-a")
        started, release = asyncio.Event(), asyncio.Event()
        active, maximum, cancelled = 0, 0, 0

        async def blocked(peer, cid, *args):
            nonlocal active, maximum, cancelled
            active += 1
            maximum = max(maximum, active)
            if active == 2:
                started.set()
            try:
                await release.wait()
            finally:
                active -= 1
                cancelled += 1

        with (
            patch.object(self.transport, "exchange_xray", side_effect=blocked),
            patch.object(self.transport, "exchange_probe", side_effect=blocked),
        ):
            await socket.send("xray_sync", {"request_id": "slow"})
            await socket.send("probe_sync", {})
            await asyncio.wait_for(started.wait(), 1)
            await socket.send("probe_report", {})
            await socket.send("xray_sync", {"request_id": "queued"})
            self.assertTrue(await self.transport.is_peer_alive(self.transport.peers["1"], timeout=1))
            await socket.send("heartbeat", {})
            self.assertEqual((await socket.receive())["type"], "heartbeat_ack")
            self.assertEqual(maximum, 2)
            await socket.close()
            await asyncio.wait_for(connection, 1)
            self.assertEqual(active, 0)
            self.assertEqual(cancelled, 2)

    async def test_missing_machine_or_instance_id_is_rejected(self):
        for identity, host_id in (("", MACHINE_A), ("node-a", ""), ("node-a", "short")):
            socket, result, task = await self.connect(identity, host_id=host_id)
            await asyncio.wait_for(task, 1)
            self.assertFalse(result["success"])
            self.assertEqual(result["code"], "invalid_identity")
            self.assertEqual(socket.closed[0], 1008)
            with self.assertRaises(Unauthorized):
                await self.handshake(identity, host_id=host_id)
        row = await clients.get(self.clients, "1")
        self.assertIsNone(row.runtime.bound_machine_id)

    async def test_first_connection_binds_machine_and_blocks_other_machines_even_when_offline(self):
        first, result, old_task = await self.connect("install-1", "192.0.2.1", host_id=MACHINE_A, hostname="vps-a")
        self.assertTrue(result["success"])
        row = await clients.get(self.clients, "1")
        self.assertEqual(row.runtime.bound_machine_id, MACHINE_A)

        # Disconnect the bound machine completely; another machine must STILL be blocked!
        await first.close()
        await asyncio.wait_for(old_task, 1)
        self.assertNotIn("1", self.transport.peers)

        rival, rejected, rival_task = await self.connect(
            "install-b", "192.0.2.9", host_id=MACHINE_B, hostname="vps-b", os_name="Debian 12"
        )
        await asyncio.wait_for(rival_task, 1)
        self.assertFalse(rejected["success"])
        self.assertEqual(rejected["code"], "token_in_use")
        self.assertEqual(rival.closed[0], 1008)

        conflict = clients.public(self.clients, await clients.get(self.clients, "1"))["token_conflict"]
        self.assertEqual(conflict["reason"], "machine_mismatch")
        self.assertEqual(conflict["incoming_machine_id"], MACHINE_B)
        self.assertEqual(conflict["incoming_hostname"], "vps-b")
        self.assertEqual(conflict["incoming_os"], "Debian 12")
        self.assertEqual(conflict["incoming_ip"], "192.0.2.9")
        self.assertEqual(conflict["count"], 1)

        # Reinstalling on the SAME bound machine with a new instance_id succeeds immediately!
        reinstalled, ok_result, _ = await self.connect("install-2", "192.0.2.1", host_id=MACHINE_A)
        self.assertTrue(ok_result["success"])
        self.assertIs(self.transport.peers["1"].socket, reinstalled)
        # Rival machine_mismatch conflict stays visible until admin explicitly clears or takes over.
        self.assertIsNotNone(clients.public(self.clients, await clients.get(self.clients, "1"))["token_conflict"])

    async def test_cloned_vm_same_machine_id_still_rejected_while_live_peer_responds(self):
        first, result, _ = await self.connect("node-a", host_id=MACHINE_A)
        self.assertTrue(result["success"])
        old = self.transport.peers["1"]
        seen = self.clients.seen["1"]

        second, result, task = await self.connect("node-b", "192.0.2.2", host_id=MACHINE_A, hostname="clone-a")
        await asyncio.wait_for(task, 1)
        self.assertFalse(result["success"])
        self.assertEqual(result["code"], "token_in_use")
        self.assertEqual(second.closed[0], 1008)
        self.assertIs(self.transport.peers["1"], old)
        self.assertEqual(self.clients.seen["1"], seen)
        self.assertFalse(first.closed)
        self.assertEqual(len(first.probes), 1)
        conflict = clients.public(self.clients, await clients.get(self.clients, "1"))["token_conflict"]
        self.assertEqual(conflict["reason"], "live_session")
        self.assertEqual(conflict["incoming_hostname"], "clone-a")

    async def test_live_ws_blocks_http_handshake_and_encrypted_reports(self):
        first, _, _ = await self.connect("node-a", host_id=MACHINE_A)
        old, seen = self.transport.peers["1"], self.clients.seen["1"]
        with self.assertRaises(Conflict) as rejected:
            await self.handshake("node-b", host_id=MACHINE_B)
        self.assertEqual(rejected.exception.status_code, 409)
        self.assertEqual(rejected.exception.code, "token_in_use")
        for kind in ("heartbeat", "probe/report", "xray/sync"):
            with self.assertRaises(Conflict) as rejected:
                await self.transport.report(self.request(b"opaque", **{"x-encrypted": "1"}), kind)
            self.assertEqual(rejected.exception.code, "token_in_use")
        self.assertIs(self.transport.peers["1"], old)
        self.assertEqual(self.clients.seen["1"], seen)
        self.assertFalse(first.closed)
        self.assertEqual(self.transport.push_channels, {})

    async def test_same_instance_ws_reconnect_replaces_without_probe_or_late_disconnect(self):
        first, _, old_task = await self.connect("node-a", responds=False)
        with patch.object(self.transport, "is_peer_alive", new_callable=AsyncMock) as probe:
            second, result, _ = await self.connect("node-a", "192.0.2.99")
        self.assertTrue(result["success"])
        probe.assert_not_awaited()
        await asyncio.wait_for(old_task, 1)
        self.assertTrue(first.closed)
        self.assertIs(self.transport.peers["1"].socket, second)
        self.assertIn("1", self.clients.seen)
        await second.send("heartbeat", {})
        self.assertEqual((await second.receive())["type"], "heartbeat_ack")

    async def test_dead_ws_allows_same_machine_reinstallation_and_cleans_pending_probe(self):
        first, _, old_task = await self.connect("removed-installation", host_id=MACHINE_A, responds=False)
        old = self.transport.peers["1"]
        original = self.transport.is_peer_alive

        async def probe(peer):
            return await original(peer, timeout=0.03)

        with patch.object(self.transport, "is_peer_alive", side_effect=probe):
            second, result, _ = await self.connect("new-installation", "192.0.2.2", host_id=MACHINE_A)
        await asyncio.wait_for(old_task, 1)
        self.assertTrue(result["success"])
        self.assertTrue(first.closed)
        self.assertFalse(old.pending)
        self.assertIs(self.transport.peers["1"].socket, second)

    async def test_push_rejects_route_and_encrypted_identity_substitution(self):
        from cryptography.exceptions import InvalidTag

        agent = await self.handshake("node-a")
        digest = push_identity("node-a", MACHINE_A)
        request = agent.encrypt(pack({"instance_id": "node-a", "machine_id": MACHINE_B}), push_aad("heartbeat", digest))
        with self.assertRaises(InvalidTag):
            await self.transport.report(self.request(request, **{"x-encrypted": "1"}), "disconnect")
        with self.assertRaises(Unauthorized):
            await self.transport.report(self.request(request, **{"x-encrypted": "1"}), "heartbeat")
        self.assertIn("1", self.transport.push_channels)
        self.assertEqual((await clients.get(self.clients, "1")).runtime.bound_machine_id, MACHINE_A)

    async def test_http_ownership_window_same_machine_distinct_instance(self):
        agent = await self.handshake("inst-a", "192.0.2.1", host_id=MACHINE_A)
        old = self.transport.push_channels["1"]
        old.last_active_at -= 10
        digest = push_identity("inst-a", MACHINE_A)
        request = agent.encrypt(pack({"instance_id": "inst-a", "machine_id": MACHINE_A}), push_aad("heartbeat", digest))
        body, _ = await self.transport.report(self.request(request, "192.0.2.1", **{"x-encrypted": "1"}), "heartbeat")
        self.assertTrue(unpack(agent.decrypt(body, push_aad("heartbeat", digest, request)))["success"])
        self.assertLess(time.monotonic() - old.last_active_at, 1)
        seen = self.clients.seen["1"]
        with self.assertRaises(Conflict) as caught:
            await self.handshake("inst-b", "192.0.2.1", host_id=MACHINE_A)
        self.assertEqual(caught.exception.code, "token_in_use")
        self.assertIs(self.transport.push_channels["1"], old)
        self.assertEqual(self.clients.seen["1"], seen)
        old.last_active_at = time.monotonic() - 45
        await self.handshake("inst-b", "192.0.2.1", host_id=MACHINE_A)
        self.assertIsNot(self.transport.push_channels["1"], old)
        self.assertEqual(self.transport.push_channels["1"].instance_id, "inst-b")

    async def test_http_owner_blocks_other_ws_but_allows_same_instance_switch(self):
        await self.handshake("node-a", host_id=MACHINE_A)
        old = self.transport.push_channels["1"]
        socket, result, task = await self.connect("node-b", host_id=MACHINE_A)
        await asyncio.wait_for(task, 1)
        self.assertEqual(result["code"], "token_in_use")
        self.assertIs(self.transport.push_channels["1"], old)
        self.assertEqual(socket.closed[0], 1008)
        socket, result, _ = await self.connect("node-a", host_id=MACHINE_A)
        self.assertTrue(result["success"])
        self.assertFalse(self.transport.push_channels)
        self.assertIs(self.transport.peers["1"].socket, socket)
        with patch.object(self.transport, "is_peer_alive", new_callable=AsyncMock) as probe:
            await asyncio.wait_for(self.handshake("node-a", host_id=MACHINE_A), 1)
        probe.assert_not_awaited()
        self.assertNotIn("1", self.transport.peers)
        self.assertEqual(self.transport.push_channels["1"].instance_id, "node-a")

    async def test_same_http_instance_can_change_ip_and_renew_session(self):
        await self.handshake("node-a", "192.0.2.1", host_id=MACHINE_A)
        await self.handshake("node-a", "192.0.2.99", host_id=MACHINE_A)
        self.assertEqual(self.transport.push_channels["1"].remote_ip, "192.0.2.99")

    async def test_simultaneous_ws_and_http_admission_cannot_both_win(self):
        async def http():
            try:
                await self.handshake("http-node", host_id=MACHINE_B)
                return True
            except Conflict:
                return False

        ws, accepted_http = await asyncio.gather(self.connect("ws-node", host_id=MACHINE_A), http())
        self.assertNotEqual(ws[1]["success"], accepted_http)
        self.assertNotEqual("1" in self.transport.peers, "1" in self.transport.push_channels)

    async def test_probe_cleanup_on_timeout_error_and_cancellation(self):
        for failure in (TimeoutError(), ConnectionError(), RuntimeError()):
            peer = PeerState(AsyncMock(), None)
            peer.send = AsyncMock(side_effect=failure)
            self.assertFalse(await self.transport.is_peer_alive(peer, timeout=0.01))
            self.assertEqual(peer.pending, {})
        peer = PeerState(AsyncMock(), None)
        entered = asyncio.Event()

        async def send(kind, payload):
            entered.set()

        peer.send = send
        task = asyncio.create_task(self.transport.is_peer_alive(peer))
        await entered.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(peer.pending, {})

    def test_identity_boundary(self):
        for value in (None, 123, "a" * 65, "space value", "../bad", "ümlaut"):
            self.assertEqual(instance_id({"instance_id": value}), "")
        for value in ("", "a", "a_-0", "A" * 64):
            self.assertEqual(instance_id({"instance_id": value}), value)
        self.assertEqual(instance_id({}), "")
        for value in (None, 123, "", "a" * 63, "A" * 64, "g" * 64, "a" * 65):
            self.assertEqual(machine_id({"machine_id": value}), "")
        self.assertEqual(machine_id({"machine_id": MACHINE_A}), MACHINE_A)

    async def test_http_routes_return_token_in_use_without_dispatch(self):
        await self.connect("node-a", host_id=MACHINE_A)
        app = FastAPI()
        app.include_router(clients_api.remote_router, prefix="/api/v1")
        app.include_router(metrics.remote_router, prefix="/api/v1")
        app.dependency_overrides[deps.transport_state] = lambda: self.transport
        register_exception_handlers(app)
        private = X25519PrivateKey.generate()
        with patch.object(clients, "ingest", new_callable=AsyncMock) as ingest:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                response = await http.post(
                    "/api/v1/remote/heartbeat",
                    json={"handshake": True, "instance_id": "node-b", "machine_id": MACHINE_B},
                    headers={
                        "Authorization": "Bearer unused",
                        "X-Key-Exchange": encoded(raw(private.public_key())),
                        "X-Push-Identity": push_identity("node-b", MACHINE_B),
                    },
                )
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["error_code"], "token_in_use")
                response = await http.post(
                    "/api/v1/remote/probe/report",
                    content=b"opaque",
                    headers={"Authorization": "Bearer unused", "X-Encrypted": "1"},
                )
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["error_code"], "token_in_use")
            ingest.assert_not_awaited()

    async def test_dead_ws_can_be_replaced_by_http_without_lock_recursion(self):
        first, _, old_task = await self.connect("old-node", host_id=MACHINE_A, status=503)
        await asyncio.wait_for(self.handshake("new-node", host_id=MACHINE_A), 1)
        await asyncio.wait_for(old_task, 1)
        self.assertTrue(first.closed)
        self.assertNotIn("1", self.transport.peers)
        self.assertEqual(self.transport.push_channels["1"].instance_id, "new-node")

    async def test_probe_errors_reply_without_disconnecting_ws(self):
        socket, _, _ = await self.connect("node-a")
        old = self.transport.peers["1"]
        for error in (
            Invalid("消息无效"),
            NotFound("未就绪"),
            ValueError("private detail"),
            KeyError("secret"),
            TypeError(),
            TimeoutError(),
        ):
            with self.subTest(error=type(error).__name__):
                self.transport.route("probe/sync", AsyncMock(side_effect=error))
                await socket.send("probe_sync", {"request_id": "probe-1"})
                reply = await socket.receive()
                self.assertEqual(reply["type"], "probe_config")
                self.assertEqual(reply["payload"]["version"], 5)
                self.assertEqual(reply["payload"]["request_id"], "probe-1")
                self.assertEqual(
                    reply["payload"]["result"], "backpressure" if isinstance(error, TimeoutError) else "rejected"
                )
                self.assertNotIn("secret", json.dumps(reply))
                self.assertNotIn("private detail", json.dumps(reply))
                self.assertIs(self.transport.peers["1"], old)
                await socket.send("heartbeat", {})
                self.assertEqual((await socket.receive())["type"], "heartbeat_ack")

    async def test_probe_timeout_and_forbidden_disconnect(self):
        socket, _, task = await self.connect("node-a")
        original_timeout = asyncio.timeout

        async def slow(cid, payload):
            await asyncio.Event().wait()

        self.transport.route("probe/report", slow)
        with patch(
            "app.services.fleet.transport.asyncio.timeout",
            side_effect=lambda seconds: original_timeout(0.01 if seconds == 15 else seconds),
        ) as timeout:
            await socket.send("probe_report", {"request_id": "slow"})
            reply = await socket.receive()
        self.assertEqual(reply["payload"]["result"], "backpressure")
        self.assertIn(((15,), {}), timeout.call_args_list)
        self.assertFalse(task.done())
        self.transport.route("probe/report", AsyncMock(side_effect=Forbidden("客户端已停用")))
        await socket.send("probe_report", {})
        await asyncio.wait_for(task, 1)
        self.assertNotIn("1", self.transport.peers)

    async def test_probe_missing_handler_and_invalid_request_id_reply(self):
        peer = PeerState(AsyncMock(), None)
        peer.send = AsyncMock()
        for payload in (None, {"request_id": 7}, {"request_id": ""}, {"request_id": "a" * 129}):
            await self.transport.exchange_probe(peer, "1", "probe_sync", payload)
            result = peer.send.call_args.args[1]
            self.assertEqual(result["result"], "rejected")
            self.assertNotIn("request_id", result)

    async def test_failed_handshake_restores_previous_channel_or_removes_new_one(self):
        for previous in (None, PushChannelState(Mock(), instance_id="node-a", machine_id=MACHINE_A)):
            with self.subTest(previous=previous is not None):
                if previous:
                    self.transport.push_channels["1"] = previous
                with patch.object(clients, "ingest", side_effect=Invalid("invalid info")):
                    with self.assertRaises(Invalid):
                        await self.handshake("node-a", host_id=MACHINE_A)
                self.assertIs(self.transport.push_channels.get("1"), previous)

    async def test_failed_handshake_does_not_restore_over_newer_session(self):
        entered, release = asyncio.Event(), asyncio.Event()

        async def ingest(state, cid, kind, payload):
            if payload["instance_id"] == "first":
                entered.set()
                await release.wait()
                raise Invalid("failed first handshake")

        with patch.object(clients, "ingest", side_effect=ingest):
            first = asyncio.create_task(self.handshake("first", host_id=MACHINE_A))
            await entered.wait()
            self.transport.push_channels["1"].last_active_at -= 45
            await self.handshake("second", host_id=MACHINE_A)
            current = self.transport.push_channels["1"]
            release.set()
            with self.assertRaises(Invalid):
                await first
        self.assertIs(self.transport.push_channels["1"], current)

    async def test_poll_skips_active_push_and_resumes_after_expiry(self):
        with Session(self.engine) as session:
            required_row(session, Client, "1").agent_address = "http://old-agent.invalid"
            session.commit()
        channel = PushChannelState(Mock(), instance_id="node-a", machine_id=MACHINE_A)
        self.transport.push_channels["1"] = channel
        for expired in (False, True):
            if expired:
                channel.last_active_at = time.monotonic() - 45
            with (
                patch.object(self.transport, "refresh", new_callable=AsyncMock) as refresh,
                patch("app.services.fleet.transport.asyncio.sleep", side_effect=asyncio.CancelledError),
            ):
                with self.assertRaises(asyncio.CancelledError):
                    await self.transport.poll()
            self.assertEqual(refresh.await_count, int(expired))

    async def test_conflict_public_count_expiry_and_delete_cleanup(self):
        await self.handshake("node-a", host_id=MACHINE_A)
        for _ in range(2):
            with self.assertRaises(Conflict):
                await self.handshake("node-b", host_id=MACHINE_B, hostname="vps-b")
        row = await clients.get(self.clients, "1")
        result = clients.public(self.clients, row)["token_conflict"]
        self.assertEqual(result["count"], 2)
        self.assertEqual(result["reason"], "machine_mismatch")
        self.assertEqual(result["incoming_ip"], "192.0.2.2")
        self.assertEqual(result["incoming_machine_id"], MACHINE_B)
        self.assertFalse(result["incoming_hostname"])
        self.assertEqual(
            set(result),
            {
                "reason",
                "detected_at",
                "incoming_ip",
                "existing_ip",
                "incoming_machine_id",
                "incoming_hostname",
                "incoming_os",
                "count",
            },
        )
        self.clients.token_conflicts["1"]["recorded_monotonic"] -= 3600
        self.assertIsNone(clients.public(self.clients, row)["token_conflict"])
        clients.record_token_conflict(self.clients, "1", incoming_ip="new", existing_ip="old")
        self.assertEqual(self.clients.token_conflicts["1"]["count"], 1)
        await clients.remove(self.clients, "1")
        self.assertNotIn("1", self.clients.token_conflicts)

    def install_token(self, token):
        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.token_hash = hashlib.sha256(token.encode()).hexdigest()
            row.token_ciphertext = token
            session.commit()

    async def test_rotate_token_disconnects_resets_machine_binding_and_invalidates_old_secret(self):
        self.install_token("old-token")
        socket, _, task = await self.connect("node-a", host_id=MACHINE_A)
        self.assertEqual((await clients.get(self.clients, "1")).runtime.bound_machine_id, MACHINE_A)
        self.transport.push_channels["1"] = PushChannelState(Mock())
        self.transport.pull_channels["1"] = Mock(), time.monotonic() + 60, "old-address"
        clients.record_token_conflict(self.clients, "1", incoming_ip="new", existing_ip="old")
        result = await clients.rotate_token(self.clients, "1")
        await asyncio.wait_for(task, 1)
        self.assertTrue(socket.closed)
        self.assertFalse(result["online"])
        self.assertIsNone(result["bound_machine_id"])
        self.assertIsNone(result["token_conflict"])
        self.assertNotIn("1", self.transport.peers)
        self.assertNotIn("1", self.transport.push_channels)
        self.assertNotIn("1", self.transport.pull_channels)
        self.assertNotIn("1", self.clients.token_conflicts)
        self.assertNotIn("1", self.clients.seen)
        row = await clients.get(self.clients, "1")
        token = row.token_ciphertext
        self.assertNotEqual(token, "old-token")
        self.assertEqual(row.token_hash, hashlib.sha256(token.encode()).hexdigest())
        with self.assertRaises(Unauthorized):
            await self.authenticate(self.clients, "old-token")
        self.assertEqual((await self.authenticate(self.clients, token)).id, "1")
        self.assertNotIn(token, json.dumps(result))
        self.assertNotIn("token_hash", result)
        with self.engine.connect() as db:
            encrypted = db.scalar(text("SELECT token_ciphertext FROM clients WHERE id=1"))
        self.assertTrue(encrypted.startswith("shion:v1:"))
        self.assertNotIn(token, encrypted)

    async def test_unbind_and_takeover_preserve_token_and_permanently_lock_out_old_machine(self):
        self.install_token("same-token")
        old_socket, _, old_task = await self.connect("inst-a", "192.0.2.1", host_id=MACHINE_A)
        # New machine tries to connect with the same token -> blocked and recorded as takeover candidate.
        _, rejected, rejected_task = await self.connect("inst-b", "192.0.2.2", host_id=MACHINE_B, hostname="new-vps")
        await asyncio.wait_for(rejected_task, 1)
        self.assertEqual(rejected["code"], "token_in_use")

        # Admin explicitly switches binding to MACHINE_B without rotating the token.
        switched = await clients.unbind_machine(self.clients, "1", machine_id=MACHINE_B)
        await asyncio.wait_for(old_task, 1)
        self.assertTrue(old_socket.closed)
        self.assertEqual(switched["bound_machine_id"], MACHINE_B)
        self.assertIsNone(switched["token_conflict"])
        self.assertEqual((await self.authenticate(self.clients, "same-token")).id, "1")

        # Even if the old VPS is still powered on and retries, it is permanently rejected!
        _, old_rejected, old_retry_task = await self.connect("inst-a", "192.0.2.1", host_id=MACHINE_A)
        await asyncio.wait_for(old_retry_task, 1)
        self.assertEqual(old_rejected["code"], "token_in_use")

        # Dismiss conflict alert without dropping connections.
        cleared = await clients.dismiss_token_conflict(self.clients, "1")
        self.assertIsNone(cleared["token_conflict"])

        # New VPS connects cleanly with the original token!
        _, ok_result, _ = await self.connect("inst-b", "192.0.2.2", host_id=MACHINE_B)
        self.assertTrue(ok_result["success"])

        # Unbind (machine_id=None) clears binding and lets the next machine auto-bind.
        unbound = await clients.unbind_machine(self.clients, "1")
        self.assertIsNone(unbound["bound_machine_id"])
        _, rebind_ok, _ = await self.connect("inst-a2", "192.0.2.1", host_id=MACHINE_A)
        self.assertTrue(rebind_ok["success"])
        self.assertEqual((await clients.get(self.clients, "1")).runtime.bound_machine_id, MACHINE_A)

    async def test_rotate_busy_missing_and_failed_commit_preserve_credentials(self):
        self.install_token("old-token")
        with Session(self.engine) as session:
            session.add(
                Task(
                    id="900",
                    kind="agent.upgrade",
                    source="request",
                    status="running",
                    lock_key="agent.upgrade:1",
                    payload={"client_id": "1"},
                )
            )
            session.commit()
        with self.assertRaises(Conflict) as caught:
            await clients.rotate_token(self.clients, "1")
        self.assertEqual(caught.exception.code, "maintenance_busy")
        self.assertEqual(caught.exception.status_code, 409)
        with self.assertRaises(Conflict) as caught:
            await clients.unbind_machine(self.clients, "1")
        self.assertEqual(caught.exception.code, "maintenance_busy")
        with self.assertRaises(NotFound):
            await clients.rotate_token(self.clients, "999")
        with Session(self.engine) as session:
            required_row(session, Task, "900").status = "succeeded"
            session.commit()
        self.fail_commit = True
        self.clients.seen["1"] = time.monotonic()
        with patch.object(clients, "disconnected", new_callable=AsyncMock) as disconnect:
            with self.assertRaises(RuntimeError):
                await clients.rotate_token(self.clients, "1")
            disconnect.assert_not_awaited()
        self.assertIn("1", self.clients.seen)
        self.assertEqual((await self.authenticate(self.clients, "old-token")).id, "1")

    async def test_rotate_unbind_and_clear_conflict_routes_record_audit(self):
        self.install_token("old-token")
        app = FastAPI()
        app.include_router(clients_api.router, prefix="/api/v1")
        app.dependency_overrides[deps.clients_state] = lambda: self.clients
        register_exception_handlers(app)

        async def authorized(request: Request):
            request.state.authenticated_claims = {"sub": "7", "user": {"username": "admin"}}

        app.dependency_overrides[deps.require_admin] = authorized
        with (
            patch.object(audit, "get_database", return_value=None),
            patch.object(audit, "record_intent", return_value="99") as intent,
            patch.object(audit, "complete") as complete,
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                response = await http.post("/api/v1/clients/1/token/rotate")
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("token_hash", response.json()["data"])
                self.assertEqual(intent.call_args.kwargs["action"], "clients.token.rotate")

                response = await http.post("/api/v1/clients/1/machine/unbind", json={"machine_id": MACHINE_B})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["data"]["bound_machine_id"], MACHINE_B)
                self.assertEqual(intent.call_args.kwargs["action"], "clients.machine.unbind")

                response = await http.delete("/api/v1/clients/1/token-conflict")
                self.assertEqual(response.status_code, 200)
                self.assertIsNone(response.json()["data"]["token_conflict"])
                self.assertEqual(intent.call_args.kwargs["action"], "clients.token_conflict.clear")
                self.assertEqual(complete.await_count, 3)

    async def test_rotation_rejects_already_authenticated_http_and_ws_admission(self):
        for mode in ("http", "ws"):
            with self.subTest(mode=mode):
                self.install_token("unused")
                checked, release = asyncio.Event(), asyncio.Event()
                first = True

                async def authenticate(state, token, **kwargs):
                    nonlocal first
                    row = await self.authenticate(state, token, **kwargs)
                    if first:
                        first = False
                        checked.set()
                        await release.wait()
                    return row

                with patch.object(clients, "authenticate", side_effect=authenticate):
                    if mode == "http":
                        task = asyncio.create_task(self.handshake("node-a", host_id=MACHINE_A))
                    else:
                        socket = TokenSocket()
                        task = asyncio.create_task(self.transport.websocket(socket))
                        await socket.receive()
                        await socket.send("auth", {"token": "unused", "instance_id": "node-a", "machine_id": MACHINE_A})
                    await checked.wait()
                    await clients.rotate_token(self.clients, "1")
                    release.set()
                    if mode == "http":
                        with self.assertRaises(Unauthorized):
                            await task
                    else:
                        await asyncio.wait_for(task, 1)
                        self.assertTrue(socket.closed)
                    self.assertNotIn("1", self.transport.peers)
                    self.assertNotIn("1", self.transport.push_channels)

    async def test_http_disconnect_releases_lease_for_immediate_reinstallation(self):
        agent = await self.handshake("old-install", "127.0.0.1", host_id=MACHINE_A)
        self.assertIn("1", self.transport.push_channels)
        digest = push_identity("old-install", MACHINE_A)
        request = agent.encrypt(pack({"instance_id": "other"}), push_aad("disconnect", digest))
        body, _ = await self.transport.report(
            self.request(request, "127.0.0.1", **{"x-encrypted": "1"}),
            "disconnect",
        )
        self.assertTrue(unpack(agent.decrypt(body, push_aad("disconnect", digest, request)))["success"])
        self.assertIn("1", self.transport.push_channels)

        request = agent.encrypt(pack({"instance_id": "old-install"}), push_aad("disconnect", digest))
        body, headers = await self.transport.report(
            self.request(request, "127.0.0.1", **{"x-encrypted": "1"}),
            "disconnect",
        )
        self.assertEqual(headers["X-Encrypted"], "1")
        self.assertTrue(unpack(agent.decrypt(body, push_aad("disconnect", digest, request)))["success"])
        self.assertNotIn("1", self.transport.push_channels)
        self.assertNotIn("1", self.clients.seen)

        _, result, _ = await self.connect("new-install", "127.0.0.1", host_id=MACHINE_A)
        self.assertTrue(result["success"])
        row = await clients.get(self.clients, "1")
        self.assertIsNone(clients.public(self.clients, row)["token_conflict"])

    async def test_takeover_after_expired_lease_clears_transitional_conflict_but_keeps_rival(self):
        await self.handshake("old-install", "127.0.0.1", host_id=MACHINE_A)
        with self.assertRaises(Conflict):
            await self.handshake("new-install", "127.0.0.1", host_id=MACHINE_A)
        row = await clients.get(self.clients, "1")
        self.assertEqual(clients.public(self.clients, row)["token_conflict"]["count"], 1)

        self.transport.push_channels["1"].last_active_at -= 45
        _, result, _ = await self.connect("new-install", "127.0.0.1", host_id=MACHINE_A)
        self.assertTrue(result["success"])
        self.assertIsNone(clients.public(self.clients, row)["token_conflict"])

        _, rejected, task = await self.connect("old-install", "127.0.0.1", host_id=MACHINE_A)
        await asyncio.wait_for(task, 1)
        self.assertEqual(rejected["code"], "token_in_use")
        self.assertEqual(clients.public(self.clients, row)["token_conflict"]["count"], 1)

        _, result, _ = await self.connect("new-install", "127.0.0.1", host_id=MACHINE_A)
        self.assertTrue(result["success"])
        self.assertEqual(clients.public(self.clients, row)["token_conflict"]["count"], 1)


class HandshakeSignatureTests(MemoryCase):
    """v2 signatures bind the Agent's ephemeral key; identity-only HTTP handshakes skip ingestion."""

    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(clients, "authenticate", return_value=SimpleNamespace(id="1")))

    def verify(self, signature: str, channel: str, agent: bytes, master: bytes):
        self.transport.identity.public_key().verify(
            base64.b64decode(signature), handshake_message(channel, agent, master)
        )

    async def test_websocket_handshake_sends_v2_signature_bound_to_agent_key(self):
        socket = TokenSocket()
        task = asyncio.create_task(self.transport.websocket(socket))
        try:
            response = (await socket.receive())["payload"]
            agent = raw(socket.private.public_key())
            master = base64.b64decode(response["master_ephemeral_pub"])
            self.verify(response["signature_v2"], HANDSHAKE_WEBSOCKET, agent, master)
            # v1 remains for older Agents and signs the master key alone.
            self.transport.identity.public_key().verify(base64.b64decode(response["signature"]), master)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def push(self, payload, private):
        digest = push_identity("node-a", MACHINE_A)
        values = {
            "authorization": http_proof("unused", raw(private.public_key()) + digest.encode()),
            "x-push-identity": digest,
            "x-key-exchange": encoded(raw(private.public_key())),
        }

        async def receive():
            return {"type": "http.request", "body": pack(payload), "more_body": False}

        return Request(
            {
                "type": "http",
                "client": ("192.0.2.9", 1234),
                "headers": [(key.encode(), value.encode()) for key, value in values.items()],
            },
            receive,
        )

    async def test_identity_only_http_handshake_is_signed_and_not_ingested(self):
        private = X25519PrivateKey.generate()
        with patch.object(clients, "ingest", new_callable=AsyncMock) as ingest:
            body, headers = await self.transport.report(
                self.push({"handshake": True, "instance_id": "node-a", "machine_id": MACHINE_A}, private), "heartbeat"
            )
        self.assertTrue(unpack(body)["success"])
        ingest.assert_not_awaited()
        master = base64.b64decode(headers["X-Key-Exchange"].split("|")[0])
        self.verify(
            headers["X-Key-Exchange-Signature"],
            HANDSHAKE_HTTP_PUSH + "\n" + push_identity("node-a", MACHINE_A),
            raw(private.public_key()),
            master,
        )
        self.assertIsNone((await clients.get(self.clients, "1")).runtime.bound_machine_id)
        self.assertIn("1", self.transport.push_channels)

    async def test_identity_only_http_handshake_rejects_system_information(self):
        private = X25519PrivateKey.generate()
        with self.assertRaises(Invalid):
            await self.transport.report(
                self.push(
                    {"handshake": True, "instance_id": "node-a", "machine_id": MACHINE_A, "hostname": "leak"}, private
                ),
                "heartbeat",
            )

    async def test_plaintext_heartbeat_and_substituted_identity_are_rejected(self):
        private = X25519PrivateKey.generate()
        with self.assertRaises(Invalid):
            await self.transport.report(
                self.push({"instance_id": "node-a", "machine_id": MACHINE_A, "hostname": "host"}, private), "heartbeat"
            )
        with self.assertRaises(Unauthorized):
            await self.transport.report(
                self.push({"handshake": True, "instance_id": "node-a", "machine_id": MACHINE_B}, private), "heartbeat"
            )
        self.assertIsNone((await clients.get(self.clients, "1")).runtime.bound_machine_id)

    def test_handshake_message_matches_agent_vector(self):
        # Same vector as shion-agent securechan TestHandshakeMessageVector.
        message = handshake_message(HANDSHAKE_WEBSOCKET, bytes(range(32)), bytes(range(32, 64)))
        self.assertEqual(hashlib.sha256(message).hexdigest(), HANDSHAKE_VECTOR_SHA256)
