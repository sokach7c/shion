import asyncio
import hashlib
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI, Request
from sqlalchemy.orm import Session
from support import MemoryCase, required_row
from test_probe_api import ProbeSocket

from app.api import audit
from app.api.exceptions import register_exception_handlers
from app.api.v1 import clients as clients_api
from app.api.v1 import deps, master_migration
from app.common.errors import Conflict, Forbidden, Invalid, NotFound
from app.models import Client, ClientRuntime, Task, XrayPublication, XrayVersion
from app.services.fleet import clients, upgrades
from app.services.fleet import master_migration as migration
from app.services.fleet.transport import AgentRequestNotSent, MigrationRejected, PeerState
from app.services.system.tasks import TaskFailure, TaskState


class SingleNodeTests(MemoryCase):
    def setUp(self):
        super().setUp()
        self.connections = []
        self.install_token("old-token")

    def install_token(self, token):
        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.token_hash = hashlib.sha256(token.encode()).hexdigest()
            row.token_ciphertext = token
            session.commit()

    async def asyncTearDown(self):
        for task in self.connections:
            task.cancel()
        await asyncio.gather(*self.connections, return_exceptions=True)

    async def open_socket(self, payload, ip="192.0.2.1", authorization=None):
        socket = ProbeSocket(SimpleNamespace(host=ip))
        if authorization:
            socket.headers["authorization"] = authorization
        task = asyncio.create_task(self.transport.websocket(socket))
        self.connections.append(task)
        await socket.send("auth", payload)
        return socket, task

    async def connect(self, identity, ip="192.0.2.1", *, token="old-token", header=False):
        payload = {"instance_id": identity}
        if not header:
            payload["token"] = token
        socket, task = await self.open_socket(payload, ip, f"Bearer {token}" if header else None)
        result = await socket.receive()
        self.assertEqual(result["type"], "auth_result")
        self.assertTrue(result["payload"]["success"])
        return socket, result["payload"], task

    def assert_unauthorized(self, socket):
        self.assertEqual(socket.closed, 1008)
        self.assertEqual(
            socket.outgoing.get_nowait(),
            {"type": "auth_result", "payload": {"success": False, "code": "unauthorized"}},
        )
        self.assertTrue(socket.outgoing.empty())

    async def test_new_peer_takes_over_and_fails_old_rpc(self):
        old, _, previous = await self.connect("node-a")
        pending = asyncio.create_task(self.transport.call("1", "GET", "/api/v1/agent/info"))
        self.assertEqual((await old.receive())["type"], "rpc_call")
        with patch("app.services.fleet.transport.logger.warning") as warning:
            current, _, _ = await self.connect("node-b", "192.0.2.2", header=True)
            warning.assert_called_once()
        with self.assertRaises(ConnectionError):
            await pending
        await asyncio.wait_for(previous, 1)
        self.assertEqual(old.closed, 1000)
        self.assertIs(self.transport.peers["1"].socket, current)
        await current.send("heartbeat", {})
        self.assertEqual((await current.receive())["type"], "heartbeat_ack")

    async def test_invalid_auth_and_identity_cannot_evict_peer(self):
        active, _, _ = await self.connect("a")
        for token, header in [(None, None), ("bad", None), ("old-token", "Bearer bad"), (None, "Basic old-token")]:
            socket, task = await self.open_socket({"instance_id": "b", "token": token}, authorization=header)
            await asyncio.wait_for(task, 1)
            self.assert_unauthorized(socket)
        socket, task = await self.open_socket({"token": "old-token", "instance_id": "bad id"})
        self.assertEqual((await socket.receive())["payload"]["code"], "invalid_identity")
        await asyncio.wait_for(task, 1)
        self.assertEqual(socket.closed, 1008)
        self.assertIs(self.transport.peers["1"].socket, active)

    async def test_unauthorized_still_closes_if_result_cannot_be_sent(self):
        with patch.object(ProbeSocket, "send_text", side_effect=OSError("disconnected")) as send:
            socket, task = await self.open_socket({"instance_id": "node", "token": "bad"})
            await asyncio.wait_for(task, 1)
            send.assert_awaited_once()
        self.assertEqual(socket.closed, 1008)

    async def test_takeover_cancels_old_workers_and_queued_writes(self):
        socket, _, connection = await self.connect("node-a")
        previous = self.transport.peers["1"]
        started = asyncio.Event()

        async def blocked(cid, data):
            started.set()
            await asyncio.Event().wait()

        self.transport.route("xray/sync", blocked)
        await socket.send("xray_sync", {"request_id": "slow", "data": {}})
        await asyncio.wait_for(started.wait(), 1)
        async with previous.lock:
            rpc = asyncio.create_task(self.transport.call("1", "GET", "/api/v1/agent/info"))
            await asyncio.sleep(0)
            self.assertTrue(previous.pending)
            await self.connect("node-b")
        with self.assertRaises(AgentRequestNotSent):
            await rpc
        await asyncio.wait_for(connection, 1)
        self.assertTrue(all(task.cancelled() for task in previous.workers))
        self.assertTrue(socket.outgoing.empty())

    async def test_rotation_disconnects_and_invalidates_old_token(self):
        active, _, connection = await self.connect("node")
        await clients.rotate_token(self.clients, "1")
        await asyncio.wait_for(connection, 1)
        self.assertEqual(active.closed, 1000)
        self.assertNotIn("1", self.transport.peers)
        denied, task = await self.open_socket({"token": "old-token", "instance_id": "node"})
        await asyncio.wait_for(task, 1)
        self.assert_unauthorized(denied)
        row = await clients.get(self.clients, "1")
        await self.connect("node", token=clients.agent_token(self.clients, row))

    async def test_rotation_rechecks_waiting_admission(self):
        admitted = asyncio.Event()
        resume = asyncio.Event()
        authenticate = clients.authenticate

        async def delayed(state, token):
            row = await authenticate(state, token)
            admitted.set()
            await resume.wait()
            return row

        with patch.object(clients, "authenticate", side_effect=delayed):
            socket, task = await self.open_socket({"instance_id": "node", "token": "old-token"})
            await asyncio.wait_for(admitted.wait(), 1)
            await clients.rotate_token(self.clients, "1")
            resume.set()
            await asyncio.wait_for(task, 1)
        self.assert_unauthorized(socket)
        self.assertNotIn("1", self.transport.peers)

    async def test_parallel_upgrades_ignore_drafts_and_complete_on_committed_heartbeat(self):
        tasks = TaskState(self.db)
        self.addAsyncCleanup(tasks.close)
        state = upgrades.UpgradeState(self.db, self.clients, self.transport, Mock(), Mock(), tasks)
        target = "1.2.3"
        ids = [str(i) for i in range(1, 7)]
        with Session(self.engine) as db:
            for cid in ids[2:]:
                db.add(
                    Client(id=cid, name=cid, token_hash=cid * 64, token_ciphertext="unused", runtime=ClientRuntime())
                )
            db.add(
                XrayVersion(
                    client_id="1", version=2, editor={}, config="{}", digest="b" * 64, actor="test", description="draft"
                )
            )
            required_row(db, XrayPublication, "20").status = "failed"
            db.commit()
        for cid in ids:
            self.clients.seen[cid] = time.monotonic()
            await clients.ingest(self.clients, cid, "heartbeat", {"agent_version": "1.0.0"})
        occupied, release, sent = asyncio.Event(), asyncio.Event(), asyncio.Event()
        started, dispatched = set(), set()

        async def hold(payload):
            started.add(payload["id"])
            if len(started) == 4:
                occupied.set()
            await release.wait()
            return {}

        async def call(cid, method, *args, **kwargs):
            if method == "GET":
                return {"agent_version": "1.0.0", "arch": "amd64"}
            dispatched.add(cid)
            if len(dispatched) == len(ids):
                sent.set()
            return {"failed": False}

        tasks.register("hold", hold, scope=lambda p: p["id"])
        blockers = [await tasks.enqueue("hold", "request", payload={"id": cid}) for cid in ids[:4]]
        workers = [asyncio.create_task(tasks.execute(tid)) for tid in blockers]
        manifest = {"version": target, "files": {"amd64": {"key": "shion-agent-linux-amd64-1.2.3"}}}
        try:
            await asyncio.wait_for(occupied.wait(), 2)
            with (
                patch.object(upgrades._agent_releases, "status", return_value={"latest_version": target}),
                patch.object(
                    upgrades, "release", return_value=({"config": SimpleNamespace(prefix="")}, {}, manifest)
                ) as fetch,
                patch.object(upgrades._system_storage, "download_url", return_value="https://storage.example/test"),
                patch.object(self.transport, "call", side_effect=call),
            ):
                tids = [await upgrades.enqueue(state, cid, target, None, None) for cid in ids]
                running = [asyncio.create_task(tasks.execute(tid)) for tid in tids]
                workers.extend(running)
                await asyncio.wait_for(sent.wait(), 2)
                fetch.assert_awaited_once()
                for cid in ids:
                    self.assertFalse(clients.operation_lock(self.clients, cid).locked())
                    await clients.ingest(self.clients, cid, "heartbeat", {"agent_version": "1.2.4"})
                await asyncio.wait_for(asyncio.gather(*running), 2)
                with Session(self.engine) as db:
                    self.assertEqual({required_row(db, Task, tid).status for tid in tids}, {"succeeded"})
        finally:
            release.set()
            for worker in workers[4:]:
                worker.cancel()
            await asyncio.gather(*workers, return_exceptions=True)

    async def test_reconnected_agent_still_running_previous_version_fails_fast(self):
        state = SimpleNamespace(
            transport=SimpleNamespace(peers={"1": object()}, call=AsyncMock(return_value={"agent_version": "1.0.0"}))
        )
        with patch.object(upgrades, "POLL_SECONDS", 0), self.assertRaises(TaskFailure) as caught:
            await asyncio.wait_for(upgrades.wait_for_version(state, "1", (1, 2, 3), object(), asyncio.Event()), 1)
        self.assertEqual(caught.exception.code, "agent_upgrade_rolled_back")

    async def test_upgrade_stream_and_migration_errors(self):
        path = "/api/v1/agent/master-url"
        with self.assertRaises(AgentRequestNotSent):
            await self.transport.call("1", "GET", path, migration=True)
        socket, _, _ = await self.connect("node")
        for event in ("complete", "error"):
            task = asyncio.create_task(self.transport.call("1", "POST", "/api/v1/agent/upgrade", stream=True))
            rpc = (await socket.receive())["payload"]
            self.assertTrue(rpc["stream"])
            rid = rpc["request_id"]
            for chunk in ("data: ", json.dumps({"type": event}) + "\n\n"):
                await socket.send("rpc_stream_data", {"request_id": rid, "data": chunk})
            await socket.send("rpc_reply", {"request_id": rid, "status": 200})
            self.assertEqual(await task, {"complete": event == "complete", "failed": event == "error"})
            self.assertFalse(self.transport.peers["1"].streams)
        task = asyncio.create_task(self.transport.call("1", "POST", path, migration=True))
        rid = (await socket.receive())["payload"]["request_id"]
        await socket.send("rpc_reply", {"request_id": rid, "status": 409, "body": {"code": "restart_pending"}})
        with self.assertRaises(MigrationRejected) as error:
            await task
        self.assertEqual(error.exception.code, "restart_pending")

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
            rpc = asyncio.create_task(self.transport.call("1", "GET", "/api/v1/agent/info"))
            request_id = (await socket.receive())["payload"]["request_id"]
            await socket.send("rpc_reply", {"request_id": request_id, "status": 200, "body": {"ok": True}})
            self.assertEqual(await rpc, {"ok": True})
            await socket.send("heartbeat", {})
            self.assertEqual((await socket.receive())["type"], "heartbeat_ack")
            self.assertEqual(maximum, 2)
            await socket.close()
            await asyncio.wait_for(connection, 1)
            self.assertEqual(active, 0)
            self.assertEqual(cancelled, 2)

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
        peer = PeerState(AsyncMock())
        peer.send = AsyncMock()
        for payload in (None, {"request_id": 7}, {"request_id": ""}, {"request_id": "a" * 129}):
            await self.transport.exchange_probe(peer, "1", "probe_sync", payload)
            result = peer.send.call_args.args[1]
            self.assertEqual(result["result"], "rejected")
            self.assertNotIn("request_id", result)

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
        self.assertEqual((await clients.authenticate(self.clients, "old-token")).id, "1")

    async def test_rotate_route_record_audit(self):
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

                complete.assert_awaited_once()

    async def test_master_probe_requires_enabled_bearer_and_matching_target(self):
        app = FastAPI()
        app.include_router(master_migration.remote_router, prefix="/api/v1")
        app.dependency_overrides[deps.migration_state] = lambda: self.migration
        register_exception_handlers(app)
        self.migration.base_path = "/panel"
        self.enterContext(patch.object(migration, "public_url", return_value="https://master.test/"))
        payload = {"target_digest": migration.url_digest("https://master.test/panel")}
        path = "/api/v1/remote/master-probe"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://master.test") as http:
            for auth in ("", "Basic token", "Bearer bad", "Bearer old-token extra"):
                response = await http.post(path, json=payload, headers={"Authorization": auth})
                self.assertEqual(response.status_code, 401)
            http.headers["Authorization"] = "Bearer old-token"
            response = await http.post(path, json=payload)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"ok": True})
            response = await http.post(path, json={"target_digest": "0" * 64})
            self.assertEqual(response.status_code, 409)
            with Session(self.engine) as session:
                required_row(session, Client, "1").enabled = False
                session.commit()
            self.assertEqual((await http.post(path, json=payload)).status_code, 401)
