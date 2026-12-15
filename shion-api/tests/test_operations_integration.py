"""End-to-end operations: certificates, fake sites, WARP and backups."""

import asyncio
import base64
import io
import json
import os
import sqlite3
import tarfile
import zipfile
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import select, text
from support import SQLiteCase
from test_xray_editor import editor_payload, inbound_payload

from app.common.errors import Conflict, Unauthorized
from app.lifecycle import build_resources
from app.models import (
    Client,
    ClientRuntime,
    Task,
)
from app.schemas import certificates as cert_dto
from app.schemas import fake_sites as site_dto
from app.schemas import warp as warp_dto
from app.schemas.config import AppConfig
from app.schemas.persistent_settings import AccessSetting, FakeSiteRepoSetting
from app.services.certificates import issuer
from app.services.certificates import service as certs
from app.services.fleet import fake_site_repo as repository
from app.services.fleet import fake_site_storage as storage
from app.services.fleet import fake_sites as sites
from app.services.fleet import master_migration
from app.services.system import backups
from app.services.system.settings import write_setting
from app.services.system.tasks import TaskFailure
from app.services.xray import service as xray
from app.services.xray import warp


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
            await sites.protect_client_removal(session, "1")

        await self.finish_job(task)
        operation = payload["operation"]
        await sites.mark_failed(self.sites, "1", operation["id"], "unconfirmed")
        self.call.side_effect = None
        live = {**operation, "enabled": True, "running": True, "status": "confirmed"}
        self.call.return_value = {**live, "digest": "0" * 64}
        mismatch = (await sites.client_state(self.sites, "1"))["site"]
        assert mismatch
        self.assertEqual(mismatch["status"], "failed")
        self.call.return_value = live
        site_state = (await sites.client_state(self.sites, "1"))["site"]
        assert site_state
        self.assertEqual(site_state["status"], "confirmed")
        self.assertFalse(site_state["result"].get("error_code"))

        # A failed switch leaves the old deployment live, not the requested site.
        async with self.db.session(write=True) as session:
            row = await sites.binding(session, "1")
            assert row
            row.status = "failed"
            row.result = {**row.result, "requested_digest": "0" * 64, "requested_site_id": "42"}
        unchanged = (await sites.client_state(self.sites, "1"))["site"]
        assert unchanged
        self.assertEqual(unchanged["status"], "failed")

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
            await warp.protect_client_removal(session, "1")
            raw = await session.scalar(text("SELECT material FROM warp_profiles"))
            self.assertNotIn("secretKey", raw)

    async def test_warp_rejects_invalid_key_and_network_material(self):
        for update in (
            {"secretKey": base64.b64encode(b"k" * 31).decode()},
            {"address": ["127.0.0.1/33"]},
            {"reserved": [0, 1, True]},
            {"reserved": [0, 1, 256]},
        ):
            report = warp_report()
            report["outbounds"][0]["settings"].update(update)
            with self.subTest(update=update), self.assertRaises(Conflict):
                await warp.accept(self.warp, "1", report)

    async def test_sqlite_backup_excludes_metrics_and_restores_site_assets(self):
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
        (self.db.data_dir / "0.json").write_text("legacy reservation")
        backup = await backups.create(self.resources.backups, None, None, PASSPHRASE)
        path = backups.get_path(self.resources.backups, backup["id"])
        self.assertTrue(path.name.endswith(".shionbak"))
        self.assertFalse(tarfile.is_tarfile(path))
        self.assertEqual((await backups.list_items(self.resources.backups))[0]["id"], backup["id"])
        with path.open("rb") as source, io.BytesIO() as plain:
            await asyncio.to_thread(backups._decrypt, source, plain, PASSPHRASE)
            with tarfile.open(fileobj=plain, mode="r:gz") as archive:
                self.assertNotIn("data/0.json", archive.getnames())
        destination = self.root / "restored"
        for worker in (-1, 1024, True):
            with self.assertRaises(ValueError):
                await asyncio.to_thread(backups.restore, path, destination, worker, PASSPHRASE)
        self.assertFalse(destination.exists())
        await asyncio.to_thread(backups.restore, path, destination, passphrase=PASSPHRASE)
        override = self.root / "override"
        await asyncio.to_thread(backups.restore, path, override, 1023, PASSPHRASE)
        self.assertTrue((destination / ".env").is_file())
        self.assertFalse((destination / "config.yml").exists())

        from app.core.config import load_config

        with patch.dict(os.environ, {}, clear=True), patch("app.core.config.configure_timezone"):
            restored_cfg = load_config(destination / ".env")
            self.assertEqual(load_config(override / ".env").ids.worker_id, 1023)
        self.assertEqual(restored_cfg.ids.worker_id, self.resources.backups.config.ids.worker_id)
        self.assertEqual(restored_cfg.auth.secret_key, self.resources.backups.config.auth.secret_key)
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

    async def test_fake_site_stale_or_wrong_digest_receipt_does_not_commit(self):
        site = await self.make_site()
        task = await sites.enqueue(self.sites, "1", site_dto.Operation(action="deploy", site_id=site["id"]))
        payload = await self.job_payload(task)
        operation = payload["operation"]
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
                await sites.accept(self.sites, payload, result)
        async with self.db.session() as session:
            row = await sites.binding(session, "1")
            assert row
            self.assertIsNone(row.site_id)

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

        with patch.object(backups.subprocess, "run", side_effect=dump):
            result = await asyncio.to_thread(backups._create, cast(backups.BackupState, state), "123", PASSPHRASE)
        output = self.root / "pg-output"
        output.mkdir()
        _, exported, _ = backups.extract_archive(state.root / f"{result['id']}.shionbak", output, PASSPHRASE)
        self.assertNotIn("password", exported["database"])

    def test_archive_small_files_and_cumulative_limits_apply_before_copy(self):
        for name, size in (("data/1.json", 65537), ("config.yml", 1048577), ("data/acme/1/staging.vault", 1048577)):
            member = tarfile.TarInfo(name)
            member.size = size
            with self.assertRaises(ValueError):
                backups.ArchiveLimits().check(member)
        with patch.object(backups, "LIMIT", 8):
            limits = backups.ArchiveLimits()
            member = tarfile.TarInfo("shion.db")
            member.size = 8
            limits.check(member)
            member = tarfile.TarInfo("config.yml")
            member.size = 1
            with self.assertRaises(ValueError):
                limits.check(member)
        with patch.object(backups, "MAX_ENTRIES", 1):
            limits = backups.ArchiveLimits()
            limits.check(tarfile.TarInfo("config.yml"))
            with self.assertRaises(ValueError):
                limits.check(tarfile.TarInfo("manifest.json"))

    async def test_migration_checks_disk_before_current_runtime(self):
        target = "https://example.com"
        digest = master_migration.url_digest(target)
        for stored, expected in (
            ("", "config_unavailable"),
            ("different", "restart_pending"),
            (digest, "already_current"),
        ):
            call = AsyncMock(return_value={"digest": digest, "stored_digest": stored})
            state: Any = SimpleNamespace(transport=SimpleNamespace(call=call), xray=Mock())
            with (
                patch.object(master_migration, "_target_url", return_value=target),
                patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
            ):
                result = await master_migration.execute(state, {"client_id": "1", "target": target})
            self.assertEqual(result["error_code"], expected)

    async def test_migration_confirms_matching_target_after_restart(self):
        payload = {"client_id": "1", "target": "https://new.example.com", "migration_id": "a" * 32}
        before = {"digest": "old", "stored_digest": "old", "boot_id": "b" * 32}
        current = {
            "digest": master_migration.url_digest(payload["target"]),
            "boot_id": "c" * 32,
            "migration_id": payload["migration_id"],
        }
        call = AsyncMock(side_effect=[before, ConnectionError(), current])
        state: Any = SimpleNamespace(transport=SimpleNamespace(call=call), xray=Mock())
        with (
            patch.object(master_migration, "_target_url", return_value=payload["target"]),
            patch.object(master_migration._xray_service, "lock", return_value=asyncio.Lock()),
            patch.object(master_migration.asyncio, "sleep", new_callable=AsyncMock),
        ):
            result = await master_migration.execute(state, payload)
        self.assertTrue(result["confirmed"])
