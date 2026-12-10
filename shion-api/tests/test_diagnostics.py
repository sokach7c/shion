"""Failure diagnostics, throttling and frozen migration schema."""

import importlib
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest import TestCase
from unittest.mock import AsyncMock, Mock, patch

import httpx
import sqlalchemy as sa
import yaml
from fastapi import FastAPI
from loguru import logger
from sqlalchemy import Table
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session
from support import MemoryCase, application_table_names, required_row

from app.api.exceptions import register_exception_handlers
from app.api.v1 import certificates, fake_sites, warp
from app.common.errors import Conflict
from app.core import config
from app.core.diagnostics import FailureThrottler, safe_detail
from app.models import Base, ClientFakeSite, Task, XrayPublication
from app.models.storage_types import EncryptedJSON, EncryptedText
from app.schemas.xray import XrayDiagnosis, XrayVersionState
from app.services.fleet import fake_sites as sites
from app.services.fleet import maintenance, upgrades
from app.services.fleet.transport import AgentResponseError, StreamState
from app.services.plans import ledger_recovery
from app.services.system.storage import response_error
from app.services.system.tasks import TaskFailure, failure_detail
from app.services.xray import service as xray
from app.services.xray.diagnosis import diagnose


class DiagnosticAndMigrationTests(TestCase):
    def test_ttl_evicts_idle_entries_and_new_failure_resets_attempts(self):
        state = FailureThrottler(ttl=60)
        with patch("app.core.diagnostics.time.monotonic", return_value=100):
            state.failed(("1", "rpc"), "read", ConnectionError())
        with patch("app.core.diagnostics.time.monotonic", return_value=159):
            self.assertIn(("1", "rpc"), state.entries)
        with patch("app.core.diagnostics.time.monotonic", return_value=160):
            self.assertEqual(state.entries, {})
            state.failed(("1", "rpc"), "read", ConnectionError())
            self.assertEqual(state.entries["1", "rpc"]["attempts"], 1)

    def test_config_error_identifies_field_without_echoing_values(self):
        value = yaml.safe_load(Path("config.example.yml").read_text())
        value["auth"]["secret_key"] = "s" * 64
        value["server"]["port"] = "private-invalid-value"
        with TemporaryDirectory(dir=Path.cwd()) as directory:
            path = Path(directory) / "config.yml"
            path.write_text(yaml.safe_dump(value))
            with self.assertRaises(config.ConfigError) as failure:
                config.load_config(path)
        self.assertIn("server.port", str(failure.exception))
        self.assertNotIn("private-invalid-value", str(failure.exception))
        self.assertNotIn("s" * 64, str(failure.exception))

    def test_frozen_initial_migrations_match_orm_columns_and_types(self):
        metadata = sa.MetaData()
        operations = Mock()
        operations.drop_table.side_effect = lambda name: metadata.remove(metadata.tables[name])

        def batch_alter(table_name, **kwargs):
            table = metadata.tables[table_name]
            batch = Mock()
            batch.alter_column.side_effect = lambda name, **kw: setattr(table.c[name], "type", kw["type_"])
            batch.drop_column.side_effect = lambda name: table._columns.remove(table.c[name])
            batch.drop_constraint.side_effect = lambda name, **kw: table.constraints.remove(
                next(constraint for constraint in table.constraints if constraint.name == name)
            )
            batch.create_check_constraint.side_effect = lambda name, condition: table.append_constraint(
                sa.CheckConstraint(condition, name=name)
            )
            manager = Mock()
            manager.__enter__ = Mock(return_value=batch)
            manager.__exit__ = Mock(return_value=False)
            return manager

        operations.batch_alter_table.side_effect = batch_alter
        operations.f.side_effect = lambda name: name
        operations.add_column.side_effect = lambda table_name, column: metadata.tables[table_name].append_column(column)
        operations.create_table.side_effect = lambda name, *columns, **kwargs: sa.Table(
            name, metadata, *columns, **kwargs
        )
        for name in ("0001_initial_schema",):
            module = importlib.import_module("migrations.versions." + name)
            with patch.object(module, "op", operations):
                module.upgrade()
        self.assertEqual(set(metadata.tables), application_table_names())
        dialect = postgresql.dialect()
        for name in application_table_names():
            table = Base.metadata.tables[name]
            frozen = metadata.tables[name]
            self.assertEqual(set(table.c.keys()), set(frozen.c.keys()), name)
            self.assertFalse(frozen.foreign_keys)
            for column in table.c:
                with self.subTest(table=name, column=column.name):
                    self.assertEqual(
                        str(column.type.compile(dialect=dialect)),
                        str(frozen.c[column.name].type.compile(dialect=dialect)),
                    )
                    self.assertEqual(column.nullable, frozen.c[column.name].nullable)
                    self.assertIsNotNone(frozen.c[column.name].comment)
                    if isinstance(column.type, (EncryptedJSON, EncryptedText)):
                        self.assertIsInstance(frozen.c[column.name].type, sa.Text)
        self.assertIsInstance(metadata.tables["settings"].c.secret.type, sa.Text)
        self.assertIsNone(metadata.tables["clients"].c.is_favorite.server_default)
        self.assertIsNone(metadata.tables["clients"].c.color.server_default)


