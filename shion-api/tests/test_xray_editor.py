"""Xray editor validation and versioned inbound access filters."""

import json
from unittest.mock import patch

from sqlalchemy import select
from sqlalchemy.orm import Session
from support import MemoryCase

from app.common.errors import Conflict, Invalid
from app.models import Base, Plan, PlanInbound, XrayVersion
from app.schemas.xray_editor import Editor
from app.services.xray import config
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
        self.assertFalse(first["editor"]["inbounds"][0]["forbid_direct_use"])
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

    async def test_route_only_inbound_requires_detaching_all_plans(self):
        Base.metadata.create_all(self.engine, tables=[Base.metadata.tables[key] for key in ("plans", "plan_inbounds")])
        payload = editor_payload()
        payload["inbounds"] = [inbound_payload(id="inbound")]
        first = await self.save_editor(payload)
        with Session(self.engine) as session:
            for pid, name in [("51", "Standard"), ("52", "Premium")]:
                session.add(
                    Plan(
                        id=pid,
                        name=name,
                        description="",
                        group_name="",
                        is_favorite=False,
                        cycle_days=30,
                        is_reset=False,
                        reset_day=1,
                    )
                )
                session.add(PlanInbound(plan_id=pid, inbound_id="102"))
            session.commit()
        payload["inbounds"][0]["forbid_direct_use"] = True
        with self.assertRaises(Conflict) as caught:
            await xray.save(self.state, "1", first["version"], payload, "restrict", "tester")
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("Standard", caught.exception.detail)
        self.assertIn("Premium", caught.exception.detail)
        with Session(self.engine) as session:
            session.query(PlanInbound).delete()
            session.commit()
        saved = await xray.save(self.state, "1", first["version"], payload, "restrict", "tester")
        self.assertTrue(saved["editor"]["inbounds"][0]["forbid_direct_use"])
        self.assertEqual(saved["config"], first["config"])
        with Session(self.engine) as session:
            row = session.scalar(select(XrayVersion).where(XrayVersion.version == saved["version"]))
            assert row
            self.assertTrue(row.editor["inbounds"][0]["forbidDirectUse"])

    async def test_inbound_filter_errors(self):
        payload = editor_payload()
        for entries in ([], ["::1", "bad"], ["::1"] * 257):
            payload["inbounds"] = [inbound_payload(ipFilter={"mode": "allow", "entries": entries})]
            with self.assertRaises(Invalid):
                await self.save_editor(payload)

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
