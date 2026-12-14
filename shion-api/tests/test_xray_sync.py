"""Agent ↔ master Xray exchange, observation, scheduling and pull/push channels."""

import asyncio
import copy
import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock, patch

import httpx
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session
from support import DomainCase, MemoryCase, production_authorization, required_row

from app.common.errors import Conflict
from app.models import (
    Client,
    ClientAuthorization,
    ClientRuntime,
    Task,
    XrayPublication,
    XrayVersion,
)
from app.schemas.authorization import LeaseSettings
from app.schemas.persistent_settings import GeoDataSetting
from app.services.fleet import clients, config_sync, upgrades
from app.services.fleet.channel import Channel, encoded, push_aad, push_identity, raw
from app.services.fleet.transport import (
    PULL_PROOF_REQUEST,
    USER_AGENT,
    AgentResponseError,
    PushChannelState,
    pack,
    pull_proof,
    unpack,
)
from app.services.system.settings import read_setting, write_setting
from app.services.xray import policies as authorization
from app.services.xray import service as xray


class ExchangeTests(MemoryCase):
    async def test_ledger_ack_follows_ingest_without_mutating_grant(self):
        _, ingest, grant = self.exchange_mocks()
        payload = {"state": self.status(), "usage": {"sequence": "44", "ledger_ack_supported": True}}
        result = await xray.exchange(self.state, "1", payload)
        self.assertEqual(result["authorization"], {"revision": "g1", "ledger_ack": "44"})
        self.assertEqual(grant.return_value, {"revision": "g1"})
        ingest.side_effect = Conflict("rejected")
        self.assertIsNone((await xray.exchange(self.state, "1", payload))["authorization"])

    async def test_control_observes_only_state_with_matching_receipt(self):
        _, ingest, grant = self.exchange_mocks()
        for action in ("start", "stop", "restart"):
            running = action != "stop"
            task = asyncio.create_task(xray.control(self.state, {"client_id": "1", "action": action}))
            await asyncio.sleep(0)
            first = await xray.exchange(self.state, "1", {"state": self.status(running=not running)})
            command = first["command"]
            assert isinstance(command, dict)
            await xray.exchange(self.state, "1", {"state": self.status(), "receipt": {"id": "wrong", "success": True}})
            self.assertFalse(task.done())
            await xray.exchange(
                self.state,
                "1",
                {
                    "state": self.status(running=running, stopped=not running),
                    "receipt": {"id": command["id"], "success": True},
                },
            )
            self.assertEqual((await task)["running"], running)
            self.assertEqual(self.state.observed["1"][1]["running"], running)
        ingest.assert_not_awaited()
        grant.assert_not_awaited()

    async def test_busy_exchange_does_not_observe_ingest_or_mark_success(self):
        _, ingest, grant = self.exchange_mocks()
        with patch.object(xray, "observe") as observe:
            async with xray.lock(self.state, "1"):
                result = await asyncio.wait_for(xray.exchange(self.state, "1", {"state": self.status()}), 1)
        self.assertEqual(result, {"geodata": None})
        observe.assert_not_awaited()
        ingest.assert_not_awaited()
        grant.assert_not_awaited()
        self.assertNotIn("1", self.state.sync_success)

    async def test_waiting_command_is_delivered_once_and_receipt_wakes_locked_caller(self):
        _, ingest, grant = self.exchange_mocks()
        queued = asyncio.Event()

        async def caller():
            async with xray.lock(self.state, "1"):
                queued.set()
                return await xray._await_command(
                    self.state,
                    "1",
                    "operation",
                    1,
                    diagnostic={"payload": {"kind": "geodata", "payload": {"id": "123", "action": "receipt"}}},
                )

        task = asyncio.create_task(caller())
        await queued.wait()
        first = await xray.exchange(self.state, "1", {"state": self.status()})
        command = first["command"]
        assert isinstance(command, dict)
        self.assertEqual(command["action"], "operation")
        again = await xray.exchange(self.state, "1", {"state": self.status()})
        self.assertNotIn("command", again)
        receipt = {"id": command["id"], "success": True, "result": {"confirmed": True}}
        response = await xray.exchange(self.state, "1", {"state": self.status(), "receipt": receipt})
        self.assertEqual(response["acknowledged_receipt"], receipt["id"])
        self.assertEqual(await task, {"confirmed": True})
        ingest.assert_not_awaited()
        grant.assert_not_awaited()
        self.assertNotIn("1", self.state.commands)
        self.assertNotIn("1", self.state.sync_success)

    async def test_concurrent_exchange_never_writes_ledger_twice(self):
        _, ingest, _ = self.exchange_mocks()
        entered, release = asyncio.Event(), asyncio.Event()

        async def blocked(*args):
            self.assertTrue(xray.lock(self.state, "1").locked())
            entered.set()
            await release.wait()

        ingest.side_effect = blocked
        first = asyncio.create_task(xray.exchange(self.state, "1", {"state": self.status()}))
        await asyncio.wait_for(entered.wait(), 1)
        second = await asyncio.wait_for(xray.exchange(self.state, "1", {"state": self.status()}), 1)
        self.assertNotIn("authorization", second)
        self.assertNotIn("1", self.state.sync_success)
        release.set()
        result = await first
        self.assertEqual(result["authorization"], {"revision": "g1"})
        ingest.assert_awaited_once()
        self.assertIn("1", self.state.sync_success)

    async def test_recovery_or_failed_response_does_not_mark_grant_delivered(self):
        _, ingest, grant = self.exchange_mocks()
        ingest.return_value = {"recovery_id": "r1"}
        result = await xray.exchange(self.state, "1", {"state": self.status()})
        self.assertEqual(result["ledger_recovery"], {"recovery_id": "r1"})
        self.assertIsNone(result["authorization"])
        grant.assert_not_awaited()
        self.assertNotIn("1", self.state.sync_success)
        ingest.return_value = None
        with patch.object(xray, "notification_in_session", side_effect=RuntimeError("db offline")):
            with self.assertRaises(RuntimeError):
                await xray.exchange(self.state, "1", {"state": self.status()})
        self.assertNotIn("1", self.state.sync_success)

    async def test_lock_acquired_during_geo_read_is_rechecked(self):
        geo, ingest, _ = self.exchange_mocks()
        operation = xray.lock(self.state, "1")

        async def configuration(*args):
            await operation.acquire()
            return {}

        geo.side_effect = configuration
        try:
            result = await xray.exchange(self.state, "1", {"state": self.status(), "geodata_needed": ["geoip"]})
        finally:
            operation.release()
        self.assertNotIn("authorization", result)
        ingest.assert_not_awaited()


