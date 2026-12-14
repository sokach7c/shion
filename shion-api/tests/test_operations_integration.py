"""End-to-end operations: certificates, fake sites, WARP and backups."""

import asyncio
import base64
import io
import json
import sqlite3
import time
import zipfile
from unittest.mock import AsyncMock, Mock, patch

import httpx
from sqlalchemy import select, text
from support import SQLiteCase
from test_xray_editor import inbound_payload

from app.common.errors import Conflict, Invalid, NotFound, Unauthorized
from app.lifecycle import build_resources
from app.models import (
    CertificateDnsCredential,
    CertificateExecution,
    Client,
    ClientFakeSite,
    ClientRuntime,
    Task,
    WarpOperation,
)
from app.schemas import certificates as cert_dto
from app.schemas import fake_sites as site_dto
from app.schemas import warp as warp_dto
from app.schemas.config import AppConfig
from app.schemas.persistent_settings import AccessSetting, FakeSiteRepoSetting
from app.schemas.system_settings import AccessSettings
from app.services.certificates import issuer, websites
from app.services.certificates import service as certs
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.fleet import fake_sites as sites
from app.services.fleet.transport import AgentResponseError
from app.services.system import access, backups
from app.services.system.settings import write_setting
from app.services.system.tasks import TaskFailure
from app.services.xray import service as xray
from app.services.xray import warp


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


def warp_report():
    return {
        "status": "registered",
        "device_id": "device",
        "addr_v4": "172.16.0.2",
        "addr_v6": "2606:4700::2",
        "license_active": False,
        "outbounds": [
            {
                "tag": tag,
                "protocol": "wireguard",
                "settings": {
                    "secretKey": base64.b64encode(b"k" * 32).decode(),
                    "address": ["172.16.0.2/32"],
                    "reserved": [1, 2, 3],
                    "peers": [
                        {
                            "publicKey": base64.b64encode(b"p" * 32).decode(),
                            "endpoint": "engage.cloudflareclient.com:2408",
                        }
                    ],
                },
            }
            for tag in ("warp-v4", "warp-v6")
        ],
    }


PASSPHRASE = "Backup-Integration-42"


