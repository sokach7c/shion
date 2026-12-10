"""First-boot initialization and safe in-place backup restore."""

from __future__ import annotations

import asyncio
import os
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path
from typing import TYPE_CHECKING, Any

from cryptography.fernet import InvalidToken
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from loguru import logger
from sqlalchemy import delete as sql_delete
from sqlalchemy import select

from app.common.errors import Conflict, Invalid
from app.core import ids
from app.core.vault import VAULT_KEY_FILENAME, configure, derive_key, persist_secret_key
from app.models import AuthSession, User
from app.models.base import new_id
from app.schemas.persistent_settings import AccessSetting, NotificationConfig
from app.schemas.setup import SetupInitializeRequest
from app.services.certificates import service as certificate_service
from app.services.clash import service as clash_service
from app.services.fleet import fake_sites as fake_site_service
from app.services.fleet import releases
from app.services.identity import auth as auth_service
from app.services.identity import turnstile
from app.services.identity.audit import complete, record_intent
from app.services.observability import metrics as metrics_service
from app.services.system import access, backups, initialization, notifications
from app.services.system import geodata as geodata_service
from app.services.system.scheduler import ensure_schedule
from app.services.system.settings import read_setting
from app.services.xray import warp as warp_service

if TYPE_CHECKING:
    from app.lifecycle import RuntimeState


def _apply_runtime_secret(resources: RuntimeState, secret: str) -> None:
    configure(secret)
    resources.auth.config.secret_key = secret
    resources.backups.config.auth.secret_key = secret
    resources.transport.identity = Ed25519PrivateKey.from_private_bytes(derive_key("server-identity:"))
    resources.plans.credential_key = derive_key("plan-credentials:")
    resources.xray.resources.credential_key = derive_key("route-credential")
    resources.fake_sites.secret = derive_key("fake-site-download")


async def status(resources: RuntimeState) -> dict[str, Any]:
    initialized = await auth_service.is_initialized(resources.database)
    default_url = ""
    if not initialized:
        current = await access.public_url(resources.database)
        default_url = current or initialization.default_public_url(resources.listener.config.server.port)
    return {
        "initialized": initialized,
        "default_public_url": default_url,
        "database_type": resources.database.config.type,
        "max_backup_bytes": backups.LIMIT,
    }


async def initialize_system(resources: RuntimeState, payload: SetupInitializeRequest) -> tuple[str, dict[str, Any]]:
    async with resources.setup_lock:
        if await auth_service.is_initialized(resources.database):
            raise Conflict("系统已完成初始化，请直接登录", code="already_initialized")
        previous_access = await access.stored(resources.database)
        next_access = {
            **previous_access,
            "public_url": payload.public_url,
            "https_enabled": False,
            "certificate_id": None,
            "version_id": None,
            "subscription_enabled": False,
            "subscription_url": "",
            "subscription_certificate_id": None,
            "subscription_version_id": None,
            "revision": new_id(),
            "status": "applied",
            "error": "",
            "desired": None,
        }
        async with resources.listener.lock:
            await access.persist(resources.database, next_access)
            token, session_data = await auth_service.create_builtin_admin(
                resources.auth,
                username=payload.username,
                password=payload.password,
                nickname=payload.nickname,
                email=payload.email,
                phone=payload.phone,
            )
            resources.listener.public_url = payload.public_url
            resources.listener.subscription_url = ""
            resources.listener.tls_map = {}
        logger.info("系统初始化完成：管理员={}，公共地址={}", payload.username, payload.public_url)
        return token, session_data


def _verify_sqlite_snapshot(snapshot_file: Path) -> None:
    try:
        with closing(sqlite3.connect(snapshot_file.as_uri() + "?mode=ro", uri=True)) as conn:
            row = conn.execute("SELECT id FROM users WHERE builtin = 1 LIMIT 1").fetchone()
            if row is None:
                raise ValueError("备份中未包含内置管理员账号，无法恢复")
    except sqlite3.DatabaseError:
        raise ValueError("备份数据库结构无效，无法恢复") from None