class ObserveTests(MemoryCase):
    async def test_retired_pending_does_not_confirm_unapplied_revision(self):
        status = self.status(desired_revision="10", retired_revision="10", publication_stage="retired")
        await xray.observe(self.state, "1", status)
        with Session(self.engine) as session:
            publication = required_row(session, XrayPublication, "10")
            self.assertTrue(publication.report["delivery_retired"])
            self.assertEqual(publication.status, "superseded")

    async def test_reject_invalid_receipts_and_recover_from_contradiction(self):
        for changes in (
            {"authorization_until": {}},
            {"authorization_until": "2030-01-01T00:00:00"},
            {"core_version": ["test"]},
            {"core_version": "a" * 65},
            {"sync_status": "applying"},
            {"sync_status": "failed", "publication_stage": "failed", "received_hash": "b" * 64},
            {"sync_status": "applying", "publication_stage": "failed", "received_hash": "a" * 64},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                await xray.observe(self.state, "1", self.status(desired_revision="10", **changes))
        with Session(self.engine) as session:
            publication = required_row(session, XrayPublication, "10")
            self.assertEqual(publication.status, "pending")
            publication.status, publication.report = "failed", {"publication_stage": "failed"}
            session.commit()
        await xray.observe(
            self.state,
            "1",
            self.status(
                desired_revision="10",
                cached_revision="10",
                applied_revision="10",
                running=True,
                stopped=False,
                sync_status="applied",
                publication_stage="applied",
                config_hash="a" * 64,
                received_hash="a" * 64,
            ),
        )
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").status, "applied")

    async def test_unchanged_and_volatile_heartbeats_only_open_read_sessions(self):
        status = self.status(authorization_until="2030-01-01T08:00:00+08:00")
        await xray.observe(self.state, "1", status)
        self.sessions.clear()
        for _ in range(5):
            await xray.observe(self.state, "1", status)
        await xray.observe(self.state, "1", {**status, "authorization_until": "2030-01-02T00:00:00Z"})
        self.assertEqual(self.sessions, [(False, None)] * 6)
        self.assertEqual(self.state.observed["1"][1]["authorization_until"], "2030-01-02T00:00:00.000Z")
        with Session(self.engine) as session:
            self.assertEqual(
                required_row(session, XrayPublication, "10").report["runtime"]["authorization_until"],
                "2030-01-01T00:00:00.000Z",
            )

    async def test_stable_change_and_expired_interval_persist(self):
        await xray.observe(self.state, "1", self.status(authorization_until="2030-01-01T00:00:00Z"))
        for status in (
            self.status(core_version="26.11.9"),
            self.status(core_version="26.11.9", authorization_until="2030-01-02T00:00:00Z"),
        ):
            self.state.persisted_reports["1"] = ("10", time.monotonic() - 61)
            self.sessions.clear()
            await xray.observe(self.state, "1", status)
            self.assertEqual(self.sessions, [(False, None), (True, "client:1")])
        with Session(self.engine) as session:
            self.assertEqual(
                required_row(session, XrayPublication, "10").report["runtime"]["authorization_until"],
                "2030-01-02T00:00:00.000Z",
            )

    async def test_publication_is_revalidated_under_write_transaction(self):
        original = xray._observed_publication
        calls = 0

        async def reread(session, cid, clean, data):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise ValueError("target changed; invalid confirmation")
            return await original(session, cid, clean, data)

        with patch.object(xray, "_observed_publication", side_effect=reread), self.assertRaises(ValueError):
            await xray.observe(self.state, "1", self.status())
        self.assertEqual(calls, 2)
        self.assertNotIn("1", self.state.persisted_reports)
        self.assertNotIn("1", self.state.observed)
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").report, {})

    async def test_failed_commit_does_not_advance_persistence_clock(self):
        self.fail_commit = True
        with self.assertRaises(RuntimeError):
            await xray.observe(self.state, "1", self.status())
        self.assertNotIn("1", self.state.persisted_reports)


class SchedulingTests(MemoryCase):
    async def test_only_stale_reachable_online_nodes_get_fallback(self):
        now = time.monotonic()
        self.state.observed = {"fresh": (now, {}), "stale": (now - 61, {}), "retry": (now - 61, {})}
        self.state.fallback_sync_at["retry"] = now - 10
        self.transport.peers["stale"] = object()
        rows = [
            {"id": cid, "online": online, "enabled": enabled, "agent_address": address}
            for cid, online, enabled, address in (
                ("fresh", True, True, "http://agent"),
                ("stale", True, True, None),
                ("retry", True, True, "http://agent"),
                ("unreachable", True, True, None),
                ("offline", False, True, "http://agent"),
                ("disabled", True, False, "http://agent"),
            )
        ]
        with (
            patch.object(clients, "list_items", return_value=rows),
            patch.object(xray, "notify_pending") as notify,
            patch.object(xray, "sync") as sync,
        ):
            await config_sync.synchronize(self.state)
        notify.assert_awaited_once_with(self.state)
        sync.assert_awaited_once_with(self.state, "stale", fallback=True)

    async def test_inbound_geoip_drives_first_sync_and_diagnosis(self):
        await write_setting(self.db, "geodata.config", GeoDataSetting(revision="initialized"))
        with Session(self.engine) as session:
            target = required_row(session, XrayVersion, "101")
            target.editor = {
                "inbounds": [
                    {"enable": True, "ipFilter": {"mode": "allow", "entries": ["geoip:cn", "192.0.2.1/32"]}},
                    {"enable": True, "ipFilter": {"mode": "deny", "entries": ["geoip:jp", "geoip:cn"]}},
                    {"enable": False, "ipFilter": {"mode": "deny", "entries": ["geoip:us"]}},
                ]
            }
            session.commit()
        self.exchange_mocks()
        self.transport.call = AsyncMock(return_value=self.status())
        await xray.sync(self.state, "1")
        self.assertEqual(self.transport.call.await_args_list[0].args[1:3], ("POST", "/api/v1/operations/geodata"))
        state = await xray.get_state(self.state, "1")
        self.assertEqual(state["geodata_required"], {"geoip": ["CN", "JP"]})
        self.assertFalse(state["geodata_ready"])

    async def test_failed_fallback_is_throttled_and_busy_lock_is_not_queued(self):
        self.transport.call = AsyncMock(side_effect=ConnectionError("offline"))
        with patch.object(xray._geodata_service, "agent_configuration", return_value={}):
            await xray.sync(self.state, "1", fallback=True)
            await xray.sync(self.state, "1", fallback=True)
        self.transport.call.assert_awaited_once()
        self.state.fallback_sync_at.clear()
        async with xray.lock(self.state, "1"):
            await asyncio.wait_for(xray.sync(self.state, "1", fallback=True), 1)
        self.transport.call.assert_awaited_once()

    async def test_authorization_rpc_failure_does_not_fallback_to_managed_lease(self):
        async def call(cid, method, path, *args, **kwargs):
            if path.endswith("/authorization"):
                if method == "POST":
                    raise Conflict("offline", code="agent_offline")
                return {}
            return self.status()

        self.transport.call = AsyncMock(side_effect=call)
        self.exchange_mocks()
        with patch.object(xray, "_managed_once") as managed:
            await xray.sync(self.state, "1")
        managed.assert_not_awaited()
        self.assertNotIn("1", self.state.sync_success)
        self.assertIn(("1", "rpc"), self.state.failures.entries)

    async def test_get_state_preserves_overdue_error_code(self):
        self.clients.seen["1"] = time.monotonic()
        with Session(self.engine) as session:
            required_row(session, XrayPublication, "10").created_at = "2020-01-01T00:00:00.000Z"
            session.commit()
        with patch.object(xray._geodata_service, "agent_configuration_in_session", return_value={}):
            result = await xray.get_state(self.state, "1")
        self.assertTrue(result["confirmation_overdue"])
        self.assertEqual(result["error_code"], "publication_unconfirmed")

    async def test_notify_published_syncs_relay_targets_before_notifying_caller(self):
        with Session(self.engine) as session:
            session.add(
                Client(
                    id="3",
                    name="relay-offline",
                    token_hash="3" * 64,
                    token_ciphertext="c",
                    runtime=ClientRuntime(id="3"),
                )
            )
            target = required_row(session, XrayVersion, "101")
            target.editor = {
                "outbounds": [
                    {"enabled": True, "target": {"kind": "inbound", "clientId": "2", "resourceId": "in-b"}},
                ],
                "rules": [
                    {"enabled": True, "outboundTarget": {"kind": "inbound", "clientId": "3", "resourceId": "in-c"}},
                ],
            }
            session.commit()
        self.clients.seen["2"] = time.monotonic()
        self.transport.peers["2"] = cast(Any, object())
        order: list[tuple[str, str]] = []

        async def fake_sync(state, cid, **kwargs):
            order.append(("sync", cid))

        async def fake_notify(state, cid):
            order.append(("notify", cid))

        with (
            patch.object(xray, "sync", side_effect=fake_sync),
            patch.object(xray, "notify_publication", side_effect=fake_notify),
        ):
            await xray.notify_published(self.state, "1")
        self.assertEqual(order, [("sync", "2"), ("notify", "1")])

    async def test_managed_once_uses_outbound_command_when_websocket_mode_disconnected(self):
        from app.services.xray import _commands as xray_commands

        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.connection_mode = "websocket"
            row.agent_address = "https://legacy-agent.example"
            session.commit()
        self.clients.seen["1"] = time.monotonic()
        self.transport.call = AsyncMock(side_effect=AssertionError("must not use HTTP pull in websocket mode"))
        with patch.object(
            xray_commands, "_await_command", AsyncMock(return_value={"status": "confirmed"})
        ) as await_cmd:
            result = await xray._managed_once(
                self.state, "1", {"kind": "fake_site", "payload": {"action": "status", "instance_id": "1"}}
            )
        self.assertEqual(result, {"status": "confirmed"})
        await_cmd.assert_awaited_once()


class PushChannelTests(MemoryCase):
    def request(self, body, **headers):
        values = {"user-agent": USER_AGENT, "authorization": "Bearer unused", **headers}

        async def receive():
            return {"type": "http.request", "body": body, "more_body": False}

        return Request({"type": "http", "headers": [(k.encode(), v.encode()) for k, v in values.items()]}, receive)

    def channels(self):
        private = X25519PrivateKey.generate()
        public = raw(private.public_key())
        master, _ = Channel.exchange(public)
        agent = copy.copy(master)
        agent.tx, agent.rx = master.rx, master.tx
        agent.tx_nonce, agent.rx_nonce = master.rx_nonce, master.tx_nonce
        agent.sequence, agent.high, agent.seen = 0, 0, set()
        return public, master, agent

    async def test_handshake_during_handler_keeps_response_on_original_channel(self):
        public, old, agent = self.channels()
        _, replacement, _ = self.channels()
        self.transport.push_channels["1"] = PushChannelState(old, instance_id="node-a", machine_id="a" * 64)
        identity = push_identity("node-a", "a" * 64)
        request = agent.encrypt(pack({"value": "original"}), push_aad("xray/sync", identity))
        entered, release = asyncio.Event(), asyncio.Event()

        async def handler(cid, payload):
            self.assertFalse(self.transport.push_channel_locks[cid].locked())
            entered.set()
            await release.wait()
            return {"value": payload["value"]}

        self.transport.route("xray/sync", handler)
        with (
            patch.object(clients, "authenticate", return_value=SimpleNamespace(id="1")),
            patch.object(clients, "ingest", new_callable=AsyncMock),
            patch.object(Channel, "exchange", return_value=(replacement, public)),
        ):
            first = asyncio.create_task(
                self.transport.report(
                    self.request(
                        request,
                        **{"x-encrypted": "1", "user-agent": "custom-agent/next"},
                    ),
                    "xray/sync",
                )
            )
            await asyncio.wait_for(entered.wait(), 1)
            await asyncio.wait_for(
                self.transport.report(
                    self.request(
                        pack({"handshake": True, "instance_id": "node-a", "machine_id": "a" * 64}),
                        **{"x-key-exchange": encoded(public), "x-push-identity": identity},
                    ),
                    "heartbeat",
                ),
                1,
            )
            self.assertIs(self.transport.push_channels["1"].channel, replacement)
            release.set()
            body, headers = await first
        self.assertEqual(unpack(agent.decrypt(body, push_aad("xray/sync", identity, request))), {"value": "original"})
        self.assertEqual(headers["X-Encrypted"], "1")
        self.assertEqual(replacement.sequence, 0)

    async def test_parallel_requests_can_finish_out_of_order_without_sequence_reuse(self):
        _, channel, agent = self.channels()
        self.transport.push_channels["1"] = PushChannelState(channel)
        entered, release = asyncio.Event(), asyncio.Event()

        async def handler(cid, payload):
            self.assertFalse(self.transport.push_channel_locks[cid].locked())
            if payload["n"] == 1:
                entered.set()
                await release.wait()
            return payload

        self.transport.route("xray/sync", handler)
        with patch.object(clients, "authenticate", return_value=SimpleNamespace(id="1")):
            identity = push_identity("", "")
            encrypted_first = agent.encrypt(pack({"n": 1}), push_aad("xray/sync", identity))
            encrypted_second = agent.encrypt(pack({"n": 2}), push_aad("xray/sync", identity))
            first = asyncio.create_task(
                self.transport.report(self.request(encrypted_first, **{"x-encrypted": "1"}), "xray/sync")
            )
            await asyncio.wait_for(entered.wait(), 1)
            second, _ = await asyncio.wait_for(
                self.transport.report(self.request(encrypted_second, **{"x-encrypted": "1"}), "xray/sync"),
                1,
            )
            release.set()
            first_body, _ = await first
            with self.assertRaises(ValueError):
                await self.transport.report(self.request(encrypted_first, **{"x-encrypted": "1"}), "xray/sync")
        self.assertEqual(unpack(agent.decrypt(second, push_aad("xray/sync", identity, encrypted_second))), {"n": 2})
        self.assertEqual(unpack(agent.decrypt(first_body, push_aad("xray/sync", identity, encrypted_first))), {"n": 1})
        self.assertEqual(channel.sequence, 2)


class TransportRefreshTests(MemoryCase):
    async def asyncSetUp(self):
        self.http_handler = Mock(return_value=httpx.Response(200, headers={"X-Encrypted": "1"}, content=b"sealed"))
        self.transport.http = httpx.AsyncClient(transport=httpx.MockTransport(self.http_handler), trust_env=False)
        self.addAsyncCleanup(self.transport.http.aclose)
        self.channel = Mock(spec=Channel)
        self.channel.encrypt.return_value = b"sealed-request"
        self.channel.decrypt.return_value = b'{"success":true}'
        self.pull = self.enterContext(patch.object(self.transport, "pull_channel", return_value=self.channel))

    async def waiting_call(self, changes, *, migration=False):
        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.enabled, row.connection_mode = True, "auto"
            row.agent_address, row.token_ciphertext = "https://old.example", "old-token"
            session.commit()
        waiting = asyncio.Event()

        class WaitingLock(asyncio.Lock):
            async def __aenter__(self):
                waiting.set()
                return await super().__aenter__()

        lock = WaitingLock()
        self.transport.http_locks["1"] = lock
        await lock.acquire()
        task = asyncio.create_task(
            self.transport.call(
                "1", "GET", "/api/v1/agent/master-url" if migration else "/api/v1/xray", migration=migration
            )
        )
        try:
            # Only mutate after the first client read and before the locked re-read.
            await asyncio.wait_for(waiting.wait(), 1)
            self.assertFalse(task.done())
            with Session(self.engine) as session:
                row = required_row(session, Client, "1")
                for key, value in changes.items():
                    setattr(row, key, value)
                session.commit()
            lock.release()
            return await asyncio.wait_for(task, 1)
        finally:
            if lock.locked():
                lock.release()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def test_address_removed_while_waiting_prevents_http_even_for_migration(self):
        for migration in (False, True):
            with self.subTest(migration=migration), self.assertRaises(ConnectionError):
                await self.waiting_call({"agent_address": None}, migration=migration)
        self.pull.assert_not_awaited()
        self.http_handler.assert_not_called()

    async def test_mode_changed_to_websocket_while_waiting_prevents_http(self):
        with self.assertRaises(ConnectionError):
            await self.waiting_call({"connection_mode": "websocket"})
        self.pull.assert_not_awaited()
        self.http_handler.assert_not_called()

    async def test_disabled_while_waiting_still_prevents_http(self):
        with self.assertRaises(Conflict):
            await self.waiting_call({"enabled": False})
        self.pull.assert_not_awaited()
        self.http_handler.assert_not_called()

    async def test_address_and_token_changed_while_waiting_use_current_values(self):
        result = await self.waiting_call({"agent_address": "https://new.example/", "token_ciphertext": "new-token"})
        self.assertEqual(result, {"success": True})
        self.pull.assert_awaited_once_with("1", "https://new.example", "new-token")
        request = self.http_handler.call_args.args[0]
        self.assertEqual(str(request.url), "https://new.example/api/v1/xray")
        self.assertEqual(
            request.headers["Authorization"], "Shion-Proof " + encoded(pull_proof("new-token", PULL_PROOF_REQUEST))
        )

    async def test_migration_retains_websocket_exception_with_current_address(self):
        result = await self.waiting_call(
            {"connection_mode": "websocket", "agent_address": "https://new.example"}, migration=True
        )
        self.assertEqual(result, {"success": True})
        self.pull.assert_awaited_once_with("1", "https://new.example", "old-token")
        self.assertEqual(str(self.http_handler.call_args.args[0].url), "https://new.example/api/v1/agent/master-url")


class PullEnvelopeTests(MemoryCase):
    async def test_get_and_empty_post_are_encrypted_and_business_error_preserves_channel(self):
        channel, _ = Channel.exchange(raw(X25519PrivateKey.generate().public_key()))
        agent = copy.copy(channel)
        agent.tx, agent.rx = channel.rx, channel.tx
        agent.tx_nonce, agent.rx_nonce = channel.rx_nonce, channel.tx_nonce
        agent.seen = set()
        seen = []

        def handle(request):
            self.assertEqual(request.headers["X-Encrypted"], "1")
            self.assertEqual(len(request.content), 25)
            route = request.method.encode() + b"\n" + request.url.raw_path
            self.assertEqual(agent.decrypt(request.content, b"pull-req-v1\n" + route), b"")
            seen.append((request.method, request.url.path))
            failed = len(seen) == 2
            return httpx.Response(
                404 if failed else 200,
                headers={"X-Encrypted": "1"},
                content=agent.encrypt(
                    json.dumps({"error": "remote-secret"} if failed else {"running": False}).encode(),
                    b"pull-resp-v1\n" + route,
                ),
            )

        with Session(self.engine) as session:
            client = required_row(session, Client, "1")
            client.connection_mode, client.agent_address = "auto", "https://agent.example"
            session.commit()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            self.transport.http = http
            self.transport.pull_channels["1"] = channel, time.monotonic() + 600, "https://agent.example"
            self.assertEqual(await self.transport.call("1", "GET", "/api/v1/xray"), {"running": False})
            with self.assertRaises(AgentResponseError) as caught:
                await self.transport.call("1", "POST", "/api/v1/xray/stop")
            self.assertEqual(caught.exception.status, 404)
            self.assertIn("404", str(caught.exception))
            self.assertNotIn("remote-secret", str(caught.exception))
            self.assertIs(self.transport.pull_channels["1"][0], channel)
            self.assertEqual(await self.transport.call("1", "GET", "/api/v1/xray"), {"running": False})
        self.assertEqual(seen, [("GET", "/api/v1/xray"), ("POST", "/api/v1/xray/stop"), ("GET", "/api/v1/xray")])
        self.assertEqual(channel.sequence, 3)


class PublicationRecoveryTests(MemoryCase):
    async def test_unknown_publication_notifies_pulls_and_accepts_progress(self):
        with Session(self.engine) as session:
            required_row(session, XrayPublication, "10").status = "unknown"
            session.commit()
        async with self.db.session() as session:
            notice = await xray.notification_in_session(session, "1", {"desired_revision": "10"})
        self.assertEqual(notice, {"revision": "10", "config_hash": "a" * 64})
        result = await xray.pull_publication(self.state, "1", {"revision": "10"})
        publication = result["publication"]
        assert isinstance(publication, dict)
        self.assertEqual(publication["revision"], "10")
        await xray.observe(
            self.state,
            "1",
            self.status(
                desired_revision="10",
                sync_status="applying",
                publication_stage="received",
                received_hash="a" * 64,
            ),
        )
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, XrayPublication, "10").status, "applying")

    async def test_unknown_does_not_revive_superseded_or_retired_publications(self):
        for status, report in (("superseded", {}), ("unknown", {"delivery_retired": True})):
            with self.subTest(status=status, report=report):
                with Session(self.engine) as session:
                    publication = required_row(session, XrayPublication, "10")
                    publication.status, publication.report = status, report
                    session.commit()
                async with self.db.session() as session:
                    self.assertIsNone(await xray.notification_in_session(session, "1", None))
                self.assertEqual(
                    await xray.pull_publication(self.state, "1", {"revision": "10"}), {"publication": None}
                )