class SafeFailureTests(TestCase):
    def test_task_failure_categories(self):
        for error, code in [
            (AgentResponseError(409, {"error": "password=secret"}), "agent_response_error"),
            (ConnectionError("token=secret"), "agent_connection_error"),
            (PermissionError(), "filesystem_permission_error"),
            (FileNotFoundError(), "required_file_missing"),
            (OSError(), "filesystem_error"),
        ]:
            with self.subTest(code=code):
                actual, detail = failure_detail(error)
                self.assertEqual(actual, code)
                self.assertNotIn("secret", detail)
        self.assertIn("409", failure_detail(AgentResponseError(409))[1])

    def test_safe_detail_removes_credentials_before_truncation(self):
        detail = safe_detail(
            "password=secret\nhttps://s3.test/a?X-Amz-Signature=secret 550e8400-e29b-41d4-a716-446655440000 -----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----\x00"
        )
        for secret in ("secret", "550e8400", "private", "\n", "\x00"):
            self.assertNotIn(secret, detail)
        self.assertLessEqual(len(safe_detail("长" * 500)), 240)

    def test_throttled_failure_retains_safe_context_and_internal_traceback(self):
        throttle = FailureThrottler()
        records = []
        sink = logger.add(lambda message: records.append(message.record))
        try:
            throttle.failed(
                ("1", "sync"),
                "authorization",
                Conflict("账本校验失败 password=secret", code="ledger_generation_changed"),
            )
            throttle.failed(("2", "sync"), "pull", AgentResponseError(503, {"error": "token=secret"}))
            try:
                raise ValueError("internal contract")
            except ValueError as error:
                throttle.failed(("3", "sync"), "decode", error)
            self.assertIn("账本校验失败", throttle.entries[("1", "sync")]["detail"])
            self.assertNotIn("secret", str(throttle.entries))
            self.assertEqual(throttle.entries[("2", "sync")]["status"], 503)
            self.assertIsNotNone(records[-1]["exception"])
        finally:
            logger.remove(sink)

    def test_s3_and_sse_only_expose_allowlisted_codes(self):
        self.assertIn(
            "HTTP 403，code=AccessDenied", str(response_error(403, b"<Error><Code>AccessDenied</Code></Error>"))
        )
        self.assertNotIn("secret", str(response_error(500, b"<Error><Code>token=secret</Code></Error>")))
        stream = StreamState()
        stream.feed(
            'data: {"type":"error","stage":"download_binary","reason":"download_expired","error":"token=secret"}\n'
        )
        self.assertEqual(
            stream.finish(200), dict(complete=False, failed=True, stage="download_binary", reason="download_expired")
        )
        unknown = StreamState()
        unknown.feed('data: {"type":"error","stage":"token=secret","reason":["secret"]}\n')
        self.assertEqual(unknown.finish(200), dict(complete=False, failed=True))

    def test_diagnosis_scenarios(self):
        base = dict(
            online=True,
            maintenance=None,
            runtime={},
            publication=None,
            failures=[],
            required={},
            geodata_ready=True,
            overdue=False,
        )
        cases = [
            ({"online": False}, "offline", "none", "在线报告"),
            (
                {
                    "maintenance": {
                        "id": "50",
                        "label": "Agent 在线更新",
                        "status": "running",
                        "created_at": "2026-01-01T00:00:00Z",
                        "started_at": "2026-01-01T00:00:00Z",
                        "cancelable": False,
                    }
                },
                "maintenance",
                "open_tasks",
                "Agent 在线更新",
            ),
            (
                {
                    "required": {"geoip": []},
                    "geodata_ready": False,
                    "runtime": {"geodata": {"files": {"geoip": {"state": "downloading"}}}},
                },
                "geodata",
                "open_geodata",
                "geoip：下载中",
            ),
            ({"runtime": {"offline_protection": True}}, "authorization", "force_sync", "离线保护"),
            (
                {
                    "failures": [
                        {
                            "last_seen": 1,
                            "stage": "authorization",
                            "code": "ledger_generation_changed",
                            "detail": "账本代次变化，请人工核对",
                        }
                    ]
                },
                "authorization",
                "none",
                "账本代次已变更",
            ),
            (
                {
                    "runtime": {
                        "error_code": "port_in_use",
                        "error_stage": "apply",
                        "error_detail": "监听端口 :443 已占用",
                    }
                },
                "config",
                "edit_inbounds",
                ":443",
            ),
            (
                {"runtime": {"error_code": "cert_file_missing", "error_detail": "server.pem"}},
                "config",
                "open_certs",
                "server.pem",
            ),
            (
                {"runtime": {"error_code": "recovery_failed", "error": "回滚失败"}},
                "runtime",
                "retry_publish",
                "回滚失败",
            ),
            ({"overdue": True}, "timeout", "retry_publish", "回执"),
            ({"publication": SimpleNamespace(status="pending", report={})}, "unknown", "none", "等待 Agent"),
        ]
        for changes, category, action, detail in cases:
            with self.subTest(category=category, changes=changes):
                result = XrayDiagnosis.model_validate(diagnose(**(base | changes)))
                self.assertEqual((result.category, result.action), (category, action))
                self.assertIn(detail, result.detail)
        self.assertIsNone(diagnose(**(base | {"runtime": {"running": True, "sync_status": "applied"}})))


