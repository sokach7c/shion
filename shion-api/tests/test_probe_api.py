"""Real encrypted HTTP/WS v5 protocol plus console contracts; no listener/network."""

import asyncio
import base64
import json
from datetime import UTC, datetime
from unittest.mock import patch
from uuid import uuid4

import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import FastAPI, Request
from monitoring_support import MonitoringCase
from sqlalchemy import select

from app.api.exceptions import register_exception_handlers
from app.api.v1 import alerts, clients, deps, metrics, xray
from app.common.errors import Forbidden, Invalid
from app.models import Log, MetricIngestState
from app.schemas.alerts import RuleInput
from app.schemas.monitoring import MonitoringSettings
from app.services.fleet.channel import Channel, encoded, push_aad, push_identity, raw
from app.services.fleet.transport import PROBE_LIMIT, USER_AGENT, pack
from app.services.observability import metrics as service
from app.services.observability import settings
from tests.support import http_proof


def agent_channel(private, master):
    public = raw(private.public_key())
    material = HKDF(algorithm=hashes.SHA256(), length=88, salt=public + master, info=b"securechan-v1").derive(
        private.exchange(X25519PublicKey.from_public_bytes(master))
    )
    channel = Channel.__new__(Channel)
    channel.tx, channel.rx = AESGCM(material[32:64]), AESGCM(material[:32])
    channel.tx_nonce, channel.rx_nonce = material[76:88], material[64:76]
    channel.sequence, channel.high, channel.seen = 0, 0, set()
    return channel


class ProbeSocket:
    def __init__(self):
        self.private = X25519PrivateKey.generate()
        self.headers = {"user-agent": USER_AGENT}
        self.incoming = asyncio.Queue()
        self.outgoing = asyncio.Queue()
        self.channel = None
        self.master = None

    async def accept(self):
        pass

    async def close(self, **kwargs):
        pass

    async def receive_text(self):
        return json.dumps(
            {"type": "key_exchange", "payload": {"agent_ephemeral_pub": encoded(raw(self.private.public_key()))}}
        )

    async def send_json(self, value):
        self.master = value["payload"]
        self.channel = agent_channel(self.private, base64.b64decode(self.master["master_ephemeral_pub"]))
        await self.outgoing.put(value)

    async def receive_bytes(self):
        value = await self.incoming.get()
        if value is None:
            raise ConnectionError("offline test finished")
        return value

    async def send_bytes(self, value):
        assert self.channel is not None
        await self.outgoing.put(json.loads(self.channel.decrypt(value)))

    async def send(self, kind, payload):
        assert self.channel is not None
        await self.incoming.put(self.channel.encrypt(pack({"type": kind, "payload": payload})))

    async def receive(self):
        return await asyncio.wait_for(self.outgoing.get(), timeout=5)


