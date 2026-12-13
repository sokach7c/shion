"""Xray editor, resource directory and empty-lookup short circuits."""

import hashlib
import json
import time
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy import Table, event, select
from sqlalchemy.orm import Session
from support import DomainCase, MemoryCase, required_row

from app.common.errors import Conflict, Invalid, NotFound
from app.models import Client, ClientRuntime, Notification, XrayPublication, XrayVersion
from app.schemas.persistent_settings import GeoDataSetting
from app.schemas.xray import Save
from app.schemas.xray_editor import Editor, Inbound, Outbound
from app.services.system import notifications, records, settings
from app.services.system.tasks import TaskState
from app.services.xray import config, resources
from app.services.xray import service as xray


def editor_payload():
    return {
        "inbounds": [],
        "rules": [],
        "outbounds": [
            {
                "id": "direct",
                "tag": "direct",
                "remark": "",
                "enabled": True,
                "protocol": "freedom",
                "address": "",
                "port": 443,
                "secret": "",
                "username": "",
                "method": "",
                "flow": "",
                "transport": {"network": "tcp", "path": "", "host": "", "service_name": "", "mode": "auto"},
                "security": "none",
                "tls": {
                    "server_name": "",
                    "alpn": [],
                    "cert_file": "",
                    "key_file": "",
                    "fingerprint": "",
                    "allow_insecure": False,
                },
                "reality": {"server_name": "", "public_key": "", "short_id": "", "fingerprint": "", "spider_x": ""},
                "mux": {"enabled": False, "concurrency": 8},
                "domain_strategy": "AsIs",
                "send_through": "",
            }
        ],
        "settings": {
            "routing_strategy": "AsIs",
            "freedom_strategy": "AsIs",
            "log_level": "warning",
            "access_log": False,
            "mask_address": "",
            "dns_log": False,
            "dns_strategy": "UseIP",
            "dns_servers": "[]",
            "dns_hosts": "{}",
            "dns_disable_cache": False,
            "dns_disable_fallback": False,
            "stats_inbound": True,
            "stats_outbound": False,
            "stats_user": False,
            "conn_idle": 300,
            "buffer_size": 4,
            "sniffing_default": False,
            "default_outbound": "direct",
            "block_torrent": False,
            "blocked_ips": [],
            "blocked_domains": [],
            "direct_ips": [],
            "direct_domains": [],
            "advanced_json": "{}",
            "observatory": {
                "enabled": False,
                "selector": [],
                "probe_url": "",
                "probe_interval": "1m",
                "concurrency": False,
            },
        },
    }


def inbound_payload(**changes):
    outbound = editor_payload()["outbounds"][0]
    return {
        "id": "entry",
        "tag": "entry",
        "remark": "",
        "enable": True,
        "listen": "0.0.0.0",
        "port": 443,
        "protocol": "vmess",
        "clients": [],
        "ss": {"method": "aes-128-gcm", "password": "", "network": "tcp,udp"},
        "accounts": [],
        "udp": False,
        "transport": outbound["transport"],
        "security": "none",
        "tls": outbound["tls"],
        "reality": {
            "target": "",
            "server_names": [],
            "private_key": "",
            "public_key": "",
            "short_ids": [],
            "fingerprint": "",
            "spider_x": "",
        },
        "sniffing": {"enabled": False, "dest_override": [], "route_only": False},
        **changes,
    }


