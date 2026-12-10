"""Object storage settings and credential encryption."""

import json

import sqlalchemy as sa
from sqlalchemy.orm import Session
from support import DomainCase, required_row

from app.core import vault
from app.models import Client, ExternalInbound, Setting
from app.schemas.external_nodes import ImportNodes
from app.schemas.persistent_settings import (
    AccessSetting,
)
from app.schemas.storage import StorageConfiguration, StorageUpdate
from app.services.fleet import clients
from app.services.system import initialization, settings, storage
from app.services.xray import external_nodes as nodes


class StorageAndEncryptionTests(DomainCase):
    def payload(self, **changes):
        return StorageUpdate.model_validate(
            {
                "endpoint": "https://s3.example",
                "bucket": "agents",
                "region": "us-east-1",
                "access_key_id": "access-secret",
                "secret_access_key": "signing-secret",
                **changes,
            }
        )

    async def test_storage_uses_one_encryption_layer_and_preserves_public_shape(self):
        state = storage.StorageState(self.db)
        result = await storage.update(state, self.payload())
        self.assertEqual(
            set(result),
            {
                "endpoint",
                "bucket",
                "region",
                "prefix",
                "addressing_style",
                "configured",
                "access_key_configured",
                "secret_key_configured",
            },
        )
        self.assertTrue(result["configured"])
        self.assertNotIn("access-secret", json.dumps(result))
        with self.engine.connect() as connection:
            rows = connection.exec_driver_sql("SELECT key, value, secret FROM settings").all()
        self.assertEqual(len(rows), 1)
        key, value, secret = rows[0]
        self.assertEqual(key, "system.storage")
        # Non-secret fields stay readable; only repr=False credential fields are encrypted.
        self.assertEqual(json.loads(value)["bucket"], self.payload().bucket)
        self.assertNotIn("access-secret", value)
        self.assertNotIn("signing-secret", value)
        self.assertTrue(secret.startswith("shion:v1:settings.secret:"))
        clear = json.loads(vault.cipher("settings.secret").decrypt(secret.encode()))
        self.assertEqual(clear, {"access_key_id": "access-secret", "secret_access_key": "signing-secret"})
        options = await storage.client_options(state)
        self.assertEqual(options["secret"], "signing-secret")
        self.assertFalse(hasattr(state, "cipher"))
        self.assertFalse(hasattr(state, "lock"))

    async def test_storage_omitted_credentials_preserved_and_clear_wins(self):
        state = storage.StorageState(self.db)
        await storage.update(state, self.payload())
        await storage.update(state, self.payload(access_key_id=None, secret_access_key=None, prefix="next"))
        self.assertEqual((await storage.configuration(state)).secret_access_key, "signing-secret")
        public = await storage.update(state, self.payload(clear_secret_key=True))
        self.assertFalse(public["secret_key_configured"])
        self.assertFalse(public["configured"])
        self.assertEqual((await storage.configuration(state)).access_key_id, "access-secret")

    async def test_client_token_and_external_node_round_trip_with_orm_encryption(self):
        with Session(self.engine) as session:
            required_row(session, Client, "1").token_ciphertext = "plain-agent-token"
            session.commit()
        node_state = nodes.NodeState(self.db)
        payload = ImportNodes.model_validate(
            {
                "source": "manual",
                "items": [
                    {
                        "config": {
                            "name": "node",
                            "type": "http",
                            "server": "proxy.example",
                            "port": 8080,
                            "password": "proxy-secret",
                        },
                        "original_link": "http://user:proxy-secret@proxy.example:8080",
                    }
                ],
            }
        )
        ids = await nodes.import_nodes(node_state, payload)
        response = (await nodes.list_items(node_state))[0]
        self.assertEqual(response["config"]["password"], "proxy-secret")
        self.assertEqual(response["original_link"], payload.items[0].original_link)
        with Session(self.engine) as session:
            self.assertEqual(clients.agent_token(self.clients, required_row(session, Client, "1")), "plain-agent-token")
            self.assertIsInstance(required_row(session, ExternalInbound, ids[0]).config_secret, dict)
        with self.engine.connect() as connection:
            token = connection.exec_driver_sql("SELECT token_ciphertext FROM clients WHERE id=1").scalar_one()
            data, link = connection.exec_driver_sql(
                "SELECT config_secret, original_link_secret FROM external_inbounds"
            ).one()
        self.assertTrue(token.startswith("shion:v1:clients.token:"))
        self.assertTrue(data.startswith("shion:v1:external_inbounds.config:"))
        self.assertTrue(link.startswith("shion:v1:external_inbounds.link:"))
        self.assertNotIn("proxy-secret", data + link)
        self.assertEqual(vault.cipher("clients.token").decrypt(token.encode()), b"plain-agent-token")

    async def test_initialization_preserves_existing_settings_and_uses_typed_domains(self):
        await settings.write_setting(self.db, "system.storage", StorageConfiguration(prefix="custom"))
        await initialization.initialize(self.db, port=9090)
        await initialization.initialize(self.db, port=7070)
        self.assertEqual(
            (await settings.read_setting(self.db, "system.storage", StorageConfiguration)).prefix, "custom"
        )
        access = await settings.read_setting(self.db, "system.access", AccessSetting)
        self.assertEqual(access.status, "applied")
        self.assertEqual(access.public_url, "http://127.0.0.1:9090")
        with Session(self.engine) as session:
            keys = set(session.scalars(sa.select(Setting.key)))
        self.assertEqual(
            keys,
            {
                "history.config",
                "notifications.config",
                "xray.lease",
                "system.storage",
                "geodata.config",
                "agent.updates",
                "system.access",
                "security.access",
            },
        )