class ProbeAPITests(MonitoringCase):
    def app(self):
        app = FastAPI()
        app.state.resources = self.resources
        app.include_router(clients.remote_router, prefix="/api/v1")
        app.include_router(metrics.remote_router, prefix="/api/v1")
        register_exception_handlers(app)
        return app

    async def test_http_handshake_and_all_actions_share_one_healthy_session(self):
        app = self.app()
        private = X25519PrivateKey.generate()
        headers = {"User-Agent": USER_AGENT, "Authorization": http_proof(self.token)}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test", headers=headers
        ) as http:
            response = await http.post(
                "/api/v1/remote/probe/sync",
                content=pack({}),
                headers={
                    "X-Key-Exchange": encoded(raw(private.public_key())),
                    "Authorization": http_proof(self.token, raw(private.public_key())),
                },
            )
            self.assertEqual(response.status_code, 412)
            identity = push_identity("probe-http", "a" * 64)
            handshake = await http.post(
                "/api/v1/remote/heartbeat",
                content=pack({"handshake": True, "instance_id": "probe-http", "machine_id": "a" * 64}),
                headers={
                    "X-Key-Exchange": encoded(raw(private.public_key())),
                    "X-Push-Identity": identity,
                    "Authorization": http_proof(self.token, raw(private.public_key()) + identity.encode()),
                },
            )
            self.assertEqual(handshake.status_code, 200)
            public, signature = handshake.headers["x-key-exchange"].split("|")
            self.transport.identity.public_key().verify(base64.b64decode(signature), base64.b64decode(public))
            channel = agent_channel(private, base64.b64decode(public))
            shared = self.transport.push_channels["1"].channel

            async def exchange(action, payload):
                kind = "probe/" + action
                request = channel.encrypt(
                    pack({"version": 5, "request_id": "http-" + action, **payload}), push_aad(kind, identity)
                )
                result = await http.post(
                    "/api/v1/remote/probe/" + action,
                    content=request,
                    headers={"X-Encrypted": "1"},
                )
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(result.headers["x-encrypted"], "1")
                return json.loads(channel.decrypt(result.content, push_aad(kind, identity, request)))

            config = await exchange("sync", {"capabilities": ["system"]})
            self.assertEqual(
                set(config),
                {
                    "request_id",
                    "version",
                    "config_revision",
                    "report_epoch",
                    "groups",
                    "user_details",
                    "speed_interval_seconds",
                    "report_interval_seconds",
                    "system_interval_seconds",
                    "probe_interval_seconds",
                    "targets",
                },
            )
            self.assertEqual(
                {
                    key: config[key]
                    for key in (
                        "speed_interval_seconds",
                        "report_interval_seconds",
                        "system_interval_seconds",
                        "probe_interval_seconds",
                    )
                },
                {
                    "speed_interval_seconds": 3,
                    "report_interval_seconds": 5,
                    "system_interval_seconds": 10,
                    "probe_interval_seconds": 180,
                },
            )
            epoch = str(uuid4())
            self.assertEqual(
                (await exchange("epoch", {"report_epoch": epoch, "expected_epoch": self.epoch}))["result"], "registered"
            )
            self.assertEqual(
                (await exchange("applied", {"config_revision": config["config_revision"], "status": "applied"}))[
                    "result"
                ],
                "accepted",
            )
            data = {
                "report_epoch": epoch,
                "config_revision": config["config_revision"],
                "sequence": "1",
                "points": [self.point()],
            }
            self.assertEqual((await exchange("report", data))["result"], "accepted")
            self.assertEqual((await exchange("report", data))["result"], "duplicate")
            self.assertIs(shared, self.transport.push_channels["1"].channel)
            oversized = await http.post(
                "/api/v1/remote/probe/report", content=b"x" * (PROBE_LIMIT + 26), headers={"X-Encrypted": "1"}
            )
            self.assertEqual(oversized.status_code, 413)
            self.assertIs(shared, self.transport.push_channels["1"].channel)
            # Authentication must precede parsing even for a malformed encrypted body.
            denied = await http.post(
                "/api/v1/remote/probe/report", content=b"invalid", headers={"Authorization": "Bearer invalid"}
            )
            self.assertEqual(denied.status_code, 401)
            self.assertIs(shared, self.transport.push_channels["1"].channel)

    async def test_ws_handshake_report_and_revision_push_without_second_http_channel(self):
        socket = ProbeSocket()
        connection = asyncio.create_task(self.transport.websocket(socket))
        try:
            exchange = await socket.receive()
            proof = exchange["payload"]
            self.transport.identity.public_key().verify(
                base64.b64decode(proof["signature"]), base64.b64decode(proof["master_ephemeral_pub"])
            )
            await socket.send("auth", {"token": self.token, "instance_id": "probe-ws", "machine_id": "a" * 64})
            self.assertEqual((await socket.receive())["type"], "auth_result")
            await socket.send("probe_sync", {"version": 5, "request_id": "ws-sync", "capabilities": ["system"]})
            config = await socket.receive()
            self.assertEqual(config["type"], "probe_config")
            self.assertEqual(config["payload"]["request_id"], "ws-sync")
            epoch = str(uuid4())
            messages = [
                (
                    "probe_epoch",
                    {"report_epoch": epoch, "expected_epoch": self.epoch},
                    "probe_epoch_result",
                    "registered",
                ),
                (
                    "probe_config_applied",
                    {"config_revision": self.revision, "status": "applied"},
                    "probe_config_applied_result",
                    "accepted",
                ),
                (
                    "probe_report",
                    {
                        "report_epoch": epoch,
                        "sequence": "1",
                        "config_revision": self.revision,
                        "points": [self.point()],
                    },
                    "probe_report_result",
                    "accepted",
                ),
            ]
            for kind, payload, reply_kind, result in messages:
                await socket.send(kind, {"version": 5, "request_id": kind, **payload})
                reply = await socket.receive()
                self.assertEqual(reply["type"], reply_kind)
                self.assertEqual(reply["payload"]["result"], result)
                self.assertEqual(reply["payload"]["request_id"], kind)
            previous = await settings.sampling(self.db)
            await settings.update_sampling(
                self.metrics, MonitoringSettings.model_validate({**previous, "system_interval_seconds": 15})
            )
            self.assertEqual((await socket.receive())["type"], "probe_config_changed")
            await socket.send("probe_sync", {"version": 5, "request_id": "new-config", "capabilities": []})
            new_config = (await socket.receive())["payload"]
            self.assertNotEqual(new_config["config_revision"], self.revision)
            await socket.send(
                "probe_report",
                {
                    "version": 5,
                    "request_id": "old-config",
                    "report_epoch": epoch,
                    "sequence": "2",
                    "config_revision": self.revision,
                    "points": [],
                },
            )
            self.assertEqual((await socket.receive())["payload"]["result"], "config_stale")
            await socket.send("heartbeat", {})
            self.assertEqual((await socket.receive())["type"], "heartbeat_ack")
            self.assertNotIn("1", self.transport.push_channels)
            async with self.db.session() as session:
                state = (
                    await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))
                ).one()
                self.assertEqual(state.last_sequence, 1)
        finally:
            await socket.incoming.put(None)
            await asyncio.wait_for(connection, timeout=5)

    async def test_protocol_rejection_and_graceful_drain_do_not_commit_a_sequence(self):
        with self.assertRaises(Invalid) as malformed:
            await self.dispatch(
                "report",
                report_epoch=self.epoch,
                sequence="1",
                config_revision=self.revision,
                points=[self.point(name="unsupported.metric")],
            )
        self.assertEqual(getattr(malformed.exception, "code", None), "invalid_probe_message")
        self.metrics.pending = 1
        self.metrics.drained.clear()
        closing = asyncio.create_task(service.close(self.metrics))
        await asyncio.sleep(0)
        self.assertFalse(closing.done())
        self.assertEqual((await self.report([]))["result"], "backpressure")
        self.metrics.pending = 0
        self.metrics.drained.set()
        await closing
        async with self.db.session() as session:
            state = (await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))).one()
            self.assertIsNone(state.last_sequence)


