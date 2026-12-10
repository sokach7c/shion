"""无口令 .tar.gz 系统备份与校验提取；支持在线恢复与离线目录恢复。"""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path, PurePosixPath
from typing import Any

import yaml
from loguru import logger
from psycopg.conninfo import make_conninfo

from app.common.errors import Conflict, NotFound
from app.models import Task
from app.models.base import new_id
from app.schemas.config import AppConfig
from app.services.system.tasks import TaskFailure, TaskState

BACKUP_VERSION = 3
BACKUP_SUFFIX = ".tar.gz"
LIMIT = 512 * 1024 * 1024
CHUNK = 1024 * 1024
EXCLUDED_METRIC_TABLES: tuple[str, ...] = (
    "metric_rollups",
    "metric_rollup_jobs",
    "metric_series",
    "metric_labels",
    "metric_ingest_states",
    "metric_maintenance_states",
)


def _prune_sqlite_metric_data(connection: sqlite3.Connection) -> None:
    """Clear high-volume monitoring/metric rows from the backup snapshot while preserving table schemas."""
    existing = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
    pruned = False
    for table in EXCLUDED_METRIC_TABLES:
        if table in existing:
            connection.execute(f'DELETE FROM "{table}"')
            pruned = True
    if pruned:
        connection.commit()
        connection.execute("VACUUM")