def _restore_postgresql_dump(pg_config, dump_path: Path, work_dir: Path) -> None:
    if shutil.which("pg_restore") is None:
        raise Conflict("服务器未安装 pg_restore，无法在线恢复 PostgreSQL 备份")
    conninfo, env = backups.pg_conn_env(pg_config, work_dir)
    try:
        subprocess.run(
            [
                "pg_restore",
                "--clean",
                "--if-exists",
                "--no-owner",
                "--no-acl",
                "--no-password",
                "--exit-on-error",
                "--single-transaction",
                "--dbname",
                conninfo,
                str(dump_path),
            ],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            check=True,
            timeout=300,
        )
    except subprocess.TimeoutExpired:
        raise Conflict("pg_restore 执行超时（超过 300 秒），恢复已中止") from None
    except subprocess.CalledProcessError as exc:
        logger.error("PostgreSQL 备份恢复失败：退出码={}", exc.returncode)
        raise Conflict(f"PostgreSQL 数据库恢复失败（退出码 {exc.returncode}），请检查备份文件与数据库权限") from None


def _replace_directory(target: Path, replacement: Path | None, backup_dir: Path) -> bool:
    """Move existing `target` to `backup_dir` (if present) and move `replacement` into place."""
    had_existing = target.exists()
    if had_existing:
        os.replace(target, backup_dir)
    if replacement is not None and replacement.is_dir():
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.replace(replacement, target)
    return had_existing


def _rollback_directory(target: Path, backup_dir: Path, had_existing: bool) -> None:
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)
    if had_existing and backup_dir.exists():
        os.replace(backup_dir, target)


def _remove_sqlite_sidecars(sqlite_path: Path) -> None:
    for suffix in ("-wal", "-shm"):
        sidecar = Path(str(sqlite_path) + suffix)
        if sidecar.exists() and not sidecar.is_symlink():
            sidecar.unlink()


def _copy_file_atomic(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = destination.parent / f".{destination.name}.restore.tmp"
    descriptor = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "wb") as out_handle, source.open("rb") as in_handle:
        shutil.copyfileobj(in_handle, out_handle, backups.CHUNK)
        out_handle.flush()
        os.fsync(out_handle.fileno())
    os.replace(tmp, destination)


def _collect_leases(data_root: Path) -> dict[int, bytes]:
    leases: dict[int, bytes] = {}
    if not data_root.is_dir():
        return leases
    for path in data_root.glob("*.json"):
        if path.is_file() and not path.is_symlink() and path.stem.isdigit() and int(path.stem) <= 1023:
            leases[int(path.stem)] = path.read_bytes()
    return leases