class DiagnosticIntegrationTests(MemoryCase):
    async def test_observation_and_state_expose_safe_diagnosis(self):
        self.clients.seen["1"] = time.monotonic()
        observed = await xray.observe(
            self.state,
            "1",
            self.status(
                last_error="port_in_use",
                last_error_stage="apply",
                last_error_detail="端口 :443 password=secret\nhttps://s3.test/a?token=secret",
            ),
        )
        self.assertEqual(observed["error_stage"], "apply")
        assert isinstance(observed["error_detail"], str)
        self.assertNotIn("secret", observed["error_detail"])
        state = XrayVersionState.model_validate(await xray.get_state(self.state, "1"))
        assert state.diagnosis
        self.assertEqual(state.diagnosis.code, "port_in_use")
        self.assertIn(":443", state.diagnosis.detail)
        await xray.observe(
            self.state,
            "1",
            self.status(last_error="cert_invalid", last_error_stage="token=secret", last_error_detail=[]),
        )
        clean = self.state.observed["1"][1]
        self.assertEqual((clean["error_stage"], clean["error_detail"]), ("", ""))
        with Session(self.engine) as db:
            required_row(db, XrayPublication, "10").status = "applied"
            db.commit()
        await xray.observe(self.state, "1", self.status())
        self.assertIsNone((await xray.get_state(self.state, "1"))["diagnosis"])

    async def test_specific_maintenance_label(self):
        with Session(self.engine) as session:
            session.add(
                Task(
                    id="50",
                    kind="agent.upgrade",
                    source="request",
                    lock_key="agent.upgrade:1",
                    status="running",
                    payload={},
                )
            )
            session.commit()
        async with self.db.session() as db:
            self.assertEqual(await maintenance.blocking_task(db, "1"), "Agent 在线更新")
            with self.assertRaises(Conflict) as error:
                await maintenance.check_client_task(db, {"client_id": "1"})
            self.assertIn("【Agent 在线更新】", error.exception.detail)
        state = await xray.get_state(self.state, "1")
        self.assertTrue(state["busy"])

    async def test_pull_handshake_normalizes_transport_errors(self):
        for response in (httpx.Response(403), httpx.ConnectError("private URL")):

            async def handler(request):
                if isinstance(response, Exception):
                    raise response
                return response

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
                self.transport.http = http
                with self.assertRaises(ConnectionError) as error:
                    await self.transport.pull_channel("1", "https://agent.test", "test-token")
                self.assertNotIn("private", str(error.exception))
                if isinstance(response, httpx.Response):
                    assert isinstance(error.exception, AgentResponseError)
                    self.assertEqual(error.exception.status, 403)
            self.assertNotIn("1", self.transport.pull_channels)

    async def test_reconcile_endpoints_return_409_on_remote_failure(self):
        routes = [
            (warp, "_xray_warp", "reconcile", (None, "1", SimpleNamespace(operation_id="2"))),
            (certificates, "_certificates_service", "reconcile", (None, "1", "2")),
            (fake_sites, "service", "reconcile", (None, "1")),
        ]
        for module, service, name, args in routes:
            for error in (AgentResponseError(500), ConnectionError(), TimeoutError(), httpx.ReadError("secret")):
                with self.subTest(route=name, error=type(error).__name__):
                    app = FastAPI()
                    register_exception_handlers(app)

                    async def endpoint():
                        return await getattr(module, name)(*args)

                    app.add_api_route("/reconcile", endpoint, methods=["POST"])
                    with patch.object(getattr(module, service), "reconcile", AsyncMock(side_effect=error)):
                        async with httpx.AsyncClient(
                            transport=httpx.ASGITransport(app=app), base_url="http://test"
                        ) as client:
                            response = await client.post("/reconcile")
                    self.assertEqual(response.status_code, 409)
                    self.assertIn("agent_unavailable", response.text)
                    self.assertNotIn("secret", response.text)

    async def test_ledger_conflicts_have_stable_codes(self):
        cases = [
            ({"retired_generations": ["new"]}, {"generation": "new"}, "ledger_generation_retired"),
            (
                {"recovery_pending": {"generation": "new"}},
                {"generation": "new", "storage_error": True},
                "ledger_recovery_storage_error",
            ),
            (
                {"recovery_pending": {"generation": "new", "id": "r1"}},
                {"generation": "new"},
                "ledger_recovery_ack_mismatch",
            ),
            ({"generation": "old"}, {"generation": "new", "records": []}, "ledger_generation_changed"),
        ]
        for report, data, code in cases:
            with self.subTest(code=code), self.assertRaises(Conflict) as error:
                await ledger_recovery.reconcile(Mock(), "1", SimpleNamespace(report=report), data)
            self.assertEqual(error.exception.code, code)

    async def test_ledger_recovery_limits_and_agent_upgrade_codes(self):
        fresh = dict(
            generation="b" * 32,
            ledger_protocol=1,
            recovery_eligible=True,
            storage_error=False,
            sequence="1",
            records=[],
        )
        session = Mock()
        session.execute = AsyncMock(return_value=SimpleNamespace(all=lambda: []))
        session.scalar = AsyncMock(return_value=None)
        cases = [
            (
                {"generation": "old", "retired_generations": [str(i) for i in range(128)]},
                "ledger_recovery_history_limit",
            ),
            ({"generation": "old", "sequence": str(2**63)}, "ledger_recovery_limit"),
            ({"generation": "old", "client_traffic_days": {"2026-01-01": "1"}}, "agent_upgrade_required"),
        ]
        for report, code in cases:
            with self.subTest(code=code), self.assertRaises(Conflict) as error:
                await ledger_recovery.reconcile(session, "1", SimpleNamespace(report=report), fresh)
            self.assertEqual(error.exception.code, code)

    async def test_upgrade_preserves_safe_precondition_reason(self):
        error = Conflict("Agent 发布清单签名校验失败")
        with patch.object(upgrades, "release", AsyncMock(side_effect=error)):
            with self.assertRaises(Conflict) as caught:
                await upgrades.perform(
                    Mock(spec=upgrades.UpgradeState, storage=None), {"client_id": "1", "version": "1.0.0"}
                )
        self.assertIs(caught.exception, error)

    async def test_fake_site_preserves_explicit_failure_and_task_code(self):
        table = ClientFakeSite.__table__
        assert isinstance(table, Table)
        table.create(self.engine)
        state: Any = SimpleNamespace(db=self.db, xray=self.state, certificates=Mock())
        for receipt, certificate, code in [
            ({"status": "failed", "error_code": "port_in_use"}, False, "port_in_use"),
            (None, True, "certificate_install_unconfirmed"),
        ]:
            with Session(self.engine) as session:
                row = session.get(ClientFakeSite, "55")
                if row is None:
                    row = ClientFakeSite(id="55", client_id="1", operation_id="77")
                    session.add(row)
                row.status, row.result = "pending", {}
                session.commit()

            async def accept(*args):
                async with self.db.session(write=True) as db:
                    row = await db.get(ClientFakeSite, "55")
                    row.status, row.result = "failed", receipt
                return receipt

            with (
                patch.object(sites, "rpc", AsyncMock(return_value=receipt)),
                patch.object(sites, "accept", accept),
                patch.object(sites.websites, "installation", AsyncMock(return_value={"status": "failed"})),
            ):
                with self.assertRaises(TaskFailure) as error:
                    await sites.run(
                        state,
                        {
                            "client_id": "1",
                            "operation": {"id": "77", "action": "configure", "access": {"https": certificate}},
                        },
                    )
            self.assertEqual(error.exception.code, code)
            with Session(self.engine) as session:
                self.assertEqual(required_row(session, ClientFakeSite, "55").result["error_code"], code)

    async def test_unexpected_error_request_id_and_validation_location(self):
        app = FastAPI()
        register_exception_handlers(app)

        @app.get("/failure")
        async def failure():
            raise RuntimeError("internal")

        @app.get("/validate")
        async def validate(count: int):
            return count

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
        ) as client:
            response = await client.get("/failure")
            self.assertEqual(response.status_code, 500)
            self.assertRegex(response.text, r"请求 ID：[0-9a-f]{8}")
            response = await client.get("/validate?count=private-input")
            self.assertEqual(response.status_code, 422)
            self.assertIn("query.count", response.text)
            self.assertNotIn("private-input", response.text)
