"""Offline probe fixtures using the real asynchronous SQLite engine and migrations."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from uuid import uuid4

from support import SQLiteCase

from app.lifecycle import build_resources
from app.models import Client, ClientRuntime, InboundIdentity, User, XrayPublication, XrayVersion
from app.schemas.config import AppConfig
from app.schemas.monitoring import Groups, MonitoringSettings
from app.services.observability import metrics as service
from app.services.observability import settings


class MonitoringCase(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.resources = build_resources(
            AppConfig.model_validate({"auth": {"secret_key": "monitoring-test-root-" * 4}}), self.db
        )
        self.metrics = self.resources.metrics
        self.transport = self.resources.transport
        self.alerts = self.resources.alerts
        # Notification jobs are registered durably, but never sent to the network.
        self.launch = Mock()
        self.resources.tasks.launch = self.launch
        self.at = datetime.now(UTC) - timedelta(seconds=10)
        self.token = "offline-agent-token"
        async with self.db.session(write=True) as session:
            session.add(
                Client(
                    id="1",
                    name="monitor",
                    token_hash=hashlib.sha256(self.token.encode()).hexdigest(),
                    token_ciphertext=self.token,
                    runtime=ClientRuntime(first_seen_at=self.at.isoformat()),
                )
            )
            session.add(
                Client(id="2", name="other", token_hash="b" * 64, token_ciphertext="other", runtime=ClientRuntime())
            )
            session.add(User(id="201", username="observer", nickname="Observer", password_hash="unused"))
            session.add(InboundIdentity(id="102", client_id="1", editor_id="editor-1"))
            session.add(
                XrayVersion(
                    id="103",
                    client_id="1",
                    version=1,
                    editor={"inbounds": [{"id": "editor-1", "tag": "in", "remark": "Inbound"}]},
                    config=json.dumps({"_shion": {"metrics": {"inbound": {"in": "102"}}}}),
                    digest="d" * 64,
                    actor="test",
                    description="",
                )
            )
            session.add(XrayPublication(id="104", client_id="1", version=1, status="applied", report={}))
        await service.initialize(self.metrics)
        await settings.update_sampling(
            self.metrics,
            MonitoringSettings(groups=Groups(system=True, network=True, probe=True, xray=True), user_details=True),
        )
        self.configuration = await self.dispatch(
            "sync", capabilities=["system", "network", "probe", "xray", "user_inbound"]
        )
        self.revision = self.configuration["config_revision"]
        self.epoch = str(uuid4())
        await self.dispatch("epoch", report_epoch=self.epoch, expected_epoch=None)
        await self.dispatch("applied", config_revision=self.revision, status="applied")
        self.sequence = 0

    async def dispatch(self, action, **fields):
        return await service.dispatch(
            self.metrics, "1", {"version": 5, "request_id": "request", **fields}, action=action
        )

    def point(self, name="cpu.usage", value="50", *, seconds=0, tags=None, **fields):
        return {
            "name": name,
            "tags": tags or {},
            "sampled_at": (self.at + timedelta(seconds=seconds)).isoformat(),
            "status": "ok",
            "value": value,
            **fields,
        }

    def counter(self, name="network.rx.total", value="100", *, seconds=0, epoch="boot", tags=None):
        return self.point(
            name,
            value,
            seconds=seconds,
            tags=tags or {"interface_id": "eth0"},
            counter_epoch=epoch,
            monotonic_ms=100000 + seconds * 1000,
        )

    async def report(self, points, **fields):
        self.sequence += 1
        return await self.dispatch(
            "report",
            report_epoch=self.epoch,
            sequence=str(self.sequence),
            config_revision=self.revision,
            points=points,
            **fields,
        )