class ConsoleAPITests(MonitoringCase):
    async def test_all_console_paths_return_declared_shapes_and_audit_rule_targets(self):
        app = FastAPI()
        app.state.resources = self.resources
        for router in (metrics.router, metrics.settings_router, alerts.router, xray.router):
            app.include_router(router, prefix="/api/v1")
        register_exception_handlers(app)

        async def admin(request: Request):
            request.state.authenticated_claims = {"sub": "201", "user": {"username": "admin"}}
            return request.state.authenticated_claims

        app.dependency_overrides[deps.require_admin] = admin
        await self.report([self.counter(), self.counter("xray.inbound.uplink.total", tags={"object_id": "102"})])
        await self.report([self.point(value="90", seconds=3)])
        await alerts.service.save(
            self.alerts,
            RuleInput(
                name="event-rule",
                metric="cpu.usage",
                enabled=True,
                threshold="80",
                duration=0,
                recovery=0,
                client_ids=["1"],
            ),
        )
        await alerts.service.evaluate(self.alerts)
        event_id = (await alerts.service.listing(self.alerts, events=True))["items"][0]["id"]
        runtime = {"running_version": 1, "publication": {"version": 1}, "runtime": {"running": True}}
        with patch("app.services.observability.metrics._xray_service.get_state", return_value=runtime):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test/api/v1") as http:
                endpoints = [
                    "/settings/monitoring",
                    "/settings/monitoring/probes",
                    "/settings/monitoring/storage",
                    "/monitoring/catalog",
                    "/monitoring/maintenance",
                    "/monitoring/clients/1/config",
                    "/monitoring/clients/1/summary",
                    "/monitoring/clients/1/history",
                    "/monitoring/user-traffic",
                    "/monitoring/clients/1/inbounds/102/users/201/history",
                    "/clients/1/xray/metrics/summary",
                    "/alerts/metrics",
                    "/alerts/rules",
                    "/alerts/events",
                    "/alerts/templates",
                    "/alerts/events/" + event_id,
                ]
                for url in endpoints:
                    with self.subTest(url=url):
                        response = await http.get(url)
                        self.assertEqual(response.status_code, 200, response.text)
                        self.assertEqual(set(response.json()), {"data"})
                sampling = (await http.get("/settings/monitoring")).json()["data"]
                policy = (await http.get("/settings/monitoring/storage")).json()["data"]
                for url, payload in [
                    ("/settings/monitoring", sampling),
                    ("/settings/monitoring/storage", policy),
                    ("/settings/monitoring/probes", {"province": None, "engine": "tcp_connect"}),
                ]:
                    response = await http.put(url, json=payload)
                    self.assertEqual(response.status_code, 200, response.text)
                config = await self.dispatch("sync")
                self.revision = config["config_revision"]
                await self.dispatch("applied", config_revision=self.revision, status="applied")
                bodies = [
                    ("/monitoring/clients/latest", {"client_ids": ["1"]}),
                    ("/monitoring/clients/traffic", {"client_ids": ["1"]}),
                    (
                        "/monitoring/query",
                        {
                            "client_ids": ["1"],
                            "names": ["network.rx.total"],
                            "start": self.at.isoformat(),
                            "end": datetime.now(UTC).isoformat(),
                        },
                    ),
                    ("/monitoring/clients/1/display-reset", None),
                    ("/clients/1/xray/metrics/display-reset", {"scope": "inbound", "object_id": "102"}),
                    ("/alerts/templates/preview", {"templates": {}, "phase": "trigger"}),
                ]
                for url, payload in bodies:
                    response = await http.post(url, json=payload)
                    self.assertEqual(response.status_code, 200, response.text)
                response = await http.post("/alerts/rules", json={"name": "console-rule", "metric": "cpu.usage"})
                self.assertEqual(response.status_code, 201, response.text)
                rule = response.json()["data"]
                update = {
                    k: v
                    for k, v in rule.items()
                    if k not in {"id", "created_at", "updated_at", "evaluation_status", "active_count"}
                }
                update["name"] = "renamed"
                response = await http.put("/alerts/rules/" + rule["id"], json=update)
                self.assertEqual(response.status_code, 200, response.text)
                revision = response.json()["data"]["revision"]
                deleted = await http.delete("/alerts/rules/" + rule["id"], params={"revision": revision})
                self.assertEqual(deleted.status_code, 200, deleted.text)
        async with self.db.session() as session:
            logs = list(
                await session.scalars(select(Log).where(Log.action.in_(["alerts.rules.update", "alerts.rules.delete"])))
            )
            self.assertEqual(len(logs), 2)
            self.assertTrue(all(row.target_id == rule["id"] and row.status == "succeeded" for row in logs))
        self.assertNotIn("/api/v1/monitoring/latest", app.openapi()["paths"])
        self.assertNotIn("/api/v1/monitoring/raw", app.openapi()["paths"])

    async def test_every_console_route_declares_admin_before_audit_and_denies_nonadmin(self):
        from app.api.audit import AuditedRoute, audit_intent

        app = FastAPI()
        for router in (metrics.router, metrics.settings_router, alerts.router):
            for route in router.routes:
                assert isinstance(route, AuditedRoute)
                dependencies = [dep.call for dep in route.dependant.dependencies]
                self.assertLess(dependencies.index(deps.require_admin), dependencies.index(audit_intent))
                self.assertIsNotNone(route.response_model)
            app.include_router(router, prefix="/api/v1")
        register_exception_handlers(app)

        def reject():
            raise Forbidden("没有系统管理权限")

        app.dependency_overrides[deps.require_admin] = reject
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            for url in ("/api/v1/settings/monitoring", "/api/v1/alerts/rules"):
                self.assertEqual((await http.get(url)).status_code, 403)
