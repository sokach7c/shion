"""WebSocket v5 protocol plus console contracts; no listener/network."""

import asyncio
import json
from datetime import UTC, datetime
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request
from monitoring_support import MonitoringCase
from sqlalchemy import select

from app.api.exceptions import register_exception_handlers
from app.api.v1 import alerts, deps, metrics, xray
from app.common.errors import Forbidden, Invalid
from app.models import Log, MetricIngestState
from app.schemas.alerts import RuleInput
from app.schemas.monitoring import MonitoringSettings
from app.services.observability import metrics as service
from app.services.observability import settings


class ProbeSocket:
    def __init__(self, client=None):
        self.client = client
        self.headers = {}
        self.incoming = asyncio.Queue()
        self.outgoing = asyncio.Queue()
        self.closed = None

    async def accept(self):
        pass

    async def close(self, code=1000):
        if self.closed is None:
            self.closed = code
            await self.incoming.put(None)

    async def receive_text(self):
        value = await self.incoming.get()
        if value is None:
            raise ConnectionError("offline test finished")
        return value

    async def send_text(self, value):
        if self.closed is not None:
            raise ConnectionError("socket closed")
        await self.outgoing.put(json.loads(value))

    async def send(self, kind, payload):
        await self.incoming.put(json.dumps({"type": kind, "payload": payload}))

    async def receive(self):
        return await asyncio.wait_for(self.outgoing.get(), timeout=5)


class ProbeAPITests(MonitoringCase):
    async def test_ws_handshake_report_and_revision_push(self):
        socket = ProbeSocket()
        connection = asyncio.create_task(self.transport.websocket(socket))
        try:
            await socket.send("auth", {"token": self.token, "instance_id": "probe-ws"})
            self.assertEqual((await socket.receive())["type"], "auth_result")
            await socket.send("probe_sync", {"version": 5, "request_id": "ws-sync", "capabilities": ["system"]})
            config = await socket.receive()
            self.assertEqual(config["type"], "probe_config")
            self.assertEqual(config["payload"]["request_id"], "ws-sync")
            epoch = str(uuid4())
            await socket.send(
                "probe_report",
                {
                    "version": 5,
                    "request_id": "first",
                    "report_epoch": epoch,
                    "config_revision": self.revision,
                    "points": [self.point()],
                },
            )
            self.assertEqual(
                await socket.receive(),
                {
                    "type": "probe_report_result",
                    "payload": {"version": 5, "request_id": "first", "result": "accepted"},
                },
            )
            applied = await service.config(self.metrics, "1")
            self.assertEqual(applied["applied_revision"], self.revision)
            self.assertEqual(applied["group_status"]["apply"], "applied")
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
                    "config_revision": self.revision,
                    "points": [],
                },
            )
            self.assertEqual((await socket.receive())["payload"]["result"], "config_stale")
            await socket.send("heartbeat", {})
            self.assertEqual((await socket.receive())["type"], "heartbeat_ack")
            async with self.db.session() as session:
                state = (
                    await session.scalars(select(MetricIngestState).where(MetricIngestState.client_id == "1"))
                ).one()
                self.assertEqual(state.report_epoch, epoch)
                self.assertIsNone(state.applied_revision)
        finally:
            await socket.incoming.put(None)
            await asyncio.wait_for(connection, timeout=5)

    async def test_heartbeat_and_xray_survive_probe_backlog(self):
        async def stalled_probe(client_id, payload):
            await asyncio.Event().wait()

        async def sync(client_id, payload):
            return {"ok": True}

        self.transport.reports.update({"probe/sync": stalled_probe, "xray/sync": sync})
        socket = ProbeSocket()
        connection = asyncio.create_task(self.transport.websocket(socket))
        try:
            await socket.send("auth", {"token": self.token, "instance_id": "busy-probe"})
            self.assertEqual((await socket.receive())["type"], "auth_result")
            for index in range(100):
                await socket.send("probe_sync", {"version": 5, "request_id": str(index), "capabilities": []})
            await socket.send("xray_sync", {"request_id": "xray", "data": {}})
            await socket.send("heartbeat", {})
            replies = {}
            async with asyncio.timeout(5):
                while not {"heartbeat_ack", "xray_sync_reply", "probe_config"} <= replies.keys():
                    reply = await socket.receive()
                    replies[reply["type"]] = reply["payload"]
            self.assertEqual(replies["xray_sync_reply"], {"request_id": "xray", "status": 200, "data": {"ok": True}})
            self.assertEqual(replies["probe_config"], {"version": 5, "request_id": "99", "result": "backpressure"})
        finally:
            await socket.incoming.put(None)
            await asyncio.wait_for(connection, timeout=5)

    async def test_protocol_rejection_and_graceful_drain_do_not_confirm_config(self):
        with self.assertRaises(Invalid) as malformed:
            await self.dispatch(
                "report",
                report_epoch=self.epoch,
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
            self.assertIsNone(state.committed_at)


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
                invalid_policy = {
                    **policy,
                    "metrics": {**policy["metrics"], "overrides": {"network.rx.total": {"retention_days": 5}}},
                }
                response = await http.put("/settings/monitoring/storage", json=invalid_policy)
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["error_code"], "invalid_metric_retention")
                for url, payload in [
                    ("/settings/monitoring", sampling),
                    ("/settings/monitoring/storage", policy),
                    ("/settings/monitoring/probes", {"province": None, "engine": "tcp_connect"}),
                ]:
                    response = await http.put(url, json=payload)
                    self.assertEqual(response.status_code, 200, response.text)
                config = await self.dispatch("sync")
                self.revision = config["config_revision"]
                await self.report([])
                query = {
                    "client_ids": ["1"],
                    "names": ["network.rx.total"],
                    "start": self.at.isoformat(),
                    "end": datetime.now(UTC).isoformat(),
                }
                response = await http.post("/monitoring/query", json=query)
                self.assertEqual(response.status_code, 200, response.text)
                history = response.json()["data"]
                self.assertEqual(history["items"], [])
                self.assertEqual(history["availability"][0]["reason"], "retention_disabled")
                query.update(names=["cpu.usage", "network.rx.delta"], aggregations=["sum"])
                response = await http.post("/monitoring/query", json=query)
                points = {p["name"]: p for p in response.json()["data"]["items"]}
                self.assertEqual(points["cpu.usage"]["sum"], "90")
                self.assertIsNone(points["network.rx.delta"]["sum"])
                self.assertNotIn("avg", points["cpu.usage"])
                bodies = [
                    ("/monitoring/clients/latest", {"client_ids": ["1"]}),
                    ("/monitoring/clients/traffic", {"client_ids": ["1"]}),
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
