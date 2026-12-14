"""Agent installation and authenticated controller migration."""

import hashlib
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import yaml
from fastapi import FastAPI
from sqlalchemy.orm import Session
from support import MemoryCase, required_row

from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps, master_migration
from app.models import Client
from app.services.fleet import installation
from app.services.fleet import master_migration as migration


class AgentTransportTests(MemoryCase):
    def setUp(self):
        super().setUp()
        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.token_hash = hashlib.sha256(b"token").hexdigest()
            row.token_ciphertext = "token"
            session.commit()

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
            for auth in ("", "Basic token", "Bearer bad", "Bearer token extra"):
                response = await http.post(path, json=payload, headers={"Authorization": auth})
                self.assertEqual(response.status_code, 401)
            http.headers["Authorization"] = "Bearer token"
            response = await http.post(path, json=payload)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"ok": True})
            response = await http.post(path, json={"target_digest": "0" * 64})
            self.assertEqual(response.status_code, 409)
            with Session(self.engine) as session:
                required_row(session, Client, "1").enabled = False
                session.commit()
            self.assertEqual((await http.post(path, json=payload)).status_code, 401)

    async def test_bootstrap_config_contains_only_url_and_token(self):
        release = ({"config": SimpleNamespace(prefix="")}, {}, {"files": {"amd64": {"key": "agent"}}})
        with (
            patch.object(installation, "release", return_value=release),
            patch.object(installation._system_storage, "download_url", return_value="https://files.test/agent"),
        ):
            result = await installation.bootstrap(self.clients, None, "token", "https://master.test", "amd64")
        self.assertEqual(yaml.safe_load(result["config"]), {"master_url": "https://master.test", "token": "token"})