class OperationsIntegrationTests(SQLiteCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        config = AppConfig.model_validate(
            {"auth": {"secret_key": "batch-two-secret-key-" * 4}, "database": {"path": "nested/shion.db"}}
        )
        self.resources = build_resources(config, self.db)
        self.certs, self.sites, self.warp = self.resources.certificates, self.resources.fake_sites, self.resources.warp
        self.tasks = self.resources.tasks
        self.addAsyncCleanup(self.tasks.close)
        self.addAsyncCleanup(backups.close, self.resources.backups)
        self.call = AsyncMock()
        self.resources.transport.call = self.call
        async with self.db.session(write=True) as session:
            session.add(
                Client(
                    id="1",
                    name="node",
                    token_hash="a" * 64,
                    token_ciphertext="test",
                    agent_address="https://agent.example",
                    runtime=ClientRuntime(),
                )
            )
        await write_setting(self.db, "system.access", AccessSetting(public_url="https://master.example"))

    async def self_signed(self):
        result = await certs.local(
            self.certs, cert_dto.CreateSelfSigned(name="local", domains=["example.com"], issue_now=False)
        )
        await certs.run_issue(self.certs, {"certificate_id": result["id"]})
        return result["id"]

    async def job_payload(self, task_id):
        async with self.db.session() as session:
            row = await session.get(Task, task_id)
            assert row
            return row.payload

    async def finish_job(self, task_id):
        async with self.db.session(write=True) as session:
            task = await session.get(Task, task_id)
            assert task
            task.status = "interrupted"

    async def test_dns_credential_crud_encrypts_once_and_checks_references(self):
        result = await certs.provider(
            self.certs, None, cert_dto.Provider(name="dns", type=cert_dto.DnsProvider.CLOUDFLARE, token="SecretToken")
        )
        pid = result["id"]
        async with self.db.session() as session:
            row = await session.get(CertificateDnsCredential, pid)
            assert row
            self.assertEqual(row.secret, {"token": "SecretToken"})
            raw = await session.scalar(text("SELECT secret FROM certificate_dns_credentials"))
            self.assertNotIn("SecretToken", raw)
            self.assertTrue(raw.startswith("shion:v1:"))
        await certs.provider(self.certs, pid, cert_dto.Provider(name="renamed", type=cert_dto.DnsProvider.CLOUDFLARE))
        await certs.provider(self.certs, pid, cert_dto.Provider(name="renamed", token="Rotated"))
        async with self.db.session() as session:
            provider = await session.get(CertificateDnsCredential, pid)
            assert provider
            self.assertEqual(provider.secret, {"token": "Rotated"})
        with self.assertRaises(Invalid):
            await certs.provider(self.certs, pid, cert_dto.Provider(name="renamed", secret_id="wrong"))
        cid = (
            await certs.acme(
                self.certs,
                cert_dto.CreateAcme(
                    name="ACME",
                    domains=["example.com"],
                    email="a@example.com",
                    dns_provider_id=pid,
                    terms_accepted=True,
                    issue_now=False,
                ),
            )
        )["id"]
        with self.assertRaises(Conflict):
            await certs.remove_provider(self.certs, pid)
        await certs.remove(self.certs, cid)
        await certs.remove_provider(self.certs, pid)

    async def test_self_signed_manual_download_and_flags(self):
        cid = await self.self_signed()
        bundle = await certs.download(self.certs, cid, "bundle")
        with zipfile.ZipFile(io.BytesIO(bundle)) as archive:
            self.assertEqual(set(archive.namelist()), {"fullchain.pem", "privkey.pem"})
            data = cert_dto.Manual(
                name="manual",
                fullchain=archive.read("fullchain.pem").decode(),
                privateKey=archive.read("privkey.pem").decode(),
            )
        mid = (await certs.manual(self.certs, data))["id"]
        for chain in (data.fullchain + data.privateKey, data.privateKey + data.fullchain):
            with self.assertRaises(Invalid):
                issuer.parse_material(chain, data.privateKey)
        normalized = issuer.parse_material("header\n" + data.fullchain, data.privateKey + data.fullchain)
        self.assertEqual(normalized["fullchain"], data.fullchain + "\n")
        self.assertEqual(normalized["private_key"], data.privateKey + "\n")
        await certs.flags(self.certs, mid, cert_dto.Flags(auto_deploy=True))
        with self.assertRaises(Invalid):
            await certs.flags(self.certs, mid, cert_dto.Flags(auto_renew=True))
        result = cert_dto.CertificateList.model_validate(await certs.list_items(self.certs))
        self.assertEqual(len(result.certs), 2)
        async with self.db.session() as session:
            raw = await session.scalar(text("SELECT material FROM certificate_versions LIMIT 1"))
            self.assertNotIn("PRIVATE KEY", raw)
        await certs.remove(self.certs, mid)

    async def test_acme_issue_uses_provider_snapshot_and_preserves_version_on_failure(self):
        pid = (
            await certs.provider(
                self.certs, None, cert_dto.Provider(name="dns", type=cert_dto.DnsProvider.CLOUDFLARE, token="Token")
            )
        )["id"]
        cid = (
            await certs.acme(
                self.certs,
                cert_dto.CreateAcme(
                    name="ACME",
                    domains=["example.com"],
                    email="a@example.com",
                    dns_provider_id=pid,
                    terms_accepted=True,
                    issue_now=False,
                ),
            )
        )["id"]
        material = await asyncio.to_thread(
            issuer.self_signed, {"domains": ["example.com"], "ip_addresses": [], "validity_days": 30}
        )
        with patch.object(issuer, "issue", AsyncMock(return_value=material)) as issue:
            await certs.run_issue(self.certs, {"certificate_id": cid})
            self.assertEqual(issue.call_args.args[3:5], ("cloudflare", {"token": "Token"}))
        before = await certs.download(self.certs, cid, "fullchain")
        with patch.object(issuer, "issue", AsyncMock(side_effect=TaskFailure("dns_challenge_failed", "DNS 失败"))):
            with self.assertRaises(TaskFailure):
                await certs.run_issue(self.certs, {"certificate_id": cid})
        self.assertEqual(await certs.download(self.certs, cid, "fullchain"), before)
        config = cert_dto.Acme(
            name="ACME", domains=["example.com"], email="a@example.com", dns_provider_id=pid, staging=True
        )
        vid, _ = await issuer.material(self.certs, cid, "https://example.com")
        await certs.acme(self.certs, config, cid)
        self.assertTrue((await certs.list_items(self.certs))["certs"][0]["needs_reissue"])
        await issuer.material(self.certs, cid, "https://example.com", vid)
        with patch.object(issuer, "issue", AsyncMock(return_value=material)):
            await certs.run_issue(self.certs, {"certificate_id": cid})
        await certs.acme(self.certs, config.model_copy(update={"staging": False}), cid)
        with self.assertRaises(Conflict):
            await issuer.material(self.certs, cid, "https://example.com")
        await issuer.material(self.certs, cid, "https://example.com", vid)

    async def prepare_deploy(self, cid):
        await certs.get_targets(
            self.certs,
            cid,
            cert_dto.Deployments(deployments=[cert_dto.Deployment(type="agent", client_id="1")], auto_deploy=False),
        )
        task = await certs.enqueue_deploy(self.certs, cid, None)
        return task, await self.job_payload(task)

    async def test_certificate_deployment_is_protected_by_draft_and_runtime(self):
        cid = await self.self_signed()
        deployments = cert_dto.Deployments(
            deployments=[cert_dto.Deployment(type="agent", client_id="1")], auto_deploy=False
        )
        await certs.get_targets(self.certs, cid, deployments)
        cert_path, key_path = cert_dto.deployment_paths(cid)
        payload = editor_payload()
        item = inbound_payload(security="tls")
        item["tls"].update(cert_file=cert_path, key_file=key_path)
        payload["inbounds"] = [item]
        await xray.save(self.resources.xray, "1", 0, payload, "tls", "test")
        with self.assertRaises(Conflict):
            await certs.remove(self.certs, cid)
        await xray.publish(self.resources.xray, "1", 1, "0", False, None)
        item["tls"].update(cert_file="/other.crt", key_file="/other.key")
        await xray.save(self.resources.xray, "1", 1, payload, "new", "test")
        deployments.deployments[0].cert_path = "/etc/shion-agent/certs/other.crt"
        with self.assertRaises(Conflict):
            await certs.get_targets(self.certs, cid, deployments)
        with self.assertRaises(Conflict):
            await certs.get_targets(self.certs, cid, cert_dto.Deployments(deployments=[], auto_deploy=False))

    async def test_certificate_direct_operations_and_receipt_reconciliation(self):
        cid = await self.self_signed()
        task, payload = await self.prepare_deploy(cid)
        self.call.return_value = {
            "status": "success",
            "file_status": "success",
            "reload_status": "skipped",
            "command_status": "skipped",
        }
        await certs.run_deploy(self.certs, payload)
        self.assertEqual(self.call.call_args.args[1:3], ("POST", "/api/v1/operations/certificate"))
        eid = payload["execution_ids"][0]
        await self.finish_job(task)
        await certs.reconcile(self.certs, cid, eid)
        self.assertEqual(self.call.call_args.args[2], "/api/v1/operations/certificate_receipt")
        history = cert_dto.ExecutionHistory.model_validate(await certs.history(self.certs, cid, 0))
        self.assertEqual(history.items[0].status, "success")

    async def test_certificate_disconnect_keeps_unknown_and_queries_only(self):
        cid = await self.self_signed()
        task, payload = await self.prepare_deploy(cid)
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(TaskFailure):
            await certs.run_deploy(self.certs, payload)
        async with self.db.session() as session:
            execution = await session.get(CertificateExecution, payload["execution_ids"][0])
            assert execution
            self.assertEqual(execution.status, "unknown")
            with self.assertRaises(Conflict):
                await certs.protect_client_removal(session, "1")
        await self.finish_job(task)
        self.call.reset_mock()
        self.call.side_effect = None
        self.call.return_value = {"status": "unknown"}
        await certs.reconcile(self.certs, cid, payload["execution_ids"][0])
        self.assertEqual(self.call.call_args.args[2], "/api/v1/operations/certificate_receipt")

    async def test_master_tls_selection_and_hostname_check(self):
        cid = await self.self_signed()
        vid, tls = await issuer.material(self.certs, cid, "https://example.com")
        self.assertTrue(vid)
        self.assertEqual(tls.hostname, "example.com")
        with self.assertRaises(Conflict):
            await issuer.material(self.certs, cid, "https://other.example")
        listener = self.resources.listener
        listener.active = (Mock(),)
        result, intent, loaded = await access.prepare(
            self.resources.access,
            AccessSettings(public_url="https://example.com", https_enabled=True, certificate_id=cid, revision=""),
            None,
        )
        self.assertEqual(result["status"], "pending")
        self.assertIsNotNone(loaded)
        self.assertEqual(intent["desired"]["version_id"], vid)

    async def test_receipt_rotation_and_expiry_never_replay(self):
        cid = await self.self_signed()
        task, payload = await self.prepare_deploy(cid)
        await self.finish_job(task)
        eid = payload["execution_ids"][0]
        async with self.db.session(write=True) as session:
            first = await session.get(CertificateExecution, eid)
            assert first
            first.status = "unknown"
            for _ in range(5):
                session.add(
                    CertificateExecution(
                        version_id=first.version_id,
                        target_id=first.target_id,
                        client_id="1",
                        snapshot={},
                        status="unknown",
                    )
                )
        with patch.object(certs, "reconcile", AsyncMock(side_effect=ConnectionError)) as probe:
            await certs.reconcile_pending(self.certs)
            await certs.reconcile_pending(self.certs)
            execution_ids = {call.args[2] for call in probe.await_args_list}
            self.assertEqual(len(execution_ids), 6)
        for execution_id in execution_ids:
            await certs.apply_result(self.certs, execution_id, {"status": "unknown", "error_code": "receipt_expired"})
        with self.assertRaises(Conflict):
            await certs.reconcile(self.certs, cid, eid)
        with self.assertRaises(Conflict):
            await certs.retry_command(self.certs, cid, eid, None)
        self.assertEqual((await certs.history(self.certs, cid, 0))["items"][0]["error_code"], "receipt_expired")
        await self.finish_job(await certs.enqueue_issue(self.certs, cid))
        await certs.remove(self.certs, cid)

    async def make_site(self):
        root = storage.snapshot(self.db, "a" * 64)
        (root / "blog").mkdir(parents=True, exist_ok=True)
        (root / "blog" / "index.html").write_text("<h1>Shion</h1>")
        (root / "metadata.json").write_text(json.dumps({"sites": [{"id": "blog", "name": "site", "dir": "blog"}]}))
        await write_setting(
            self.db,
            repository.KEY,
            FakeSiteRepoSetting(revision="a" * 64, site_count=1),
        )
        return (await repository.listing(self.sites))[0]

    async def test_cancelled_certificate_and_https_site_skip_unsent_executions(self):
        cert_id = await self.self_signed()
        deploy, payload = await self.prepare_deploy(cert_id)
        await self.tasks.cancel(deploy)
        site = await self.make_site()
        task = await sites.enqueue(
            self.sites,
            "1",
            site_dto.Operation(
                action="deploy", site_id=site["id"], https=True, domain="example.com", certificate_id=cert_id
            ),
        )
        operation = (await self.job_payload(task))["operation"]
        await self.tasks.cancel(task)
        async with self.db.session() as session:
            for eid in (payload["execution_ids"][0], operation["access"]["execution_id"]):
                execution = await session.get(CertificateExecution, eid)
                assert execution
                self.assertEqual((execution.status, execution.error_code), ("failed", "deployment_not_started"))
            await sites.protect_client_removal(session, "1")

    async def test_failed_deploy_does_not_change_binding_on_stop_or_allow_delete(self):
        await self.make_site()
        async with self.db.session(write=True) as session:
            row = ClientFakeSite(
                client_id="1", site_id="previous", status="confirmed", result={"applied_digest": "f" * 64}
            )
            session.add(row)
            await session.flush()
        task = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="deploy", site_id="blog", expected_updated_at=row.updated_at)
        )
        await self.tasks.cancel(task)
        for action in ("stop", "start"):
            async with self.db.session() as session:
                row = await sites.binding(session, "1")
                assert row
                self.assertIsNone(row.pending_site_id)
                self.assertEqual(row.site_id, "previous")
                with self.assertRaises(Conflict):
                    await sites.protect_client_removal(session, "1")
            task = await sites.enqueue(
                self.sites,
                "1",
                site_dto.Operation.model_validate({"action": action, "expected_updated_at": row.updated_at}),
            )
            operation = (await self.job_payload(task))["operation"]
            await self.finish_job(task)
            enabled = action == "start"
            reply = {
                **operation,
                "operation_id": operation["id"],
                "status": "confirmed",
                "running": enabled,
                "enabled": enabled,
            }
            for wrong in ({"running": not enabled}, {"enabled": not enabled}, {"operation_id": "wrong"}):
                with self.assertRaises(Conflict):
                    await sites.accept(self.sites, "1", operation["id"], {**reply, **wrong})
            await sites.accept(self.sites, "1", operation["id"], reply)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.site_id, "previous")

    async def test_site_deploy_signed_download_and_confirmation(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)

        async def call(cid, method, path, operation, **kwargs):
            self.assertEqual(path, "/api/v1/operations/fake_site")
            token = operation["url"].split("/fake-site-download/")[1]
            archive = await sites.download(self.sites, token)
            self.assertEqual(archive, storage.build_path(self.db, operation["digest"]))
            with zipfile.ZipFile(archive) as content:
                self.assertEqual(content.read("index.html"), b"<h1>Shion</h1>")
            self.assertNotIn("site_name", operation)
            with self.assertRaises(Unauthorized):
                await sites.download(self.sites, token[:-1] + ("1" if token[-1] != "1" else "0"))
            return {
                "status": "confirmed",
                "protocol": 99,
                "operation_id": operation["id"],
                "instance_id": operation["instance_id"],
                "digest": operation["digest"],
                "address": operation["address"],
                "port": operation["port"],
                "access": operation["access"],
            }

        self.call.side_effect = call
        await sites.run(self.sites, payload)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.site_id, site["id"])
            self.assertEqual(row.status, "confirmed")
            with self.assertRaises(Conflict):
                await sites.protect_client_removal(session, "1")

    async def test_removed_catalog_site_can_be_configured_and_removed_with_snapshot(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)
        deployed_digest = payload["operation"]["digest"]

        async def call(cid, method, path, operation, **kwargs):
            return {
                "status": "confirmed",
                "operation_id": operation["id"],
                "instance_id": operation["instance_id"],
                "digest": deployed_digest,
                "address": operation["address"],
                "port": operation["port"],
                "access": operation["access"],
                "removed": operation["action"] == "remove",
            }

        self.call.side_effect = call
        await sites.run(self.sites, payload)
        await self.finish_job(task)
        (storage.snapshot(self.db, "a" * 64) / "metadata.json").write_text('{"sites": []}')
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            updated = row.updated_at
            self.assertEqual(row.result["site_name"], "site")
        with patch.object(storage, "build") as build:
            task = await sites.enqueue(
                self.sites, "1", site_dto.Operation(action="configure", expected_updated_at=updated, port=20668)
            )
            build.assert_not_called()
        payload = await self.job_payload(task)
        self.assertEqual(payload["operation"]["action"], "configure")
        self.assertNotIn("digest", payload["operation"])
        await sites.run(self.sites, payload)
        await self.finish_job(task)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            updated = row.updated_at
            self.assertEqual(row.result["site_name"], "site")
            self.assertEqual(row.result["applied_digest"], deployed_digest)
        with self.assertRaises(NotFound):
            await sites.enqueue(
                self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"], expected_updated_at=updated)
            )
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="remove", expected_updated_at=updated))
        await sites.run(self.sites, await self.job_payload(task))
        async with self.db.session() as session:
            self.assertIsNone(await sites.binding(session, "1"))

    async def test_certificate_renewal_configures_site_removed_from_repository(self):
        cert_id = await self.self_signed()
        site = await self.make_site()
        task = await sites.enqueue(
            self.sites,
            "1",
            site_dto.Operation(
                action="deploy",
                site_id=site["id"],
                https=True,
                domain="example.com",
                certificate_id=cert_id,
                auto_update=True,
            ),
        )
        payload = await self.job_payload(task)
        digest = payload["operation"]["digest"]

        async def call(cid, method, path, operation, **kwargs):
            if path == "/api/v1/operations/certificate":
                return {
                    "status": "success",
                    "file_status": "success",
                    "reload_status": "skipped",
                    "command_status": "skipped",
                }
            return {
                "status": "confirmed",
                "operation_id": operation["id"],
                "instance_id": operation["instance_id"],
                "digest": digest,
                "address": operation["address"],
                "port": operation["port"],
                "access": operation["access"],
            }

        self.call.side_effect = call
        await sites.run(self.sites, payload)
        await self.finish_job(task)
        (storage.snapshot(self.db, "a" * 64) / "metadata.json").write_text('{"sites": []}')
        with patch.object(self.tasks, "launch") as launch, patch.object(storage, "build") as build:
            await websites.renew(self.certs, cert_id)
            build.assert_not_called()
            launch.assert_called_once()
            renewed = launch.call_args.args[0]
        renewal = await self.job_payload(renewed)
        self.assertEqual(renewal["operation"]["action"], "configure")
        await sites.run(self.sites, renewal)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "confirmed")
            self.assertEqual(row.result["site_name"], "site")
            self.assertEqual(row.result["applied_digest"], digest)

    async def test_configure_switches_site_and_builds_current_content(self):
        await self.make_site()
        async with self.db.session(write=True) as session:
            row = ClientFakeSite(client_id="1", site_id="previous", status="confirmed")
            session.add(row)
            await session.flush()
            updated = row.updated_at
        task = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="configure", site_id="blog", expected_updated_at=updated)
        )
        operation = (await self.job_payload(task))["operation"]
        self.assertEqual(operation["action"], "deploy")
        self.assertTrue(storage.build_path(self.db, operation["digest"]).is_file())

    async def test_site_failed_operation_falls_back_to_status_and_allows_redeployment(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(ConnectionError):
            await sites.run(self.sites, payload)
        await self.finish_job(task)
        self.call.side_effect = None
        self.call.return_value = {"status": "unknown"}
        await sites.reconcile(self.sites, "1")
        self.assertEqual([c.args[3]["action"] for c in self.call.call_args_list], ["deploy", "receipt", "status"])
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "failed")
            await sites.protect_client_removal(session, "1")
            updated = row.updated_at
        with self.assertRaises(Conflict):
            await sites.run(self.sites, payload)
        await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"], expected_updated_at=updated)
        )

    async def test_warp_operation_draft_compilation_and_reference_guard(self):
        task = await warp.enqueue(
            self.warp, "1", warp_dto.Operation(action="register", terms_accepted=True), None, None
        )
        self.call.return_value = warp_report()
        await warp.run(self.warp, await self.job_payload(task))
        self.assertEqual(self.call.call_args.args[2], "/api/v1/operations/warp")
        await self.finish_job(task)
        view = warp_dto.WarpView.model_validate(await warp.get_state(self.warp, "1"))
        self.assertEqual(view.status, "registered")
        auth_editor = editor_payload()
        auth_editor["inbounds"].append(
            {
                "id": "in-http-1",
                "tag": "in-http-1",
                "remark": "",
                "enable": True,
                "listen": "127.0.0.1",
                "port": 10808,
                "protocol": "http",
                "security": "none",
                "transport": {
                    "network": "tcp",
                    "path": "",
                    "host": "",
                    "service_name": "",
                    "mode": "auto",
                },
                "tls": {
                    "server_name": "",
                    "alpn": [],
                    "cert_file": "",
                    "key_file": "",
                    "fingerprint": "",
                    "allow_insecure": False,
                },
                "reality": {
                    "require_mlkem": False,
                    "target": "",
                    "server_names": [],
                    "private_key": "",
                    "public_key": "",
                    "short_ids": [],
                    "fingerprint": "",
                    "spider_x": "",
                },
                "clients": [],
                "accounts": [{"key": "a1", "user": "u1", "pass": "secret"}],
                "ss": {"method": "2022-blake3-aes-128-gcm", "password": "", "network": "tcp,udp"},
                "udp": False,
                "sniffing": {"enabled": True, "dest_override": ["http", "tls"], "route_only": False},
            }
        )
        auth_request = warp_dto.Draft.model_validate(
            {"base": 0, "editor": auth_editor, "outbound_template": auth_editor["outbounds"][0]}
        )
        auth_draft = await warp.build_draft(
            self.warp, "1", auth_request.base, auth_request.editor, auth_request.outbound_template
        )
        self.assertEqual(auth_draft["editor"]["inbounds"][0]["accounts"][0]["pass"], "secret")

        editor = editor_payload()
        request = warp_dto.Draft.model_validate(
            {"base": 0, "editor": editor, "outbound_template": editor["outbounds"][0]}
        )
        draft = await warp.build_draft(self.warp, "1", request.base, request.editor, request.outbound_template)
        self.assertIn("server_name", draft["editor"]["outbounds"][1]["tls"])
        self.assertNotIn("serverName", json.dumps(draft))
        saved = await xray.save(self.resources.xray, "1", 0, draft["editor"], "", "test")
        for outbound in saved["config"]["outbounds"][1:]:
            self.assertEqual(outbound["targetStrategy"], warp.STRATEGIES[outbound["tag"]])
            self.assertNotIn("domainStrategy", outbound["settings"])
        with self.assertRaises(Conflict):
            await warp.enqueue(self.warp, "1", warp_dto.Operation(action="unregister"), None, None)
        async with self.db.session() as session:
            with self.assertRaises(Conflict):
                await warp.protect_client_removal(session, "1")
            raw = await session.scalar(text("SELECT material FROM warp_profiles"))
            self.assertNotIn("secretKey", raw)

    async def test_warp_unregister_blocks_concurrent_draft_and_historical_publication(self):
        await warp.accept(self.warp, "1", warp_report())
        editor = editor_payload()
        request = warp_dto.Draft.model_validate(
            {"base": 0, "editor": editor, "outbound_template": editor["outbounds"][0]}
        )
        draft = await warp.build_draft(self.warp, "1", 0, request.editor, request.outbound_template)
        await xray.save(self.resources.xray, "1", 0, draft["editor"], "", "test")
        await xray.save(self.resources.xray, "1", 1, editor, "", "test")
        task = await warp.enqueue(self.warp, "1", warp_dto.Operation(action="unregister"), None, None)
        with self.assertRaises(Conflict):
            await xray.save(self.resources.xray, "1", 2, draft["editor"], "", "test")
        self.call.return_value = {"status": "unregistered"}
        await warp.run(self.warp, await self.job_payload(task))
        await self.finish_job(task)
        with self.assertRaises(Invalid):
            await xray.publish(self.resources.xray, "1", 1, "0", False, None)

    async def test_warp_rejects_malformed_material_without_leaking_keys(self):
        for update in (
            {"address": []},
            {"peers": []},
            {"peers": [{}]},
            {"peers": [{"publicKey": "invalid", "endpoint": "bad"}]},
            {"secretKey": None},
        ):
            report = warp_report()
            report["outbounds"][0]["settings"].update(update)
            with self.subTest(update=update), self.assertRaises(Conflict):
                await warp.accept(self.warp, "1", report)
        report = warp_report()
        del report["outbounds"][0]["settings"]
        with self.assertRaises(Conflict):
            await warp.accept(self.warp, "1", report)

    async def test_warp_unknown_recovery_queries_receipt(self):
        task = await warp.enqueue(
            self.warp, "1", warp_dto.Operation(action="register", terms_accepted=True), None, None
        )
        payload = await self.job_payload(task)
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(TaskFailure):
            await warp.run(self.warp, payload)
        await self.finish_job(task)
        self.call.side_effect = None
        self.call.return_value = warp_report()
        await warp.reconcile(self.warp, "1", payload["operation_id"])
        self.assertEqual(self.call.call_args.args[3]["action"], "receipt")
        async with self.db.session() as session:
            op = await session.get(WarpOperation, payload["operation_id"])
            assert op
            self.assertEqual(op.status, "success")
            self.assertEqual(op.payload, {})

    async def test_warp_failed_operations_does_not_block_removal_draft_or_new_operation(self):
        async with self.db.session(write=True) as session:
            session.add(
                WarpOperation(id="91", client_id="1", action="register", status="failed", payload={}, result={})
            )
            session.add(
                WarpOperation(id="92", client_id="1", action="unregister", status="failed", payload={}, result={})
            )
        async with self.db.session() as session:
            await warp.protect_client_removal(session, "1")
        await warp.accept(self.warp, "1", warp_report())
        request = warp_dto.Draft.model_validate(
            {"base": 0, "editor": editor_payload(), "outbound_template": editor_payload()["outbounds"][0]}
        )
        draft = await warp.build_draft(self.warp, "1", request.base, request.editor, request.outbound_template)
        self.assertEqual([o["tag"] for o in draft["editor"]["outbounds"]][-2:], ["warp-v4", "warp-v6"])
        self.call.return_value = warp_report()
        await warp.reconcile(self.warp, "1", "91")
        await warp.reconcile(self.warp, "1", "92")
        async with self.db.session() as session:
            registered = await session.get(WarpOperation, "91")
            removed = await session.get(WarpOperation, "92")
            assert registered and removed
            self.assertEqual((registered.status, removed.status), ("success", "failed"))
        await warp.enqueue(self.warp, "1", warp_dto.Operation(action="refresh"), None, None)

    async def test_warp_rejected_and_cancelled_operations_fail_and_allow_retry(self):
        for error in ({"status": "failed"}, ConnectionError("private remote details"), asyncio.CancelledError()):
            with self.subTest(error=type(error).__name__):
                task = await warp.enqueue(
                    self.warp, "1", warp_dto.Operation(action="register", terms_accepted=True), None, None
                )
                payload = await self.job_payload(task)
                self.call.side_effect = error if isinstance(error, BaseException) else None
                self.call.return_value = error
                with self.assertRaises(
                    asyncio.CancelledError if isinstance(error, asyncio.CancelledError) else TaskFailure
                ):
                    await warp.run(self.warp, payload)
                async with self.db.session() as session:
                    op = await session.get(WarpOperation, payload["operation_id"])
                    assert op
                    self.assertEqual(op.status, "failed")
                    self.assertNotIn("private remote details", str(op.result))
                    await warp.protect_client_removal(session, "1")
                await self.finish_job(task)

    async def test_warp_license_reconcile_requires_active_license(self):
        task = await warp.enqueue(
            self.warp, "1", warp_dto.Operation(action="license", license="test-license"), None, None
        )
        payload = await self.job_payload(task)
        self.call.return_value = {"status": "failed"}
        with self.assertRaises(TaskFailure):
            await warp.run(self.warp, payload)
        await self.finish_job(task)
        for active in (False, None, 1, True):
            with self.subTest(license_active=active):
                self.call.return_value = {**warp_report(), "license_active": active}
                await warp.reconcile(self.warp, "1", payload["operation_id"])
                async with self.db.session() as session:
                    op = await session.get(WarpOperation, payload["operation_id"])
                    assert op
                    self.assertEqual(op.status, "success" if active is True else "failed")

    async def test_warp_reconcile_invalid_account_is_a_safe_conflict(self):
        self.call.return_value = {"status": "registered", "device_id": ""}
        with self.assertRaises(Conflict) as caught:
            await warp.reconcile(self.warp, "1")
        self.assertIn("账户资料无效", str(caught.exception))

    async def test_site_legacy_unknown_can_redeploy_and_restart_recovers_running(self):
        site = await self.make_site()
        async with self.db.session(write=True) as session:
            row = ClientFakeSite(client_id="1", status="unknown", pending_site_id=site["id"])
            session.add(row)
            await session.flush()
            updated = row.updated_at
        task = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"], expected_updated_at=updated)
        )
        async with self.db.session(write=True) as session:
            row = await sites.binding(session, "1")
            assert row
            row.status = "running"
        await sites.recover(self.sites)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "failed")
            self.assertEqual(row.result["error_code"], "execution_interrupted")
            await sites.protect_client_removal(session, "1")
            updated = row.updated_at
        self.call.assert_not_called()
        await self.finish_job(task)
        await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"], expected_updated_at=updated)
        )

    async def test_site_receipt_unsupported_falls_back_to_current_status(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        operation = (await self.job_payload(task))["operation"]
        await self.finish_job(task)
        result = {
            "status": "confirmed",
            "operation_id": operation["id"],
            "instance_id": operation["instance_id"],
            "digest": operation["digest"],
            "address": operation["address"],
            "port": operation["port"],
            "access": operation["access"],
        }
        self.call.side_effect = [AgentResponseError(404), result]
        confirmed = await sites.reconcile(self.sites, "1")
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertEqual([c.args[3]["action"] for c in self.call.call_args_list], ["receipt", "status"])
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.site_id, site["id"])

    async def test_site_reconcile_settles_unapplied_operation_and_preserves_running(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)
        operation = payload["operation"]
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(ConnectionError):
            await sites.run(self.sites, payload)
        await self.finish_job(task)

        # Agent still running the job: reconcile must report running without marking failed.
        async with self.db.session(write=True) as session:
            row = await sites.binding(session, "1")
            assert row
            row.status = "unknown"
        self.call.side_effect = None
        self.call.return_value = {"status": "running"}
        running = await sites.reconcile(self.sites, "1")
        self.assertEqual(running["status"], "running")
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "unknown")

        # Real Agent behavior when op was never applied: receipt -> unknown, status -> confirmed (older/empty op_id).
        self.call.side_effect = [
            {"status": "unknown", "instance_id": operation["instance_id"], "operation_id": ""},
            {
                "status": "confirmed",
                "instance_id": operation["instance_id"],
                "operation_id": "",
                "running": False,
                "removed": True,
            },
        ]
        settled = await sites.reconcile(self.sites, "1")
        self.assertEqual(settled["status"], "failed")
        self.assertEqual(settled["error_code"], "fake_site_unconfirmed")
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "failed")
            self.assertEqual(row.result["error_code"], "fake_site_unconfirmed")
            t = await session.get(Task, task)
            assert t
            self.assertEqual(t.status, "failed")

    async def test_site_reconcile_confirms_remove_when_agent_instance_already_absent(self):
        site = await self.make_site()
        async with self.db.session(write=True) as session:
            row = ClientFakeSite(
                client_id="1", site_id=site["id"], status="confirmed", result={"applied_digest": "f" * 64}
            )
            session.add(row)
            await session.flush()
            updated, row_id = row.updated_at, row.id
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="remove", expected_updated_at=updated))
        payload = await self.job_payload(task)
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(ConnectionError):
            await sites.run(self.sites, payload)
        await self.finish_job(task)

        # Agent reinstalled or cleared state: status reports removed=True without operation_id.
        self.call.side_effect = [
            {"status": "unknown", "instance_id": row_id},
            {"status": "confirmed", "running": False, "removed": True, "instance_id": row_id},
        ]
        confirmed = await sites.reconcile(self.sites, "1")
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertTrue(confirmed["removed"])
        async with self.db.session() as session:
            self.assertIsNone(await sites.binding(session, "1"))
            t = await session.get(Task, task)
            assert t
            self.assertEqual(t.status, "succeeded")

    async def test_site_client_state_auto_syncs_confirmed_receipt_and_survives_agent_errors(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)
        operation = payload["operation"]
        self.call.side_effect = ConnectionError("offline")
        with self.assertRaises(ConnectionError):
            await sites.run(self.sites, payload)
        await self.finish_job(task)

        # AgentResponseError and httpx.HTTPError must degrade live status to unknown, not crash GET /fake-site.
        for err in (AgentResponseError(500), httpx.ConnectError("agent unreachable")):
            with self.subTest(err=type(err).__name__):
                self.call.side_effect = err
                view = await sites.client_state(self.sites, "1")
                assert view["site"] is not None
                self.assertEqual(view["site"]["live"]["status"], "unknown")
                self.assertEqual(view["site"]["status"], "failed")

        confirmed_reply = {
            "status": "confirmed",
            "operation_id": operation["id"],
            "instance_id": operation["instance_id"],
            "digest": operation["digest"],
            "address": operation["address"],
            "port": operation["port"],
            "enabled": True,
            "running": True,
            "removed": False,
            "access": operation["access"],
            "https_running": False,
        }
        self.call.side_effect = None
        self.call.return_value = confirmed_reply

        # Even while Xray lock is held, direct RPC status check still returns live state.
        async with xray.lock(self.resources.xray, "1"):
            during_lock = await sites.client_state(self.sites, "1")
            assert during_lock["site"] is not None
            self.assertEqual(during_lock["site"]["live"]["status"], "confirmed")
            self.assertTrue(during_lock["site"]["live"]["running"])

        # Once unlocked, matching operation_id in live status auto-reconciles the DB record.
        synced = await sites.client_state(self.sites, "1")
        assert synced["site"] is not None
        self.assertEqual(synced["site"]["status"], "confirmed")
        self.assertEqual(synced["site"]["site_id"], site["id"])
        self.assertTrue(synced["site"]["live"]["running"])

    async def test_site_reconcile_pending_syncs_interrupted_operations_and_avoids_repeat_loops(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        operation = (await self.job_payload(task))["operation"]
        await sites.recover(self.sites)
        await self.finish_job(task)
        self.resources.clients.seen["1"] = time.monotonic()

        self.call.return_value = {
            "status": "confirmed",
            "operation_id": operation["id"],
            "instance_id": operation["instance_id"],
            "digest": operation["digest"],
            "address": operation["address"],
            "port": operation["port"],
            "enabled": True,
            "running": True,
            "removed": False,
            "access": operation["access"],
        }
        await sites.reconcile_pending(self.sites)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "confirmed")
            self.assertEqual(row.site_id, site["id"])
            updated = row.updated_at

        # Unapplied failed op is reconciled once and skipped on subsequent periodic ticks.
        task2 = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="configure", port=20669, expected_updated_at=updated)
        )
        op2 = (await self.job_payload(task2))["operation"]
        await sites.recover(self.sites)
        await self.finish_job(task2)
        self.call.reset_mock()
        self.call.side_effect = [
            {"status": "unknown", "instance_id": op2["instance_id"], "operation_id": operation["id"]},
            {
                "status": "confirmed",
                "instance_id": op2["instance_id"],
                "operation_id": operation["id"],
                "running": True,
                "enabled": True,
                "digest": operation["digest"],
            },
        ]
        await sites.reconcile_pending(self.sites)
        self.assertEqual(self.call.call_count, 2)
        await sites.reconcile_pending(self.sites)
        self.assertEqual(self.call.call_count, 2)

        # Permanently failed bindings on other clients must not starve an interrupted client behind LIMIT 4.
        async with self.db.session(write=True) as session:
            for idx in range(2, 7):
                cid = str(idx)
                session.add(
                    Client(
                        id=cid,
                        name=f"node-{cid}",
                        token_hash=cid * 64,
                        token_ciphertext="test",
                        agent_address=f"https://agent-{cid}.example",
                        runtime=ClientRuntime(),
                    )
                )
                session.add(
                    ClientFakeSite(
                        id=str(idx),
                        client_id=cid,
                        operation_id=f"900{idx}",
                        status="failed",
                        result={"status": "failed", "error_code": "website_download_failed"},
                    )
                )
            row = await sites.binding(session, "1")
            assert row
            updated = row.updated_at
        task3 = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="configure", port=20670, expected_updated_at=updated)
        )
        op3 = (await self.job_payload(task3))["operation"]
        await sites.recover(self.sites)
        await self.finish_job(task3)
        self.sites.reconcile_cursor = None
        self.call.reset_mock()
        self.call.side_effect = None
        self.call.return_value = {
            "status": "confirmed",
            "operation_id": op3["id"],
            "instance_id": op3["instance_id"],
            "digest": operation["digest"],
            "address": op3["address"],
            "port": op3["port"],
            "enabled": True,
            "running": True,
            "removed": False,
            "access": op3["access"],
        }
        await sites.reconcile_pending(self.sites)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertEqual(row.status, "confirmed")
            self.assertEqual(row.port, 20670)

    async def test_sqlite_online_backup_and_restore(self):
        import tarfile
        from decimal import Decimal

        from app.models import (
            MetricIngestState,
            MetricLabels,
            MetricMaintenanceState,
            MetricRollup,
            MetricRollupJob,
            MetricSeries,
        )

        await self.make_site()
        source = (await repository.listing(self.sites))[0]
        build = storage.build(
            self.db, site_dto.SiteEntry.model_validate({k: source[k] for k in ("id", "name", "dir")}), "a" * 64
        )
        # Seed metric tables to confirm backups omit metric data while keeping live rows intact.
        async with self.db.session(write=True) as session:
            labels = MetricLabels(labels_hash="a" * 64, labels={"iface": "eth0"})
            session.add(labels)
            await session.flush()
            series = MetricSeries(
                metric_name="system.cpu.usage",
                entity_id="1",
                tags_hash="b" * 64,
                tags={},
                label_id=labels.id,
                latest_value=Decimal("42.5"),
                status="ok",
            )
            session.add(series)
            await session.flush()
            session.add_all(
                [
                    MetricRollup(
                        series_id=series.id,
                        resolution_ms=60000,
                        label_id=labels.id,
                        bucket_start_ms=60000,
                        count=1,
                        sum=Decimal("42.5"),
                        sum_sq=Decimal("1806.25"),
                        coverage_ms=60000,
                    ),
                    MetricRollupJob(series_id=series.id, resolution_ms=300000, bucket_start_ms=300000),
                    MetricIngestState(client_id="1", config_revision="1"),
                    MetricMaintenanceState(job_key="rollup", cursor={}),
                ]
            )
        with patch.object(backups, "MAX_ENTRIES", 2), self.assertRaises(ValueError):
            await asyncio.to_thread(backups._create, self.resources.backups, "123", PASSPHRASE, "a" * 64)
        self.assertEqual(await backups.list_items(self.resources.backups), [])
        backup = await backups.create(self.resources.backups, None, None, PASSPHRASE)
        path = backups.get_path(self.resources.backups, backup["id"])
        self.assertTrue(path.name.endswith(".shionbak"))
        self.assertFalse(tarfile.is_tarfile(path))
        self.assertEqual((await backups.list_items(self.resources.backups))[0]["id"], backup["id"])
        destination = self.root / "restored"
        with self.assertRaises(ValueError):
            await asyncio.to_thread(backups.restore, path, destination, 0, PASSPHRASE)
        self.assertFalse(destination.exists())
        await asyncio.to_thread(backups.restore, path, destination, 1, PASSPHRASE)
        self.assertEqual(
            (destination / "data/fake-sites" / ("repo-" + "a" * 64) / "blog/index.html").read_text(), "<h1>Shion</h1>"
        )
        self.assertEqual(
            (destination / f"data/fake-sites/builds/{build['digest']}.zip").read_bytes(),
            storage.build_path(self.db, build["digest"]).read_bytes(),
        )
        with sqlite3.connect(destination / "shion.db") as connection:
            self.assertEqual(connection.execute("SELECT name FROM clients").fetchone()[0], "node")
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            for table in backups.EXCLUDED_METRIC_TABLES:
                self.assertEqual(connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0], 0, table)
        # Live database metric data must remain untouched by backup pruning.
        async with self.db.session() as session:
            self.assertIsNotNone(await session.scalar(select(MetricSeries.id)))
        backups.delete(self.resources.backups, backup["id"])
        self.assertEqual(await backups.list_items(self.resources.backups), [])

    async def test_http_contracts_authentication_and_downloads(self):
        import httpx
        from fastapi import FastAPI, Request

        from app.api.v1 import certificates as cert_api
        from app.api.v1 import deps, system_settings
        from app.api.v1 import fake_sites as site_api
        from app.api.v1 import warp as warp_api
        from app.models import User

        app = FastAPI()
        app.state.resources = self.resources
        for router in (
            cert_api.router,
            site_api.router,
            site_api.public_router,
            warp_api.router,
            system_settings.router,
        ):
            app.include_router(router, prefix="/api/v1")
        async with self.db.session(write=True) as session:
            session.add(User(id="201", username="admin", nickname="admin", role="admin", password_hash="unused"))

        async def authorized(request: Request):
            claims = {"sub": "201", "user": {"username": "admin"}}
            request.state.authenticated_claims = claims
            return claims

        app.dependency_overrides[deps.require_admin] = authorized
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            response = await http.post(
                "/api/v1/certificates/self-signed",
                json={"name": "api-cert", "domains": ["example.com"], "issue_now": False},
            )
            self.assertEqual(response.status_code, 200, response.text)
            cid = response.json()["data"]["id"]
            await certs.run_issue(self.certs, {"certificate_id": cid})
            response = await http.get("/api/v1/certificates")
            self.assertEqual(response.status_code, 200, response.text)
            cert_dto.CertificateList.model_validate(response.json()["data"])
            response = await http.get(f"/api/v1/certificates/{cid}/download/bundle")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(zipfile.is_zipfile(io.BytesIO(response.content)))
            for path in ("/fake-sites", "/clients/1/fake-site", "/clients/1/warp", "/backups"):
                response = await http.get("/api/v1" + path)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(set(response.json()), {"data"})

            async def forbidden():
                raise Unauthorized("no session")

            app.dependency_overrides[deps.require_admin] = forbidden
            # Authentication is required before enqueueing a sync.
            with self.assertRaises(Unauthorized):
                await http.post("/api/v1/fake-sites/sync")

    async def test_https_site_installation_order_reconcile_and_removal(self):
        cert_id = await self.self_signed()
        site = await self.make_site()
        task = await sites.enqueue(
            self.sites,
            "1",
            site_dto.Operation(
                action="deploy", site_id=site["id"], https=True, domain="example.com", certificate_id=cert_id
            ),
        )
        payload = await self.job_payload(task)
        operation = payload["operation"]
        receipt = {
            "status": "confirmed",
            "protocol": 3,
            "operation_id": operation["id"],
            "instance_id": operation["instance_id"],
            "digest": operation["digest"],
            "address": operation["address"],
            "port": operation["port"],
            "access": operation["access"],
        }
        self.call.side_effect = [
            {"status": "success", "file_status": "success", "reload_status": "skipped", "command_status": "skipped"},
            receipt,
        ]
        await sites.run(self.sites, payload)
        self.assertEqual(
            [call.args[2] for call in self.call.call_args_list],
            ["/api/v1/operations/certificate", "/api/v1/operations/fake_site"],
        )
        await self.finish_job(task)
        with self.assertRaises(Conflict):
            await certs.remove(self.certs, cert_id)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            updated = row.updated_at
        remove_task = await sites.enqueue(
            self.sites, "1", site_dto.Operation(action="remove", expected_updated_at=updated)
        )
        self.call.side_effect = ConnectionError("disconnect")
        with self.assertRaises(ConnectionError):
            await sites.run(self.sites, await self.job_payload(remove_task))
        await self.finish_job(remove_task)
        self.call.side_effect = None
        self.call.return_value = {
            "status": "confirmed",
            "protocol": 3,
            "operation_id": (await self.job_payload(remove_task))["operation"]["id"],
            "instance_id": operation["instance_id"],
            "removed": True,
        }
        await sites.reconcile(self.sites, "1")
        async with self.db.session() as session:
            self.assertIsNone(await sites.binding(session, "1"))
        await certs.remove(self.certs, cert_id)

    async def test_fake_site_stale_or_wrong_digest_receipt_does_not_commit(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        operation = (await self.job_payload(task))["operation"]
        for changes in ({"instance_id": "999"}, {"digest": "0" * 64}, {"port": 1}):
            result = {
                "status": "confirmed",
                "protocol": 3,
                "operation_id": operation["id"],
                "instance_id": operation["instance_id"],
                "digest": operation["digest"],
                "address": operation["address"],
                "port": operation["port"],
                "access": operation["access"],
                **changes,
            }
            with self.assertRaises(Conflict):
                await sites.accept(self.sites, "1", operation["id"], result)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertIsNone(row.site_id)

    async def test_restart_marks_pending_and_running_mutations_failed_without_replay(self):
        cid = await self.self_signed()
        _, deployment = await self.prepare_deploy(cid)
        warp_task = await warp.enqueue(
            self.warp, "1", warp_dto.Operation(action="register", terms_accepted=True), None, None
        )
        async with self.db.session(write=True) as session:
            execution = await session.get(CertificateExecution, deployment["execution_ids"][0])
            assert execution
            execution.status = "running"
            task = await session.get(Task, warp_task)
            assert task
            op = await session.get(WarpOperation, task.payload["operation_id"])
            assert op
            op.status = "running"
        await self.tasks.recover()
        await certs.recover(self.certs)
        await warp.recover(self.warp)
        self.call.assert_not_called()
        async with self.db.session() as session:
            execution = await session.get(CertificateExecution, deployment["execution_ids"][0])
            assert execution
            self.assertEqual(execution.status, "failed")
            self.assertEqual(execution.error_code, "execution_interrupted")
            task = await session.get(Task, warp_task)
            assert task
            operation = await session.get(WarpOperation, task.payload["operation_id"])
            assert operation
            self.assertEqual(operation.status, "failed")
        await certs.remove(self.certs, cid)

    async def test_postgresql_backup_invokes_dump_without_credentials_in_arguments(self):
        from pathlib import Path
        from types import SimpleNamespace
        from typing import cast

        from app.schemas.config import DatabaseConfig

        config = DatabaseConfig(type="postgresql", password="not-in-argv")
        self.resources.backups.config.database = config
        state = SimpleNamespace(
            db=SimpleNamespace(config=config, data_dir=self.db.data_dir),
            config=self.resources.backups.config,
            root=self.root / "pg-backups",
        )

        def dump(command, **kwargs):
            self.assertEqual(command[0], "pg_dump")
            self.assertNotIn("not-in-argv", str(command))
            for table in backups.EXCLUDED_METRIC_TABLES:
                self.assertIn(f"--exclude-table-data={table}", command)
            password_file = Path(kwargs["env"]["PGPASSFILE"])
            self.assertEqual(password_file.stat().st_mode & 0o777, 0o600)
            Path(command[command.index("--file") + 1]).write_bytes(b"PGDMPoffline-test")

        with patch.object(backups.subprocess, "run", side_effect=dump) as command:
            result = await asyncio.to_thread(backups._create, cast(backups.BackupState, state), "123", PASSPHRASE)
            command.assert_called_once()
        output = self.root / "pg-output"
        output.mkdir()
        _, exported, _ = backups.extract_archive(state.root / f"{result['id']}.shionbak", output, PASSPHRASE)
        self.assertNotIn("password", exported["database"])