class AuthorizationFreshnessTests(DomainCase):
    async def test_production_ledger_proof_expires_after_thirty_five_seconds(self):
        state = production_authorization(self)
        for age in (10, 34, 36):
            with self.subTest(age=age):
                with Session(self.engine) as session:
                    receipt = {
                        "generation": "a" * 32,
                        "sequence": "0",
                        "reported_at": (datetime.now(UTC) - timedelta(seconds=age)).isoformat(),
                    }
                    row = session.scalar(select(ClientAuthorization).where(ClientAuthorization.client_id == "1"))
                    if row is None:
                        row = ClientAuthorization(client_id="1", revision="500", digest="a" * 64, payload={})
                        session.add(row)
                    row.report = {**receipt, "ledger_protocol": 1}
                    session.commit()
                if age > 35:
                    with self.assertRaises(Conflict) as caught:
                        await authorization.authorization(state, "1")
                    self.assertEqual(caught.exception.code, "ledger_baseline_required")
                else:
                    self.assertEqual((await authorization.authorization(state, "1"))["ledger_generation"], "a" * 32)

    async def test_offline_action_keep_running_propagates_and_survives_partial_lease_update(self):
        from app.api.v1.system_settings import save_lease_settings

        state = production_authorization(self)
        with Session(self.engine) as session:
            session.add(
                ClientAuthorization(
                    client_id="1",
                    revision="500",
                    digest="a" * 64,
                    payload={},
                    report={
                        "generation": "a" * 32,
                        "sequence": "1",
                        "ledger_protocol": 1,
                        "reported_at": datetime.now(UTC).isoformat(),
                    },
                )
            )
            session.commit()
        default_grant = await authorization.authorization(state, "1")
        self.assertNotIn("offline_action", default_grant)

        await write_setting(
            self.db,
            "xray.lease",
            LeaseSettings(offline_tolerance_seconds=900, maintenance_grace_seconds=60, offline_action="keep_running"),
        )
        # Existing UI forms only submit tolerance + maintenance grace; offline_action must be preserved.
        response = await save_lease_settings(
            self.db,
            LeaseSettings.model_validate({"offline_tolerance_seconds": 1200, "maintenance_grace_seconds": 60}),
        )
        assert response.data is not None
        self.assertEqual(response.data["offline_action"], "keep_running")
        self.assertEqual((await read_setting(self.db, "xray.lease", LeaseSettings)).offline_action, "keep_running")

        lenient_grant = await authorization.authorization(state, "1")
        self.assertEqual(lenient_grant["offline_action"], "keep_running")
        self.assertEqual(lenient_grant["offline_tolerance_seconds"], 1200)


