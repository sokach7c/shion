"""Port forwarding, grant references and endpoint-only subscription relays."""

import base64
import json
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy import select
from support import SQLiteCase
from test_plans_core import period
from test_xray_editor import editor_payload, inbound_payload

from app.api.v1 import deps, plans
from app.common.errors import Conflict, Invalid
from app.lifecycle import build_resources
from app.models import Client, ClientFakeSite, ClientRuntime, InboundIdentity, User, XrayPublication
from app.schemas.config import AppConfig
from app.schemas.plans import Assignment, DirectInbound, PlanPatch, PlanPayload
from app.schemas.subscription import SubscriptionTemplateSettings
from app.schemas.xray_dto import editor_dto
from app.schemas.xray_editor import Editor, PortForward
from app.services.fleet import clients
from app.services.plans import direct, service
from app.services.plans.authorization import route_targets
from app.services.subscription import delivery, personal, settings
from app.services.xray import config, resources
from app.services.xray import service as xray

CUSTOM = {"id": "plain", "port": 8443, "target_type": "custom", "target_address": "example.org", "target_port": 443}
TARGET = {"kind": "inbound", "client_id": "1", "resource_id": "entry"}
FORWARD = {"id": "relay", "port": 9443, "target_type": "inbound", "target_inbound": TARGET}
REF = {"client_id": "2", "forward_id": "relay"}


@pytest.mark.parametrize(
    "changes",
    [
        {"id": "bad/id"},
        {"port": 0},
        {"network": "icmp"},
        {"listen": "example.org"},
        {"target_address": ""},
        {"target_address": "https://example.org"},
        {"target_address": "1.2.3.999"},
        {"target_port": None},
        {"target_port": 65536},
        {"target_inbound": TARGET},
    ],
)
def test_invalid_custom_forwards(changes):
    with pytest.raises(ValidationError):
        PortForward.model_validate({**CUSTOM, **changes})


@pytest.mark.parametrize(
    "changes",
    [
        {"target_inbound": None},
        {"target_inbound": {"kind": "external", "resource_id": "1"}},
        {"target_inbound": {**TARGET, "client_id": None}},
        {"target_address": "::1"},
        {"target_port": 443},
    ],
)
def test_invalid_inbound_forwards(changes):
    with pytest.raises(ValidationError):
        PortForward.model_validate({**FORWARD, **changes})


def test_custom_forward_compilation_and_listener_networks():
    payload = editor_payload()
    assert Editor.model_validate(payload).forwards == []
    payload["inbounds"] = [inbound_payload()]
    payload["outbounds"].append({**payload["outbounds"][0], "tag": "block", "id": "block", "protocol": "blackhole"})
    payload["settings"]["blocked_ips"] = ["geoip:private"]
    udp = {**CUSTOM, "id": "dns", "network": "udp", "port": 443, "listen": "localhost", "target_address": "::1"}
    payload["forwards"] = [CUSTOM, udp, {**CUSTOM, "id": "off", "enable": False}]
    editor = Editor.model_validate(payload).model_dump(by_alias=True)
    assert Editor.model_validate(editor_dto(editor)).model_dump(by_alias=True) == editor
    _, compiled = config.generate(editor)
    assert compiled["inbounds"][1:] == [
        {
            "protocol": "dokodemo-door",
            "tag": "shion-fwd-plain",
            "port": 8443,
            "settings": {"address": "example.org", "port": 443, "network": "tcp,udp"},
        },
        {
            "protocol": "dokodemo-door",
            "tag": "shion-fwd-dns",
            "port": 443,
            "listen": "localhost",
            "settings": {"address": "::1", "port": 443, "network": "udp"},
        },
    ]
    assert compiled["routing"]["rules"][:2] == [
        {"ruleTag": "shion-fwd-direct", "inboundTag": ["shion-fwd-plain", "shion-fwd-dns"], "outboundTag": "direct"},
        {"ruleTag": "builtin-block-ip", "ip": ["geoip:private"], "outboundTag": "block"},
    ]
    with pytest.raises(ValidationError):
        Editor.model_validate({**payload, "forwards": [CUSTOM, CUSTOM]})
    for colliding_port in (443, 8443):
        editor["forwards"][1].update(port=colliding_port, network="tcp")
        with pytest.raises(Invalid, match="冲突"):
            config.generate(editor)
    editor["forwards"][1]["enable"] = False
    editor["outbounds"][0]["enabled"] = False
    with pytest.raises(Invalid, match="Freedom"):
        config.generate(editor)


class RelayTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.state = build_resources(AppConfig.model_validate({"auth": {"secret_key": "offline-relay-" * 4}}), self.db)
        self.addAsyncCleanup(self.state.tasks.close)
        async with self.db.session(write=True) as session:
            for cid, name in [("1", "Tokyo"), ("2", "Hong Kong")]:
                session.add(
                    Client(
                        id=cid,
                        name=name,
                        domain=f"node{cid}.example",
                        token_hash=cid * 64,
                        token_ciphertext="unused",
                        provider="Provider",
                        runtime=ClientRuntime(country="CN", city="City"),
                    )
                )
                self.state.clients.seen[cid] = time.monotonic()
                session.add(User(id=cid, username=f"test{cid}", password_hash="unused"))
        self.landing = {**editor_payload(), "inbounds": [inbound_payload()]}
        self.relay = {**editor_payload(), "forwards": [FORWARD, CUSTOM]}
        self.rule = {"key": "1:entry", "relay_forwards": [REF, REF]}

    async def save(self, cid, editor, base=0):
        return await xray.save(self.state.xray, cid, base, editor, "test", "admin")

    async def publish(self, cid, number=1, previous="0"):
        result = await xray.publish(self.state.xray, cid, number, previous, False, None)
        async with self.db.session(write=True) as session:
            publication = await session.get(XrayPublication, result["id"])
            assert publication
            publication.status = "applied"
        return result["id"]

    async def setup_relay(self):
        await self.save("1", self.landing)
        await self.publish("1")
        return await self.save("2", self.relay)

    async def bind(self, rule, uid="1"):
        return await direct.save(self.state.plans, uid, DirectInbound.model_validate({**rule, **period()}))

    async def test_target_resolution_identity_fingerprint_and_protection(self):
        result = await self.setup_relay()
        native = result["config"]["inbounds"][0]
        self.assertEqual(native["settings"], {"address": "node1.example", "port": 443, "network": "tcp,udp"})
        self.assertEqual(result["config"]["_shion"]["metrics"], {"inbound": {}})
        self.assertNotIn("sniffing", native)
        async with self.db.session(write=True) as session:
            self.assertIsNone(await session.scalar(select(InboundIdentity).where(InboundIdentity.client_id == "2")))
            target = await session.get(Client, "1")
            assert target
            target.domain = "changed.example"
        with self.assertRaisesRegex(Conflict, "重新保存"):
            await self.publish("2")
        async with self.db.session(write=True) as session:
            target = await session.get(Client, "1")
            assert target
            target.domain = None
        with self.assertRaisesRegex(Conflict, "缺少连接域名"):
            await self.save("2", self.relay, 1)
        async with self.db.session(write=True) as session:
            target = await session.get(Client, "1")
            assert target
            target.domain = "node1.example"
            editor = Editor.model_validate(self.relay).model_dump(by_alias=True)
            resolved = await resources.resolve(self.state.xray.resources, session, "2", editor)
            alternate = Editor.model_validate({**self.landing, "inbounds": [inbound_payload(port=444)]})
            other = await resources.resolve(
                self.state.xray.resources,
                session,
                "2",
                editor,
                sources={"1": (target, SimpleNamespace(editor=alternate.model_dump(by_alias=True)))},
            )
            self.assertNotEqual(resolved["hashes"], other["hashes"])
        await self.publish("2")
        async with self.db.session() as session:
            self.assertEqual(await route_targets(session, {"1"}), {})
        with self.assertRaisesRegex(Conflict, "引用"):
            await clients.remove(self.state.clients, "1")
        for inbounds in ([], [inbound_payload(enable=False)]):
            with self.assertRaisesRegex(Conflict, "引用|转发"):
                await self.save("1", {**self.landing, "inbounds": inbounds}, 1)
        with self.assertRaisesRegex(Invalid, "自身"):
            await self.save("1", {**self.landing, "forwards": [FORWARD]}, 1)
        with self.assertRaisesRegex(Invalid, "前缀"):
            await self.save("2", {**self.relay, "inbounds": [inbound_payload(tag="shion-fwd-relay")]}, 1)

    async def test_catalog_and_package_and_direct_protection(self):
        self.landing["inbounds"].append(inbound_payload(id="second", tag="second", port=444))
        self.relay["forwards"].append({**FORWARD, "id": "disabled", "enable": False})
        await self.setup_relay()
        app = FastAPI()
        app.state.resources = self.state
        app.include_router(plans.router, prefix="/api/v1")
        app.dependency_overrides[deps.require_admin] = lambda: {"sub": "1"}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            path = "/api/v1/plans/relay-forwards"
            item = (await http.get(path)).json()["data"]["items"]
            self.assertEqual(
                item,
                [
                    {
                        **REF,
                        "client_name": "Hong Kong",
                        "target_key": "1:entry",
                        "host": "node2.example",
                        "port": 9443,
                        "network": "tcp,udp",
                        "remark": "",
                        "online": True,
                        "published": False,
                    }
                ],
            )
            await self.publish("2")
            self.assertTrue((await http.get(path)).json()["data"]["items"][0]["published"])
        for rule in [
            {**self.rule, "key": "1:second"},
            {**self.rule, "relay_forwards": [dict(REF, client_id="9")]},
            *[{**self.rule, "relay_forwards": [dict(REF, forward_id=fid)]} for fid in ("disabled", "plain", "missing")],
        ]:
            with self.assertRaises(Invalid):
                await self.bind(rule)
            with self.assertRaises(Invalid):
                await service.save_plan(
                    self.state.plans, PlanPayload.model_validate({"name": "bad", "inbounds": [rule]})
                )
        pid = await service.save_plan(
            self.state.plans, PlanPayload.model_validate({"name": "test", "inbounds": [self.rule]})
        )
        await service.assign(self.state.plans, "1", Assignment.model_validate({"plan_id": pid, **period()}))
        listing = await service.list_items(self.state.plans)
        plan = listing["plans"][0]
        self.assertEqual(plan["inbounds"][0]["relay_forwards"], [REF])
        self.assertEqual(len((await personal.export(self.state.subscription, "1"))["nodes"]), 2)
        await self.bind(self.rule, "2")
        self.assertEqual((await direct.listing(self.db))["bindings"][0]["relay_forwards"], [REF])
        for owner in ("套餐", "用户直绑"):
            retarget = {**FORWARD, "target_inbound": {**TARGET, "resource_id": "second"}}
            for forwards in ([], [{**FORWARD, "enable": False}], [{**CUSTOM, "id": "relay"}], [retarget]):
                with self.assertRaisesRegex(Conflict, owner):
                    await self.save("2", {**self.relay, "forwards": forwards}, 1)
            with self.assertRaisesRegex(Conflict, owner):
                await clients.remove(self.state.clients, "2")
            if owner == "套餐":
                update = PlanPatch.model_validate(
                    {"expected_updated_at": plan["updated_at"], "inbounds": [{"key": "1:entry"}]}
                )
                await service.save_plan(self.state.plans, update, pid, partial=True)
        binding = (await direct.listing(self.db))["bindings"][0]
        await direct.remove(self.db, "2", binding["id"], binding["updated_at"])
        await clients.remove(self.state.clients, "2")

    async def test_all_protocols_reuse_landing_credentials_and_transports(self):
        reality = {
            **inbound_payload()["reality"],
            "private_key": "A" * 43,
            "server_names": ["secure.example"],
            "target": "secure.example:443",
            "short_ids": ["01"],
        }
        tls = {
            **inbound_payload()["tls"],
            "cert_file": "/tls/cert",
            "key_file": "/tls/key",
            "server_name": "tls.example",
        }
        ws = {**inbound_payload()["transport"], "network": "ws", "path": "/socket", "host": "ws.example"}
        protocols = {
            "vless": {"security": "reality", "reality": reality},
            "vmess": {"transport": ws},
            "trojan": {"security": "tls", "tls": tls},
            "shadowsocks": {},
            "hysteria": {"security": "tls", "tls": tls},
        }
        self.landing["inbounds"] = [
            inbound_payload(id=p, tag=p, protocol=p, port=443 + i, **opts)
            for i, (p, opts) in enumerate(protocols.items())
        ]
        self.relay["forwards"] = [
            {**FORWARD, "id": p, "port": 9443 + i, "target_inbound": {**TARGET, "resource_id": p}}
            for i, p in enumerate(protocols)
        ]
        await self.setup_relay()
        await self.publish("2")
        for p in protocols:
            await self.bind({"key": "1:" + p, "relay_forwards": [{**REF, "forward_id": p}]})
        result = await personal.export(self.state.subscription, "1")
        self.assertFalse(result["warnings"])
        nodes = {node["key"]: node for node in result["nodes"]}
        self.assertEqual(len(nodes), 10)
        for i, p in enumerate(protocols):
            protocol = "hysteria2" if p == "hysteria" else p
            original, relay = nodes[f"1:{p}:{protocol}"], nodes[f"1:{p}:relay:2:{p}:{protocol}"]
            self.assertEqual(relay["name"], original["name"] + "·HongKong中转")
            if p == "vmess":
                direct_json, relay_json = [
                    json.loads(base64.b64decode(node["link"].split("//")[1])) for node in (original, relay)
                ]
                self.assertEqual(
                    relay_json, {**direct_json, "ps": relay["name"], "add": "node2.example", "port": str(9443 + i)}
                )
                self.assertEqual(relay_json["path"], "/socket")
                continue
            before, after = urlsplit(original["link"]), urlsplit(relay["link"])
            self.assertEqual((before.hostname, before.port), ("node1.example", 443 + i))
            self.assertEqual((after.hostname, after.port), ("node2.example", 9443 + i))
            self.assertEqual(
                (before.username, before.password, before.query), (after.username, after.password, after.query)
            )
            if p == "vless":
                self.assertIn("pbk", parse_qs(after.query))
                self.assertEqual(parse_qs(after.query)["sni"], ["secure.example"])

    async def test_offline_and_missing_relays_preserve_direct_and_fingerprint(self):
        await self.setup_relay()
        await self.bind(self.rule)
        first = await delivery.fingerprint(self.db, "1")
        result = await personal.export(self.state.subscription, "1")
        self.assertEqual(len(result["nodes"]), 1)
        self.assertIn("中转", result["warnings"][0])
        data, _, _ = await personal.download_by_user(self.state.subscription, "1", "base64")
        self.assertEqual(base64.b64decode(data).decode(), result["nodes"][0]["link"])
        await self.publish("2")
        second = await delivery.fingerprint(self.db, "1")
        self.assertNotEqual(first, second)
        await settings.update(
            self.db,
            SubscriptionTemplateSettings(node_name_template="{{ relay.name }}-{{ entry.host }}-{{ entry.port }}"),
        )

        async def available():
            async with self.db.session() as session:
                return await delivery.generate(
                    self.state.plans, self.state.clients, session, await session.get(User, "1"), None
                )

        result = await available()
        self.assertEqual(
            [item["name"] for item in result["entries"]], ["-node1.example-443", "Hong Kong-node2.example-9443"]
        )
        self.assertEqual(result["entries"][1]["key"], "1:entry:relay:2:relay")
        self.state.clients.seen.pop("2")
        result = await available()
        self.assertEqual(len(result["nodes"]), 1)
        self.assertIn("离线", result["warnings"][0])
        binding = (await direct.listing(self.db))["bindings"][0]
        await self.bind({"key": "1:entry", "expected_updated_at": binding["updated_at"]})
        self.assertNotEqual(second, await delivery.fingerprint(self.db, "1"))
        await self.save("2", {**self.relay, "forwards": []}, 1)

    async def test_forward_cannot_claim_deployed_site_tcp_port(self):
        async with self.db.session(write=True) as session:
            session.add(ClientFakeSite(client_id="1", site_id="blog", address="127.0.0.1", port=8443))
        with self.assertRaisesRegex(Conflict, "伪装站"):
            await self.save("1", {**editor_payload(), "forwards": [CUSTOM]})
        await self.save("1", {**editor_payload(), "forwards": [{**CUSTOM, "network": "udp"}]})

    async def test_tls_relay_falls_back_sni_to_landing_host(self):
        tls_no_sni = {
            **inbound_payload()["tls"],
            "cert_file": "/tls/cert",
            "key_file": "/tls/key",
            "server_name": "",
        }
        cases = {
            "vless": {"security": "tls", "tls": tls_no_sni},
            "vmess": {"security": "tls", "tls": tls_no_sni},
            "trojan": {"security": "tls", "tls": tls_no_sni},
            "hysteria": {"security": "tls", "tls": tls_no_sni},
        }
        self.landing["inbounds"] = [
            inbound_payload(id=p, tag=p, protocol=p, port=5443 + i, **opts) for i, (p, opts) in enumerate(cases.items())
        ]
        self.relay["forwards"] = [
            {**FORWARD, "id": p, "port": 10443 + i, "target_inbound": {**TARGET, "resource_id": p}}
            for i, p in enumerate(cases)
        ]
        await self.setup_relay()
        await self.publish("2")
        for p in cases:
            await self.bind({"key": "1:" + p, "relay_forwards": [{**REF, "forward_id": p}]})
        result = await personal.export(self.state.subscription, "1")
        nodes = {node["key"]: node for node in result["nodes"]}
        for p in cases:
            protocol = "hysteria2" if p == "hysteria" else p
            relay_node = nodes[f"1:{p}:relay:2:{p}:{protocol}"]
            if p == "vmess":
                relay_json = json.loads(base64.b64decode(relay_node["link"].split("//")[1]))
                self.assertEqual(relay_json["add"], "node2.example")
                self.assertEqual(relay_json["sni"], "node1.example")
            else:
                parsed = urlsplit(relay_node["link"])
                self.assertEqual(parsed.hostname, "node2.example")
                self.assertEqual(parse_qs(parsed.query)["sni"], ["node1.example"])

    async def test_forward_error_details_and_requires_applied_target(self):
        with self.assertRaisesRegex(Invalid, "端口转发.*纯 IP 或域名"):
            await self.save("2", {**editor_payload(), "forwards": [{**CUSTOM, "target_address": "example.org:443"}]})
        await self.save("1", self.landing)
        pub = await xray.publish(self.state.xray, "1", 1, "0", False, None)
        async with self.db.session(write=True) as session:
            row = await session.get(XrayPublication, pub["id"])
            assert row
            row.status = "failed"
        with self.assertRaisesRegex(Conflict, "尚未确认生效"):
            await self.save("2", self.relay)
        async with self.db.session(write=True) as session:
            row = await session.get(XrayPublication, pub["id"])
            assert row
            row.status = "applied"
        await self.save("2", {**editor_payload(), "forwards": [{**FORWARD, "remark": "香港入口"}]})
        await self.publish("2")
        pid = await service.save_plan(
            self.state.plans, PlanPayload.model_validate({"name": "旗舰版", "inbounds": [self.rule]})
        )
        await self.bind(self.rule, "2")
        with self.assertRaisesRegex(Conflict, "香港入口.*套餐「旗舰版」.*用户直绑（test2）"):
            await self.save("2", {**editor_payload(), "forwards": []}, 1)
        plan = (await service.list_items(self.state.plans))["plans"][0]
        await service.save_plan(
            self.state.plans,
            PlanPatch.model_validate({"expected_updated_at": plan["updated_at"], "inbounds": [{"key": "1:entry"}]}),
            pid,
            partial=True,
        )
        with self.assertRaisesRegex(Conflict, "香港入口.*用户直绑（test2）"):
            await clients.remove(self.state.clients, "2")
