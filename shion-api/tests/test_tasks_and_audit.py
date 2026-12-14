"""Background tasks, audit outcomes and schema contracts."""

import asyncio
import base64
import io
import threading
import warnings
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image
from pydantic import ValidationError
from sqlalchemy.orm import Session
from starlette.requests import Request
from support import DomainCase, required_row

from app.api.v1 import system_settings as settings_api
from app.api.v1 import xray as xray_api
from app.models import Log, Notification
from app.schemas.clients import AgentUpgradeRequest, LogAction
from app.schemas.profile import ProfileUpdate
from app.schemas.records import DeliveryRecord
from app.schemas.system_settings import AccessSettings
from app.schemas.xray import Publish
from app.services.identity import audit as audit_log
from app.services.identity import profile
from app.services.identity.audit import ACTIONS
from app.services.system import records, tasks


class ContractAndTaskTests(DomainCase):
    def request(self):
        request = Request(
            {"type": "http", "scheme": "http", "path": "/", "query_string": b"", "headers": [(b"host", b"example.com")]}
        )
        request.state.log_id = "300"
        return request

    async def test_route_launches_persistent_task_without_response_background_execute(self):
        runner = Mock(spec=tasks.TaskState)
        with patch.object(xray_api._xray_service, "request_control", return_value="123"):
            result = await xray_api.control(runner, self.state, "1", "sync", self.request(), {"sub": "2"})
        runner.launch.assert_called_once_with("123")
        runner.execute.assert_not_called()
        self.assertEqual(result.data, {"task_id": "123"})

    async def test_listener_switch_remains_after_response_body(self):
        from app.services.system import access

        events = []

        async def sent(message):
            if message["type"] == "http.response.body":
                events.append("body")

        async def launch(*args):
            events.append("switch")

        with (
            patch.object(
                access,
                "prepare",
                return_value=(
                    {
                        "public_url": "",
                        "https_enabled": False,
                        "certificate_id": None,
                        "revision": "1",
                        "status": "pending",
                        "operation_id": "1",
                        "error": "",
                        "target_url": "",
                        "port": 29880,
                        "route_prefix": "",
                    },
                    {},
                    None,
                ),
            ),
            patch.object(access, "launch", side_effect=launch),
        ):
            response = await settings_api.save_access(Mock(), AccessSettings(), self.request())
            self.assertEqual(response.status_code, 202)
            self.assertEqual(events, [])
            await response({"type": "http"}, AsyncMock(), sent)
        self.assertEqual(events, ["body", "switch"])

    async def test_accepted_response_cannot_overwrite_task_final_audit_status(self):
        with Session(self.engine) as session:
            session.add(Log(id="901", actor_name="test", action="test", resource="tasks", status="succeeded"))
            session.commit()
        await audit_log.complete(self.db, "901", "pending", 202)
        with Session(self.engine) as session:
            self.assertEqual(required_row(session, Log, "901").status, "succeeded")

    async def test_launch_deduplicates_and_tracks_tasks(self):
        state = tasks.TaskState(self.db)
        release = asyncio.Event()

        async def execute(task_id):
            await release.wait()

        with patch.object(state, "execute", side_effect=execute) as worker:
            state.launch("123")
            state.launch("123")
            await asyncio.sleep(0)
            worker.assert_awaited_once_with("123")
            self.assertEqual(len(state.active), 1)
            release.set()
            await state.close()
        self.assertEqual(state.launched, set())
        self.assertEqual(state.active, set())

    async def test_delivery_record_retains_null_legacy_fields(self):
        with Session(self.engine) as session:
            session.add(
                Notification(
                    id="951",
                    event_key="event",
                    dedupe_key="key",
                    channel="bark",
                    level="info",
                    title="title",
                    body="body",
                    sent_at="2026-01-01T00:00:00Z",
                    delivery_status="sent",
                )
            )
            session.commit()
        item = (await records.page(self.db, Notification, 1, 10, []))["items"][0]
        self.assertIsNone(item["user_id"])
        self.assertIsNone(item["read_at"])
        self.assertEqual(DeliveryRecord.model_validate(item).delivery_status, "sent")
        self.assertNotIn("user_id", Notification.__table__.c)
        self.assertNotIn("read_at", Notification.__table__.c)

    def test_only_readonly_audit_entries_removed_and_ui_action_names_preserved(self):
        for path in (
            "/clients/{client_id}/xray/versions/{version}/validation",
            "/clients/{client_id}/xray/resources/choices",
            "/remote/master-probe",
        ):
            self.assertNotIn(("POST", path), ACTIONS)
        self.assertEqual(ACTIONS["PUT", "/settings/notifications"], "settings.update")
        self.assertEqual(ACTIONS["DELETE", "/external-nodes"], "external_nodes.delete")
        self.assertEqual(ACTIONS["PUT", "/settings/xray-lease"], "settings.xray_lease.update")
        self.assertFalse(any("{version}" in action for action in ACTIONS.values()))

    def test_mutation_schemas_reject_unknown_fields(self):
        for schema, valid in (
            (Publish, {"version": 1, "expected": "0"}),
            (AgentUpgradeRequest, {}),
            (LogAction, {"action": "clear"}),
        ):
            with self.subTest(schema=schema.__name__), self.assertRaises(ValidationError) as failure:
                schema.model_validate({**valid, "unknown": "not allowed"})
            self.assertIn("extra_forbidden", [error["type"] for error in failure.exception.errors()])

    async def test_avatar_validation_runs_in_worker_without_changing_warning_filters(self):
        image = io.BytesIO()
        Image.new("RGB", (2, 2)).save(image, format="PNG")
        value = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode()
        current = threading.get_ident()
        threads = []
        original = profile.validate_avatar

        def validate(data):
            threads.append(threading.get_ident())
            return original(data)

        filters = list(warnings.filters)
        with patch.object(profile, "validate_avatar", side_effect=validate):
            values = await asyncio.gather(*(profile.profile_values(ProfileUpdate(avatar=value)) for _ in range(4)))
        self.assertTrue(all(item == {"avatar": value} for item in values))
        self.assertTrue(all(thread != current for thread in threads))
        self.assertEqual(warnings.filters, filters)