async def restore_from_backup(
    resources: RuntimeState,
    archive_path: Path,
    *,
    public_url_override: str = "",
    source_ip: str | None = None,
) -> dict[str, Any]:
    async with resources.setup_lock:
        if await auth_service.is_initialized(resources.database):
            raise Conflict("系统已完成初始化，无法在线恢复备份", code="already_initialized")

        data_dir = resources.database.data_dir
        data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

        with tempfile.TemporaryDirectory(dir=data_dir, prefix=".restore-stage-") as stage_raw:
            stage_dir = Path(stage_raw)
            extracted = stage_dir / "extracted"
            extracted.mkdir(mode=0o700)
            rollback_dir = stage_dir / "rollback"
            rollback_dir.mkdir(mode=0o700)

            try:
                manifest, backup_config, snapshot_name = await asyncio.to_thread(
                    backups.extract_archive, archive_path, extracted
                )
            except ValueError as error:
                raise Invalid(str(error), code="invalid_backup") from None

            current_engine = resources.database.config.type
            backup_engine = manifest["engine"]
            if backup_engine != current_engine:
                labels = {"sqlite": "SQLite", "postgresql": "PostgreSQL"}
                raise Invalid(
                    f"备份来自 {labels[backup_engine]}，当前实例使用 {labels[current_engine]}，数据库类型不一致，无法恢复",
                    code="backup_engine_mismatch",
                )

            snapshot_file = extracted / snapshot_name
            if backup_engine == "sqlite":
                try:
                    await asyncio.to_thread(_verify_sqlite_snapshot, snapshot_file)
                except ValueError as error:
                    raise Invalid(str(error), code="invalid_backup") from None

            restored_secret = backup_config["auth"]["secret_key"]
            restored_leases = _collect_leases(extracted / "data")
            old_secret = resources.auth.config.secret_key
            old_leases = _collect_leases(data_dir)
            vault_key_path = data_dir / VAULT_KEY_FILENAME
            old_vault_key = (
                vault_key_path.read_bytes() if vault_key_path.is_file() and not vault_key_path.is_symlink() else None
            )

            was_scheduler_running = resources.scheduler.running
            was_transport_running = resources.transport.worker is not None
            was_ids_running = ids.is_running()

            await resources.scheduler.close()
            await resources.transport.stop()
            await clash_service.stop(resources.clash)
            await backups.close(resources.backups)
            await resources.database.engine.dispose()

            old_sqlite_backup = rollback_dir / "old.db"
            had_sqlite = False
            had_fake_sites = False
            had_acme = False
            fake_sites_dir = data_dir / "fake-sites"
            acme_dir = data_dir / "acme"
            fake_sites_backup = rollback_dir / "fake-sites"
            acme_backup = rollback_dir / "acme"

            try:
                # 1. Restore database snapshot
                if current_engine == "sqlite":
                    sqlite_path = resources.database.sqlite_path
                    assert sqlite_path is not None
                    if sqlite_path.is_file():
                        await asyncio.to_thread(_copy_file_atomic, sqlite_path, old_sqlite_backup)
                        had_sqlite = True
                    await asyncio.to_thread(_remove_sqlite_sidecars, sqlite_path)
                    await asyncio.to_thread(_copy_file_atomic, snapshot_file, sqlite_path)
                else:
                    await asyncio.to_thread(
                        _restore_postgresql_dump, resources.database.config, snapshot_file, stage_dir
                    )

                # 2. Restore data subdirectories (fake-sites, acme)
                had_fake_sites = _replace_directory(
                    fake_sites_dir, extracted / "data" / "fake-sites", fake_sites_backup
                )
                had_acme = _replace_directory(acme_dir, extracted / "data" / "acme", acme_backup)

                # 3. Persist & activate restored vault root secret and Snowflake leases
                persist_secret_key(data_dir, restored_secret, resources.backups.configured_secret_key)
                _apply_runtime_secret(resources, restored_secret)
                ids.restore_leases(data_dir, resources.backups.config.ids.worker_id, restored_leases)

                # 4. Run migrations & verify restored DB integrity, admin, and vault decryption
                await resources.database.initialize()
                async with resources.database.session() as session:
                    admin = await session.scalar(select(User).where(User.builtin.is_(True)))
                if admin is None:
                    raise Invalid("备份中未包含有效的内置管理员账号，无法恢复", code="invalid_backup")
                try:
                    await read_setting(resources.database, access.KEY, AccessSetting)
                    await turnstile.read(resources.database)
                    await read_setting(resources.database, "notifications.config", NotificationConfig)
                except InvalidToken:
                    raise Invalid("备份中的密钥无法解密数据库内容，请确认备份完整", code="invalid_backup") from None

                # Clear stale sessions so users log in freshly after restore.
                async with resources.database.session(write=True) as session:
                    await session.execute(sql_delete(AuthSession))

                # 5. Safely reconcile access URL & pause built-in HTTPS so HTTP setup session is never locked out.
                restored_access = await access.stored(resources.database)
                https_disabled = False
                access_changed = False
                if restored_access.get("https_enabled"):
                    restored_access = {
                        **restored_access,
                        "https_enabled": False,
                        "version_id": None,
                        "subscription_version_id": None,
                        "revision": new_id(),
                        "status": "applied",
                        "error": "",
                        "desired": None,
                    }
                    https_disabled = True
                    access_changed = True
                if public_url_override:
                    restored_access = {
                        **restored_access,
                        "public_url": public_url_override,
                        "revision": new_id(),
                        "status": "applied",
                        "error": "",
                        "desired": None,
                    }
                    access_changed = True
                if access_changed:
                    await access.persist(resources.database, restored_access)

                effective_public_url = restored_access.get("public_url", "")
                effective_sub_url = (
                    restored_access.get("subscription_url", "") if restored_access.get("subscription_enabled") else ""
                )
                async with resources.listener.lock:
                    resources.listener.public_url = effective_public_url
                    resources.listener.subscription_url = effective_sub_url
                    resources.listener.tls_map = {}

                # 6. Re-initialize runtime domain state from the restored database.
                await initialization.initialize(resources.database, port=resources.listener.config.server.port)
                await turnstile.initialize(resources.database)
                await resources.security.initialize()
                await resources.tasks.recover()
                await certificate_service.recover(resources.certificates)
                await certificate_service.initialize(resources.certificates)
                await fake_site_service.recover(resources.fake_sites)
                await warp_service.recover(resources.warp)
                await notifications.recover(resources.notifications)
                await geodata_service.initialize(resources.geodata)
                await releases.initialize(resources.releases)
                await metrics_service.initialize(resources.metrics)
                await clash_service.start(resources.clash)
                await ensure_schedule(resources.database, "sessions.cleanup", "清理过期会话", "sessions.cleanup", 3600)

                log_id = await record_intent(
                    resources.database,
                    actor_id=admin.id,
                    actor_name=admin.username,
                    action="setup.restore",
                    resource="setup",
                    source_ip=source_ip,
                    details={"engine": backup_engine, "https_disabled": https_disabled},
                )
                await complete(resources.database, log_id, "succeeded", 200)
                logger.info(
                    "已从备份在线恢复系统：数据库={}，公共地址={}，已暂停内置HTTPS={}",
                    backup_engine,
                    effective_public_url,
                    https_disabled,
                )
                return {
                    "restored": True,
                    "engine": backup_engine,
                    "public_url": effective_public_url,
                    "https_disabled": https_disabled,
                    "backup_created_at": str(manifest.get("created_at") or ""),
                }
            except BaseException:
                # Roll back disk & in-memory state so the uninitialized instance remains usable.
                await resources.database.engine.dispose()
                if current_engine == "sqlite" and had_sqlite and resources.database.sqlite_path is not None:
                    await asyncio.to_thread(_remove_sqlite_sidecars, resources.database.sqlite_path)
                    await asyncio.to_thread(_copy_file_atomic, old_sqlite_backup, resources.database.sqlite_path)
                _rollback_directory(fake_sites_dir, fake_sites_backup, had_fake_sites)
                _rollback_directory(acme_dir, acme_backup, had_acme)
                if old_vault_key is None:
                    if vault_key_path.exists() and not vault_key_path.is_symlink():
                        vault_key_path.unlink()
                else:
                    vault_key_path.write_bytes(old_vault_key)
                    vault_key_path.chmod(0o600)
                _apply_runtime_secret(resources, old_secret)
                try:
                    ids.restore_leases(
                        data_dir,
                        resources.backups.config.ids.worker_id,
                        old_leases,
                        restart=was_ids_running,
                        replace_all=True,
                    )
                except Exception:  # noqa: BLE001 - best-effort rollback
                    logger.opt(exception=True).warning("恢复回滚时重置雪花 ID 状态失败")
                try:
                    await resources.database.initialize()
                    await turnstile.initialize(resources.database)
                    await resources.security.initialize()
                    await access.restore(resources.access)
                except Exception:  # noqa: BLE001 - best-effort rollback
                    logger.opt(exception=True).warning("恢复回滚时重新载入运行状态失败")
                raise
            finally:
                if was_transport_running:
                    await resources.transport.start()
                if was_scheduler_running:
                    resources.scheduler.start()
