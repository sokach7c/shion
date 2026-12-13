"""Unified external & short links module tests (specs, origin, short store, portal links, user revocation)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest import TestCase

import httpx
from fastapi import FastAPI
from sqlalchemy import select
from support import SQLiteCase

from app.api.exceptions import register_exception_handlers
from app.api.v1 import deps
from app.api.v1 import links as public_links
from app.common.errors import Conflict
from app.models import AuthSession, User
from app.models.base import utc_now
from app.models.enums import UserRole
from app.models.plans import PortalCredential
from app.models.storage_types import utc_timestamp
from app.schemas.persistent_settings import AccessSetting
from app.services.clash import subscriptions as clash_subscriptions
from app.services.clash.service import ClashState
from app.services.identity.security import PUBLIC_HEADERS
from app.services.subscription import portal, short_links
from app.services.subscription.short_links import detect_target_from_user_agent, revoke_user_links
from app.services.system.settings import write_setting


class LinkSpecsTests(TestCase):
    def test_subscription_format_catalog_personal_and_clash(self):
        personal_formats = short_links.build_subscription_formats(
            "abc1234567890xyz", "https://sub.example/", kind="personal"
        )
        self.assertEqual(personal_formats[0]["target"], "auto")
        self.assertEqual(personal_formats[0]["url"], "https://sub.example/s/abc1234567890xyz")
        personal_targets = {item["target"]: item["url"] for item in personal_formats}
        self.assertEqual(set(personal_targets), {"auto", "clash", "singbox", "base64"})
        self.assertEqual(personal_targets["singbox"], "https://sub.example/s/abc1234567890xyz?target=singbox")
        self.assertEqual(personal_targets["clash"], "https://sub.example/s/abc1234567890xyz?target=clash")
        self.assertEqual(personal_targets["base64"], "https://sub.example/s/abc1234567890xyz?target=base64")

        clash_formats = short_links.build_subscription_formats("abc1234567890xyz", "https://sub.example", kind="clash")
        self.assertEqual(len(clash_formats), 1)
        self.assertEqual(clash_formats[0]["target"], "clash")
        self.assertEqual(clash_formats[0]["url"], "https://sub.example/s/abc1234567890xyz")

        self.assertEqual(
            short_links.portal_url("https://sub.example/", "pt1_demo"), "https://sub.example/portal/?token=pt1_demo"
        )

    def test_user_agent_detection(self):
        self.assertEqual(detect_target_from_user_agent("ClashVerge/2.0"), "clash")
        self.assertEqual(detect_target_from_user_agent("mihomo/1.19"), "clash")
        self.assertEqual(detect_target_from_user_agent("Shadowrocket/2.2"), "base64")
        self.assertEqual(detect_target_from_user_agent("curl/8.0"), "base64")
        self.assertEqual(detect_target_from_user_agent(""), "base64")
        for agent in ("SFA/1.14.8 (Android 15; sing-box 1.14.8)", "SFI/1.14.8", "SFM/1.14.8", "sing-box 1.14.8"):
            self.assertEqual(detect_target_from_user_agent(agent), "singbox", agent)


class LinksPersistenceTests(SQLiteCase):
    async def test_origin_short_lifecycle_portal_and_revoke_user_links(self):
        self.assertEqual(await short_links.public_origin(self.db), "")
        with self.assertRaises(Conflict):
            await short_links.require_origin(self.db)

        await write_setting(
            self.db,
            "system.access",
            AccessSetting(
                public_url="https://panel.example",
                subscription_enabled=True,
                subscription_url="https://sub.example",
            ),
        )
        self.assertEqual(await short_links.require_origin(self.db), "https://sub.example")

        async with self.db.session(write=True) as session:
            user = User(
                id="100",
                username="alice",
                password_hash="hash",
                role=UserRole.USER,
                enabled=True,
                uuid="11111111-1111-4111-8111-111111111111",
            )
            session.add(user)
            expired = utc_timestamp(datetime.now(UTC) - timedelta(minutes=5))
            row = await short_links.issue(session, "personal", "100", expired)
            token = row.token_secret

        async with self.db.session() as session:
            self.assertIsNone(await short_links.resolve(session, token))

        async with self.db.session(write=True) as session:
            row = await short_links.get(session, "personal", "100")
            assert row is not None
            future = utc_timestamp(datetime.now(UTC) + timedelta(minutes=10))
            short_links.renew(row, future)

        async with self.db.session(write=True) as session:
            resolved = await short_links.resolve(session, token)
            self.assertIsNotNone(resolved)
            assert resolved is not None
            self.assertEqual(resolved["target_id"], "100")
            self.assertTrue(await short_links.touch(session, token))

        # Portal link issuance and session isolation on rotation
        first_portal = await portal.user_link(self.db, "100", rotate=False)
        self.assertTrue(first_portal.startswith("https://sub.example/portal/?token=pt1_"))
        async with self.db.session(write=True) as session:
            session.add(AuthSession(token="ss1_console", scope="console", user_id="100", expires_at=9999999999))
            session.add(AuthSession(token="ss1_portal", scope="portal_link", user_id="100", expires_at=9999999999))

        rotated_portal = await portal.user_link(self.db, "100", rotate=True)
        self.assertNotEqual(rotated_portal, first_portal)
        async with self.db.session() as session:
            scopes = list(await session.scalars(select(AuthSession.scope).where(AuthSession.user_id == "100")))
            self.assertEqual(scopes, ["console"])

        # Unified user link revocation removes both portal credential and personal short link
        async with self.db.session(write=True) as session:
            await revoke_user_links(session, "100")
        async with self.db.session() as session:
            self.assertIsNone(await short_links.get(session, "personal", "100"))
            self.assertIsNone(await session.scalar(select(PortalCredential).where(PortalCredential.user_id == "100")))
            self.assertIsNotNone(utc_now())

    async def test_clash_short_link_serves_yaml_only(self):
        clash = ClashState(self.db)
        created = await clash_subscriptions.create_subscription(
            clash,
            {
                "name": "MyClash",
                "nodes": [{"name": "HK01", "type": "trojan", "server": "example.com", "port": 443, "password": "pw"}],
                "config": {"template": "minimal"},
            },
        )
        token = created["token"]
        app = FastAPI()
        app.include_router(public_links.router)
        register_exception_handlers(app)
        app.dependency_overrides[deps.get_database] = lambda: self.db
        app.dependency_overrides[deps.security_state] = lambda: SimpleNamespace(external=lambda *args, **kwargs: None)
        app.dependency_overrides[deps.subscription_resources] = lambda: SimpleNamespace()
        app.dependency_overrides[deps.clash_state] = lambda: clash

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get(f"/s/{token}")
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertEqual(resp.headers["content-type"].split(";")[0], "application/yaml")
            self.assertIn("HK01", resp.text)
            head = await client.head(f"/s/{token}")
            self.assertEqual((head.content, head.headers["content-length"]), (b"", str(len(resp.content))))

            rejected = await client.get(f"/s/{token}?target=base64")
            self.assertEqual(rejected.status_code, 422)
            for key, value in PUBLIC_HEADERS.items():
                self.assertEqual(rejected.headers[key], value)