def portable(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: portable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [portable(v) for v in value]
    if isinstance(value, timedelta):
        return value.total_seconds()
    if isinstance(value, Path):
        return str(value)
    return value


def add_bytes(archive: tarfile.TarFile, name: str, data: bytes) -> None:
    entry = tarfile.TarInfo(name)
    entry.size = len(data)
    entry.mode = 0o600
    entry.mtime = int(time.time())
    archive.addfile(entry, io.BytesIO(data))


class BackupState:
    def __init__(
        self,
        db,
        config: AppConfig,
        tasks: TaskState,
        repo_lock: asyncio.Lock,
        *,
        configured_secret_key: str | None = None,
    ):
        self.db = db
        self.repo_lock = repo_lock
        self.tasks = tasks
        self.config = config
        self.configured_secret_key = configured_secret_key or config.auth.secret_key
        tasks.register("backups.create", partial(perform, self), label="创建系统备份", timeout=330)
        self.root = db.data_dir / "backups"
        self.lock = asyncio.Lock()
        self.active: set[asyncio.Task[Any]] = set()


def get_path(state: BackupState, key: str) -> Path:
    if not re.fullmatch(r"[1-9][0-9]{0,18}", key):
        raise NotFound("备份不存在")
    path = state.root / f"{key}{BACKUP_SUFFIX}"
    if not path.is_file() or path.is_symlink():
        raise NotFound("备份不存在")
    return path


def delete(state: BackupState, key: str) -> None:
    try:
        get_path(state, key).unlink()
    except OSError:
        raise Conflict("备份删除失败，请检查文件权限") from None


async def list_items(state: BackupState) -> list[dict[str, Any]]:
    if not state.root.is_dir():
        return []
    items: list[dict[str, Any]] = []
    for path in sorted(state.root.glob(f"*{BACKUP_SUFFIX}"), key=lambda p: p.stat().st_mtime, reverse=True):
        backup_id = path.name.removesuffix(BACKUP_SUFFIX)
        if path.is_file() and not path.is_symlink() and re.fullmatch(r"[1-9][0-9]{0,18}", backup_id):
            stat = path.stat()
            items.append(
                {
                    "id": backup_id,
                    "size": stat.st_size,
                    "created_at": datetime.fromtimestamp(stat.st_mtime, UTC).isoformat(),
                }
            )
    return items


async def create(state: BackupState, actor: str | None, log_id: str | None) -> dict[str, Any]:
    if state.lock.locked():
        raise Conflict("已有备份执行中")
    async with state.lock:
        key = new_id()
        task_id = await state.tasks.enqueue(
            "backups.create", "request", actor=actor, log=log_id, payload={"backup_id": key}
        )
        job = state.tasks.launch(task_id)
        if job is None:
            raise Conflict("服务正在关闭")
        await asyncio.shield(job)
        async with state.db.session() as session:
            task = await session.get(Task, task_id)
            if task is None or task.status != "succeeded":
                detail = task.error_message if task and task.error_message else "请检查任务记录和数据库备份工具"
                raise Conflict(f"备份未完成：{detail}")
            return task.result


async def perform(state: BackupState, payload: dict[str, Any]) -> dict[str, Any]:
    key = payload["backup_id"]
    logger.debug("备份任务开始：备份={}", key)
    async with state.repo_lock:
        task = asyncio.create_task(asyncio.to_thread(_create, state, key))
        state.active.add(task)
        try:
            return await asyncio.shield(task)
        except subprocess.CalledProcessError as exc:
            raise TaskFailure(
                "backup_dump_failed", f"pg_dump 执行失败，退出码 {exc.returncode}；请检查数据库连接和权限"
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise TaskFailure("backup_dump_timeout", "pg_dump 超过 300 秒，请检查数据库状态和磁盘性能") from exc
        except ValueError as exc:
            if str(exc) == "备份过大":
                raise TaskFailure("backup_size_limit", "备份超过 512 MiB 上限，请清理历史数据后重试") from exc
            if str(exc) == "ID 状态无效":
                raise TaskFailure("backup_id_state_invalid", "ID 状态文件无效，备份已中止，请检查 data 目录") from exc
            raise
        except asyncio.CancelledError:
            logger.warning("备份任务等待工作线程结束后中断：备份={}", key)
            await asyncio.gather(task, return_exceptions=True)
            raise
        finally:
            state.active.discard(task)


async def close(state: BackupState) -> None:
    if state.active:
        await asyncio.gather(*tuple(state.active), return_exceptions=True)


class _BoundedWriter(io.RawIOBase):
    """Streaming sink that caps compressed output at LIMIT."""

    def __init__(self, output):
        super().__init__()
        self.output = output
        self.size = 0

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        self.size += len(data)
        if self.size > LIMIT:
            raise ValueError("备份过大")
        self.output.write(data)
        return len(data)


def pg_conn_env(pg, work: Path) -> tuple[str, dict[str, str]]:
    password_file = work / "pgpass"
    password_file.write_text("*:*:*:*:" + pg.password.replace("\\", "\\\\").replace(":", "\\:") + "\n")
    password_file.chmod(0o600)
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env["PGPASSFILE"] = str(password_file)
    conninfo = make_conninfo(
        host=pg.host,
        port=pg.port,
        dbname=pg.database,
        user=pg.user,
        sslmode=pg.sslmode,
        connect_timeout=10,
        **({"sslrootcert": str(Path(pg.sslrootcert).expanduser().resolve())} if pg.sslrootcert else {}),
    )
    return conninfo, env


def _create(state: BackupState, key: str) -> dict[str, Any]:
    state.root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=state.root, prefix=".working-") as directory:
        work = Path(directory)
        if state.db.config.type == "sqlite":
            snapshot = work / "shion.db"
            started = time.monotonic()

            def progress(status, remaining, total):
                if time.monotonic() - started > 300:
                    raise TimeoutError("SQLite snapshot timed out")

            with (
                closing(sqlite3.connect(state.db.sqlite_path.as_uri() + "?mode=ro", uri=True)) as source,
                closing(sqlite3.connect(snapshot)) as destination,
            ):
                source.backup(destination, pages=256, progress=progress, sleep=0.05)
                destination.execute("PRAGMA journal_mode=DELETE")
                _prune_sqlite_metric_data(destination)
        else:
            snapshot = work / "postgresql.dump"
            conninfo, env = pg_conn_env(state.db.config, work)
            logger.debug("备份数据库快照开始：备份={}", key)
            try:
                subprocess.run(
                    [
                        "pg_dump",
                        "--format=custom",
                        "--no-owner",
                        "--no-acl",
                        "--no-password",
                        *[f"--exclude-table-data={table}" for table in EXCLUDED_METRIC_TABLES],
                        "--file",
                        str(snapshot),
                        "--dbname",
                        conninfo,
                    ],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=True,
                    timeout=300,
                )
            except subprocess.CalledProcessError as exc:
                logger.error("备份数据库快照失败：备份={}，退出码={}", key, exc.returncode)
                raise
            except subprocess.TimeoutExpired:
                logger.error("备份数据库快照超时：备份={}，上限=300秒", key)
                raise
            logger.debug("备份数据库快照完成：备份={}", key)

        if snapshot.stat().st_size > LIMIT:
            raise ValueError("备份过大")

        config = portable(state.config.model_dump())
        config["server"]["data_dir"] = "data"
        config["logging"]["file"] = None
        if state.db.config.type == "sqlite":
            config["database"]["path"] = "../shion.db"

        staged = work / f"staging{BACKUP_SUFFIX}"
        descriptor = os.open(staged, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        created_at = datetime.now(UTC).isoformat()
        with os.fdopen(descriptor, "wb") as output:
            with tarfile.open(fileobj=_BoundedWriter(output), mode="w|gz", format=tarfile.PAX_FORMAT) as archive:
                add_bytes(
                    archive,
                    "manifest.json",
                    json.dumps(
                        {
                            "version": BACKUP_VERSION,
                            "engine": state.db.config.type,
                            "source_worker_id": state.config.ids.worker_id,
                            "created_at": created_at,
                        }
                    ).encode(),
                )
                add_bytes(archive, "config.yml", yaml.safe_dump(config, allow_unicode=True).encode())
                archive.add(snapshot, arcname=snapshot.name, recursive=False)
                sites = state.db.data_dir / "fake-sites"
                for sub in (sites / "repo", sites / "builds"):
                    for asset in sub.rglob("*"):
                        if asset.is_symlink():
                            raise ValueError("网站资产路径无效")
                        if asset.is_dir():
                            continue
                        if sub.name == "builds" and not re.fullmatch(r"[a-f0-9]{64}\.zip", asset.name):
                            continue
                        archive.add(
                            asset, arcname="data/" + asset.relative_to(state.db.data_dir).as_posix(), recursive=False
                        )
                # Read atomically replaced ID leases after the database snapshot.
                for path in state.db.data_dir.glob("*.json"):
                    if not re.fullmatch(r"[0-9]{1,4}", path.stem):
                        continue
                    if path.is_symlink() or not path.is_file() or int(path.stem) > 1023 or path.stat().st_size > 65536:
                        raise ValueError("ID 状态无效")
                    add_bytes(archive, "data/" + path.name, path.read_bytes())
                for vault in (state.db.data_dir / "acme").glob("*/*.vault"):
                    relative = vault.relative_to(state.db.data_dir).as_posix()
                    if (
                        not re.fullmatch(r"acme/[1-9][0-9]{0,18}/(?:staging|production)(?:\.failed)?\.vault", relative)
                        or vault.is_symlink()
                        or vault.parent.is_symlink()
                    ):
                        raise ValueError("ACME 账户路径无效")
                    add_bytes(archive, "data/" + relative, vault.read_bytes())
            output.flush()
            os.fsync(output.fileno())

        final = state.root / f"{key}{BACKUP_SUFFIX}"
        os.replace(staged, final)
        size = final.stat().st_size
        logger.debug("备份打包完成：备份={}，字节={}", key, size)
        return {"id": key, "size": size, "created_at": created_at}


def extract_archive(archive_path: Path | str, root: Path) -> tuple[dict[str, Any], dict[str, Any], str]:
    """Validate and extract a .tar.gz backup archive into `root` (must already exist and be empty)."""
    source_path = Path(archive_path)
    if not source_path.is_file() or source_path.is_symlink():
        raise ValueError("备份文件不存在")
    if source_path.stat().st_size > LIMIT:
        raise ValueError("备份过大")
    try:
        tar_ctx = tarfile.open(source_path, "r:gz")
    except (tarfile.TarError, EOFError, OSError):
        raise ValueError("备份文件格式无效，请上传有效的 .tar.gz 备份压缩包") from None

    with tar_ctx as archive:
        try:
            members = archive.getmembers()
        except (tarfile.TarError, EOFError, OSError):
            raise ValueError("备份压缩包已损坏或格式无效") from None
        names: set[str] = set()
        size = 0
        if len(members) > 100000:
            raise ValueError("备份条目过多")
        for member in members:
            name = member.name
            if (
                name in names
                or PurePosixPath(name).is_absolute()
                or ".." in PurePosixPath(name).parts
                or "\\" in name
                or str(PurePosixPath(name)) != name
                or not member.isfile()
                or not (
                    name in {"manifest.json", "config.yml", "postgresql.dump", "shion.db"}
                    or re.fullmatch(r"data/fake-sites/(?:repo/.+|builds/[a-f0-9]{64}\.zip)", name)
                    or re.fullmatch(r"data/acme/[1-9][0-9]{0,18}/(?:staging|production)(?:\.failed)?\.vault", name)
                    or (re.fullmatch(r"data/[0-9]{1,4}\.json", name) and int(Path(name).stem) <= 1023)
                )
            ):
                raise ValueError("备份路径无效")
            names.add(name)
            size += member.size
            if member.size < 0 or size > LIMIT:
                raise ValueError("备份过大")
        if not {"manifest.json", "config.yml"} <= names:
            raise ValueError("备份缺少元数据")
        metadata = archive.getmember("manifest.json")
        if metadata.size > 16384:
            raise ValueError("元数据过大")
        stream = archive.extractfile(metadata)
        if stream is None:
            raise ValueError("元数据无效")
        try:
            manifest = json.load(stream)
        except json.JSONDecodeError:
            raise ValueError("元数据 JSON 格式无效") from None
        if (
            not isinstance(manifest, dict)
            or manifest.get("version") != BACKUP_VERSION
            or manifest.get("engine") not in {"sqlite", "postgresql"}
            or type(manifest.get("source_worker_id")) is not int
            or not 0 <= manifest["source_worker_id"] <= 1023
        ):
            raise ValueError("备份版本无效")
        snapshot_name = "shion.db" if manifest["engine"] == "sqlite" else "postgresql.dump"
        if snapshot_name not in names:
            raise ValueError("备份缺少数据库")

        for member in members:
            data = archive.extractfile(member)
            if data is None:
                raise ValueError("备份文件无效")
            target = root / member.name
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            descriptor = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "wb") as output:
                while chunk := data.read(CHUNK):
                    output.write(chunk)

    try:
        config = yaml.safe_load((root / "config.yml").read_text(encoding="utf-8"))
        AppConfig.model_validate(config)
    except Exception:  # noqa: BLE001 - 不输出原始密钥或配置正文
        raise ValueError("备份中的配置文件无效") from None

    snapshot_file = root / snapshot_name
    with snapshot_file.open("rb") as handle:
        expected = b"SQLite format 3\x00" if manifest["engine"] == "sqlite" else b"PGDMP"
        if handle.read(len(expected)) != expected:
            raise ValueError("数据库备份无效")

    if manifest["engine"] == "sqlite":
        try:
            with closing(sqlite3.connect(snapshot_file.as_uri() + "?mode=ro", uri=True)) as conn:
                check = conn.execute("PRAGMA integrity_check").fetchone()
                if not check or check[0] != "ok":
                    raise ValueError("SQLite 数据库备份校验未通过")
        except sqlite3.DatabaseError:
            raise ValueError("SQLite 数据库备份已损坏") from None

    return manifest, config, snapshot_name


def restore(archive_path: Path | str, destination: Path | str, worker_id: int) -> Path:
    """Offline restore into a brand-new directory with a fresh Snowflake worker_id."""
    destination = Path(destination).absolute()
    if destination.exists() or destination.is_symlink():
        raise ValueError("目标目录必须不存在")
    if not 0 <= worker_id <= 1023:
        raise ValueError("节点号无效")
    if not destination.parent.is_dir():
        raise ValueError("目标父目录不存在")
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".shion-restore-") as directory:
        root = Path(directory) / "restored"
        root.mkdir(mode=0o700)
        manifest, config, _ = extract_archive(archive_path, root)
        if worker_id == manifest.get("source_worker_id"):
            raise ValueError("恢复必须使用另一个未使用的雪花节点号")
        if (root / "data" / f"{worker_id}.json").exists():
            raise ValueError("新节点号已出现在备份中，请选择未使用节点号")
        config["ids"]["worker_id"] = worker_id
        AppConfig.model_validate(config)
        (root / "config.yml").write_text(yaml.safe_dump(config, allow_unicode=True), encoding="utf-8")
        os.rename(root, destination)
    return destination


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="停服后解压备份到新目录；需要一个全新且未被其他部署使用的雪花节点号。")
    parser.add_argument("archive", help=".tar.gz 备份文件路径")
    parser.add_argument("destination", help="不存在的目标恢复目录")
    parser.add_argument("--worker-id", type=int, required=True)
    args = parser.parse_args()
    try:
        print(restore(args.archive, args.destination, args.worker_id))
        print("请核对恢复配置；PostgreSQL 须另行 pg_restore 到空数据库。确认节点号未被其他部署使用后再手动启动。")
    except Exception:  # noqa: BLE001 - 不输出认证密钥或数据库连接信息
        parser.exit(1, "恢复失败：请检查备份文件、目标目录和未使用的节点号。\n")