class DirectoryTests(MemoryCase):
    def seed(self, count):
        with Session(self.engine) as session:
            for number in range(3, count + 3):
                cid = str(number)
                session.add(
                    Client(
                        id=cid,
                        name="node-" + cid,
                        domain=cid + ".example",
                        token_hash=cid.zfill(64),
                        token_ciphertext="unused",
                        runtime=ClientRuntime(),
                    )
                )
                session.add(
                    XrayVersion(
                        id=str(10000 + number),
                        client_id=cid,
                        version=1,
                        digest="a" * 64,
                        editor={"inbounds": [Inbound.model_validate(inbound_payload()).model_dump(by_alias=True)]},
                        config="{}",
                        actor="test",
                        description="",
                    )
                )
                session.add(
                    XrayPublication(id=str(20000 + number), client_id=cid, version=1, status="applied", report={})
                )
            session.commit()

    def record_queries(self):
        statements = []

        def record(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", record)
        self.addCleanup(event.remove, self.engine, "before_cursor_execute", record)
        return statements

    async def test_directory_has_constant_query_count_and_no_nested_session(self):
        self.seed(20)
        statements = self.record_queries()
        result = await resources.directory(self.state.resources, "1")
        self.assertEqual(len(result["targets"]), 20)
        self.assertEqual(len(statements), 5)
        self.assertEqual(self.sessions, [(False, None)])
        self.assertEqual(result["users"], [])
        target = result["targets"][0]
        self.assertEqual(
            set(target),
            {
                "kind",
                "client_id",
                "resource_id",
                "address",
                "port",
                "label",
                "networks",
                "proxy_available",
                "proxy_reason",
            },
        )
        self.assertTrue(target["proxy_available"])
        self.assertNotIn("clientId", target)

    async def test_new_pending_publication_excludes_old_applied_target(self):
        self.seed(1)
        with Session(self.engine) as session:
            session.add(XrayPublication(id="99999", client_id="3", version=1, status="pending", report={}))
            session.commit()
        self.assertEqual((await resources.directory(self.state.resources, "1"))["targets"], [])

    async def test_missing_current_client_fails_without_opening_second_session(self):
        with self.assertRaises(NotFound):
            await resources.directory(self.state.resources, "999")
        self.assertEqual(self.sessions, [(False, None)])

    async def test_choices_batches_clients_and_retains_draft_override(self):
        self.seed(10)
        payload = editor_payload()
        payload["inbounds"] = [inbound_payload(id="draft", port=444)]
        editor = Editor.model_validate(payload)
        configurations = [SimpleNamespace(client_id=str(cid), editor=editor) for cid in range(3, 13)]
        statements = self.record_queries()
        result = await resources.choices(self.state.resources, "1", configurations)
        self.assertEqual(len(statements), 5)  # Drafts need no published-version lookup.
        self.assertEqual(self.sessions, [(False, None), (False, None)])
        self.assertEqual(len(result["targets"]), 10)
        self.assertTrue(all(row["resource_id"] == "draft" and row["port"] == 444 for row in result["targets"]))


class EditorTests(MemoryCase):
    async def test_disabled_external_target_must_still_exist(self):
        data = editor_payload()
        data["outbounds"].append(
            {
                **data["outbounds"][0],
                "tag": "old",
                "id": "old",
                "enabled": False,
                "target": {"kind": "external", "resource_id": "800"},
            }
        )
        with self.assertRaises(Conflict):
            await self.save_editor(data)

    async def save_editor(self, payload):
        # Avoid filesystem ID reservations; all actual validation and config generation run.
        with patch.object(self.id_generator, "next", return_value="999"):
            return await xray.save(self.state, "1", 1, payload, "save", "tester")

    async def test_inbound_filter_is_versioned_separately_from_native_config(self):
        payload = editor_payload()
        payload["inbounds"] = [inbound_payload(id="inbound")]
        first = await self.save_editor(payload)
        self.assertEqual(first["editor"]["inbounds"][0]["ip_filter"], {"mode": "off", "entries": []})
        payload["inbounds"][0]["ip_filter"] = {
            "mode": "allow",
            "entries": ["::ffff:192.0.2.1", "2001:db8::1/64", "GeoIP:CN", "geoip:cn"],
        }
        second = await xray.save(self.state, "1", first["version"], payload, "filter", "tester")
        self.assertEqual(second["version"], first["version"] + 1)
        self.assertEqual(first["config"], second["config"])
        with Session(self.engine) as session:
            row = session.scalar(select(XrayVersion).where(XrayVersion.version == second["version"]))
            assert row
            self.assertEqual(
                row.editor["inbounds"][0]["ipFilter"],
                {"mode": "allow", "entries": ["192.0.2.1/32", "2001:db8::/64", "geoip:cn"]},
            )

    async def test_inbound_filter_errors(self):
        payload = editor_payload()
        for entries, message in [([], "白名单至少"), (["::1", "bad"], "第 2 行"), (["::1"] * 257, "最多 256")]:
            payload["inbounds"] = [inbound_payload(ipFilter={"mode": "allow", "entries": entries})]
            with self.assertRaisesRegex(Invalid, message):
                await self.save_editor(payload)

    async def test_raw_save_validates_and_dumps_editor_once(self):
        original_dump = Editor.model_dump
        with (
            patch.object(Editor, "model_validate", wraps=Editor.model_validate) as validate,
            patch.object(Editor, "model_dump", autospec=True, side_effect=original_dump) as dump,
        ):
            result = await self.save_editor(editor_payload())
        self.assertEqual(validate.call_count, 1)
        self.assertEqual(dump.call_count, 1)
        self.assertEqual(set(result), {"version", "editor", "config"})
        self.assertIn("routing_strategy", result["editor"]["settings"])
        self.assertEqual(result["config"]["_shion"]["metrics"], {"inbound": {}})
        with Session(self.engine) as session:
            stored = required_row(session, XrayVersion, "999")
            self.assertEqual(xray.redact(json.loads(stored.config)), result["config"])
            self.assertEqual(hashlib.sha256(stored.config.encode()).hexdigest(), stored.digest)
            self.assertEqual(xray.wire_config(stored.config), stored.config)

    async def test_api_validated_editor_is_not_revalidated_or_dumped_twice(self):
        request = Save.model_validate({"base": 1, "editor": editor_payload()})
        original_dump = Editor.model_dump
        with (
            patch.object(Editor, "model_validate", wraps=Editor.model_validate) as validate,
            patch.object(Editor, "model_dump", autospec=True, side_effect=original_dump) as dump,
        ):
            await self.save_editor(request.editor)
        validate.assert_not_called()
        self.assertEqual(dump.call_count, 1)

    def test_wire_config_returns_exact_text_without_parsing(self):
        text = '{ "outbounds" : [] }\n'
        with patch.object(xray.json, "loads", side_effect=AssertionError("must not parse")):
            self.assertIs(xray.wire_config(text), text)

    async def test_warp_field_remains_optional_and_missing_profile_is_rejected(self):
        from app.models import WarpAccount, WarpProfile

        for model in (WarpAccount, WarpProfile):
            table = model.__table__
            assert isinstance(table, Table)
            table.create(self.engine)
        self.assertFalse(Outbound.model_fields["warp"].is_required())
        payload = editor_payload()
        payload["outbounds"][0].update(protocol="wireguard", warp="123")
        with self.assertRaises(Invalid) as failure:
            await self.save_editor(payload)
        self.assertEqual(failure.exception.code, "warp_profile_unavailable")

    def test_compiler_preserves_policy_and_management_listener_validation(self):
        for advanced in (
            {"policy": {"levels": {"0": "bad"}}},
            {"policy": {"system": []}},
            {"api": {}},
            {"metrics": {}},
        ):
            with self.subTest(advanced=advanced):
                payload = editor_payload()
                payload["settings"]["advanced_json"] = json.dumps(advanced)
                data = Editor.model_validate(payload).model_dump(by_alias=True)
                with self.assertRaises(Invalid):
                    config.generate(data)


class EmptyLookupTests(DomainCase):
    def capture_queries(self):
        statements = []

        def capture(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", capture)
        self.addCleanup(event.remove, self.engine, "before_cursor_execute", capture)
        return statements

    def assert_no_empty_lookup(self, statements):
        self.assertTrue(statements)
        self.assertFalse(any("1!=1" in sql or "1 != 1" in sql for sql in statements), statements)

    async def test_directory_and_empty_choices_skip_versions_and_draft_client_query(self):
        statements = self.capture_queries()
        for fetch in (resources.directory, resources.choices):
            statements.clear()
            result = await fetch(self.state.resources, "1", *([[]] if fetch is resources.choices else []))
            self.assertEqual(result, {"targets": [], "users": []})
            self.assertEqual(len(statements), 4)
            self.assertFalse(any("FROM xray_versions" in sql for sql in statements))
            self.assert_no_empty_lookup(statements)

    async def test_directory_without_other_clients_skips_publication_query(self):
        with Session(self.engine) as session:
            required_row(session, Client, "2").enabled = False
            session.commit()
        statements = self.capture_queries()
        self.assertEqual(await resources.directory(self.state.resources, "1"), {"targets": [], "users": []})
        self.assertEqual(len(statements), 3)
        self.assert_no_empty_lookup(statements)

    async def test_notification_page_without_task_ids_preserves_response(self):
        notices = notifications.NotificationState(self.db, TaskState(self.db))
        await notifications.notify(notices, "alert:suppressed", "标题", "正文")
        statements = self.capture_queries()
        result = await records.page(self.db, Notification, 1, 10, [])
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["items"][0]["delivery_status"], "suppressed")
        self.assertIsNone(result["items"][0]["user_id"])
        self.assertIsNone(result["items"][0]["read_at"])
        self.assertEqual(len(statements), 2)
        self.assert_no_empty_lookup(statements)
        statements.clear()
        empty = await records.page(self.db, Notification, 2, 10, [])
        self.assertEqual(empty["items"], [])
        self.assertEqual(len(statements), 2)
        self.assert_no_empty_lookup(statements)

    async def test_get_state_filters_empty_runtime_revisions_before_query(self):
        await settings.write_setting(self.db, "geodata.config", GeoDataSetting(revision="initialized"))
        self.clients.seen["1"] = time.monotonic()
        statements = self.capture_queries()
        for runtime in (None, self.status(), self.status(applied_revision="10")):
            if runtime is not None:
                self.state.observed["1"] = (time.monotonic(), runtime)
            statements.clear()
            result = await xray.get_state(self.state, "1")
            has_revision = bool(runtime and runtime["applied_revision"])
            self.assertEqual(result["running_version"], 1 if has_revision else 0)
            self.assertEqual(sum("FROM xray_publications" in sql for sql in statements), 2 if has_revision else 1)
            self.assert_no_empty_lookup(statements)