class VersionReportHookTests(MemoryCase):
    def seed_upgrade(self):
        with Session(self.engine) as session:
            session.add(
                Task(
                    id="900",
                    kind="agent.upgrade",
                    source="system",
                    status="interrupted",
                    payload={"client_id": "1", "version": "v1.2.3"},
                    result={},
                    lock_key="agent.upgrade:1",
                    finished_at="2020-01-01T00:00:00.000Z",
                )
            )
            session.commit()
        upgrades.UpgradeState(self.db, self.clients, self.transport, Mock(), Mock(), self.tasks)
        self.assertEqual(self.clients.version_listeners, [upgrades.confirm_reported_version])

    async def test_report_without_upgrade_subscriber_still_updates_runtime(self):
        await clients.ingest(self.clients, "1", "system", {"agent_version": "v1.2.3"})
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, ClientRuntime, "1").agent_version, "v1.2.3")

    async def test_upgrade_confirmation_shares_report_transaction(self):
        self.seed_upgrade()
        for kind in ("system", "heartbeat"):
            with self.subTest(kind=kind):
                self.sessions.clear()
                await clients.ingest(self.clients, "1", kind, {"agent_version": "v1.2.3"})
                self.assertEqual(self.sessions, [(True, "client:1")])
                with Session(self.engine) as session:
                    runtime = required_row(session, ClientRuntime, "1")
                    task = required_row(session, Task, "900")
                    self.assertEqual(runtime.agent_version, "v1.2.3")
                    self.assertEqual(task.status, "interrupted")
                    self.assertEqual(task.result["version_confirmation"]["version"], "v1.2.3")

    async def test_hook_failure_rolls_back_runtime_and_confirmation(self):
        self.seed_upgrade()

        async def reject(session, cid, version, observed_at):
            task = await session.get(Task, "900")
            self.assertEqual(task.result["version_confirmation"]["version"], version)
            raise RuntimeError("reject report")

        clients.on_version_report(self.clients, reject)
        with self.assertRaisesRegex(RuntimeError, "reject report"):
            await clients.ingest(self.clients, "1", "heartbeat", {"agent_version": "v1.2.3"})
        with Session(self.engine) as session:
            self.assertIsNone(required_row(session, ClientRuntime, "1").agent_version)
            self.assertEqual(required_row(session, Task, "900").result, {})
        self.assertNotIn("1", self.clients.seen)
        self.assertNotIn("1", self.clients.persisted)

    async def test_reports_without_version_do_not_invoke_hook(self):
        callback = AsyncMock()
        clients.on_version_report(self.clients, callback)
        await clients.ingest(self.clients, "1", "heartbeat", {"hostname": "node"})
        await clients.ingest(self.clients, "1", "traffic", {"agent_version": "v1.2.3"})
        callback.assert_not_awaited()
