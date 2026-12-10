"""受控 GEO 下载、格式校验、原子替换与持久化任务状态。"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.core.database import Database

import asyncio
import hashlib
import os
import re
import tempfile
import time
from datetime import UTC, datetime
from functools import partial
from ipaddress import IPv4Address, IPv6Address, ip_address
from pathlib import Path

from loguru import logger
from maxminddb.errors import InvalidDatabaseError
from sqlalchemy import false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.system.settings as _system_settings
from app.common.errors import Invalid
from app.core.database import Database
from app.core.safe_fetch import FetchError, fetch
from app.models import Schedule, Task
from app.models.base import new_id, utc_now
from app.schemas.persistent_settings import GeoDataSetting, GeoFileStatus
from app.schemas.system_settings import GeoSettings
from app.services.system.geodata_parser import lookup_locations, parse_categories, validate_city_database
from app.services.system.scheduler import ensure_schedule
from app.services.system.tasks import TaskFailure, TaskState, later

KINDS = ("geoip", "geosite", "geoip_city")
KEY = "geodata.config"


class GeoDataState:
    def __init__(self, db: Database, tasks: TaskState):
        self.db = db
        self.tasks = tasks
        self.root = db.data_dir / "geodata"
        self.cache = {}
        # (expires_at monotonic, public IPv4 or None) for visitors on the controller's own network.
        self.egress: tuple[float, str | None] = (0.0, None)
        self.egress_lock = asyncio.Lock()
        tasks.register("geodata.sync", partial(perform, self), label="同步 GEO 数据库", retryable=True, timeout=390)


async def settings(state: GeoDataState):
    config = await _system_settings.read_setting(state.db, KEY, GeoDataSetting)
    return GeoSettings.model_validate(config.model_dump(include=set(GeoSettings.model_fields)))


async def initialize(state: GeoDataState):
    async with state.db.session(write=True) as session:
        config = await _system_settings.read_in_session(session, KEY, GeoDataSetting)
        if not config.revision:
            config.revision = new_id()
            await _system_settings.write_in_session(session, KEY, config)
    config = await settings(state)
    await ensure_schedule(
        state.db,
        "geodata.sync",
        "同步 GEO 数据库",
        "geodata.sync",
        config.geo_sync_hours * 3600,
        enabled=config.geo_auto_sync,
        first_run_seconds=0,
    )


async def update(state: GeoDataState, config):
    async with state.db.session(write=True) as session:
        previous = await _system_settings.read_in_session(session, KEY, GeoDataSetting)
        values = config.model_dump()
        updated = GeoDataSetting.model_validate({**previous.model_dump(), **values})
        if previous.model_dump(include=set(GeoSettings.model_fields)) != values:
            updated.revision = new_id()
        await _system_settings.write_in_session(session, KEY, updated)
        schedule = await session.scalar(select(Schedule).where(Schedule.key == "geodata.sync"))
        if schedule is None:
            schedule = Schedule(key="geodata.sync", name="同步 GEO 数据库", kind="geodata.sync")
            session.add(schedule)
        schedule.enabled = config.geo_auto_sync
        schedule.interval_seconds = config.geo_sync_hours * 3600
        changed = any(getattr(previous, k + "_url") != getattr(config, k + "_url") for k in KINDS)
        schedule.next_run_at = None
        if config.geo_auto_sync:
            schedule.next_run_at = (
                utc_now() if changed or not previous.geo_auto_sync else later(schedule.interval_seconds)
            )
    return config.model_dump()


def get_path(state: GeoDataState, kind, url):
    suffix = "mmdb" if kind == "geoip_city" else "dat"
    return state.root / f"{kind}-{hashlib.sha256(url.encode()).hexdigest()}.{suffix}"


def validate(path, kind):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 128 * 1024 * 1024:
        raise ValueError("GEO 文件格式或大小无效")
    if kind == "geoip_city":
        validate_city_database(path)
        return []
    return parse_categories(path.read_bytes(), kind)


async def catalogue(state: GeoDataState):
    config = await settings(state)
    snapshot = (await _system_settings.read_setting(state.db, KEY, GeoDataSetting)).model_dump()["files"]
    async with state.db.session() as session:
        task = await session.scalar(
            select(Task).where(Task.kind == "geodata.sync").order_by(Task.created_at.desc(), Task.id.desc()).limit(1)
        )
    files = []
    for kind in KINDS:
        url = getattr(config, kind + "_url")
        path = get_path(state, kind, url)
        source = hashlib.sha256(url.encode()).hexdigest()
        previous = snapshot.get(kind, {}) if snapshot.get(kind, {}).get("source") == source else {}
        error = previous.get("error", "")
        updated = None
        categories = []
        if task and task.status == "interrupted" and url:
            error = "上次同步被中断，请手动重试"
        if url and path.exists():
            try:
                stat = path.stat()
                key = (str(path), stat.st_mtime_ns)
                cached = state.cache.get(kind)
                if not cached or cached[0] != key:
                    categories = await asyncio.to_thread(validate, path, kind)
                    state.cache[kind] = (key, categories)
                else:
                    categories = cached[1]
                updated = datetime.fromtimestamp(stat.st_mtime, UTC).isoformat()
            except (OSError, ValueError, InvalidDatabaseError):
                error = "本地 GEO 数据库无法读取或解析"
        files.append(
            {"kind": kind, "configured": bool(url), "categories": categories, "updated_at": updated, "error": error}
        )
    return {"syncing": bool(task and task.status in {"pending", "running"}), "files": files}


async def enqueue(state: GeoDataState, actor, log_id):
    config = await settings(state)
    if not any(getattr(config, k + "_url") for k in KINDS):
        raise Invalid("请先保存 GEO 下载地址")
    return await state.tasks.enqueue("geodata.sync", "request", actor=actor, log=log_id)


async def perform(state: GeoDataState, payload):
    config = await settings(state)
    failed_reasons = []
    if not any(getattr(config, k + "_url") for k in KINDS):
        raise TaskFailure("geodata_source_missing", "未配置 GEO 下载地址，请先保存至少一个来源")
    for kind in KINDS:
        url = getattr(config, kind + "_url")
        if not url:
            continue
        logger.debug("GEO 同步开始：类型={}", kind)
        temporary = None
        error = ""
        stage = "创建临时文件"
        try:
            state.root.mkdir(mode=0o700, parents=True, exist_ok=True)
            descriptor, name = tempfile.mkstemp(prefix="." + kind + "-", dir=state.root)
            temporary = Path(name)
            with os.fdopen(descriptor, "wb") as file:
                stage = "下载"
                await fetch(url, limit=128 * 1024 * 1024, timeout=120, allow_private=False, sink=file)
                file.flush()
                os.fsync(file.fileno())
            stage = "文件校验"
            await asyncio.to_thread(validate, temporary, kind)
            stage = "替换本地文件"
            os.replace(temporary, get_path(state, kind, url))
            state.cache.pop(kind, None)
            logger.debug("GEO 同步完成：类型={}", kind)
        except asyncio.CancelledError:
            logger.warning("GEO 同步中断：类型={}", kind)
            raise
        except FetchError as exc:
            # safe_fetch 已对网络类失败打过诊断；此处只汇总任务原因，避免重复 ERROR。
            reason = f"{kind} 下载失败：{exc.safe_detail}"
            failed_reasons.append(reason)
            error = f"{reason}；原有效文件已保留"
        except (OSError, ValueError, InvalidDatabaseError, TimeoutError) as exc:
            logger.opt(exception=True).error("GEO 同步失败：类型={}，阶段={}，异常={}", kind, stage, type(exc).__name__)
            reason = f"{kind} {stage}失败（{type(exc).__name__}）"
            failed_reasons.append(reason)
            error = f"{reason}；原有效文件已保留"
        except Exception as exc:
            logger.opt(exception=True).error(
                "GEO 同步意外失败：类型={}，阶段={}，异常={}", kind, stage, type(exc).__name__
            )
            raise TaskFailure("geodata_unexpected_error", f"{kind} {stage}发生未预期错误，请检查任务日志") from exc
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        async with state.db.session(write=True) as session:
            current = await _system_settings.read_in_session(session, KEY, GeoDataSetting)
            current.files[kind] = GeoFileStatus(
                source=hashlib.sha256(url.encode()).hexdigest(), error=error, checked_at=utc_now()
            )
            await _system_settings.write_in_session(session, KEY, current)
    if failed_reasons:
        raise TaskFailure("geodata_sync_failed", "GEO 同步未完成：" + "；".join(failed_reasons))
    return {"message": "已完成配置的 GEO 数据库同步"}


async def client_location(state: GeoDataState, ipv4, ipv6):
    """None means unavailable; an empty location means a successful lookup with no match."""
    try:
        config = await settings(state)
        if not config.geoip_city_url:
            return None
        path = get_path(state, "geoip_city", config.geoip_city_url)
        if path.is_symlink() or not path.is_file():
            return None
        rows = await asyncio.to_thread(lookup_locations, path, [{"public_ipv4": ipv4, "public_ipv6": ipv6}])
        row = rows[0]
        return {
            "country": row["country"] or None,
            "city": row["city"] or None,
            "latitude": row["latitude"],
            "longitude": row["longitude"],
        }
    except (OSError, ValueError, InvalidDatabaseError):
        # GEO failure must not reject authenticated heartbeat/system reports.
        return None


# Same public echo services the Agent uses for its own address; each returns the caller's IPv4 as text.
EGRESS_IP_SERVICES = ("https://api4.ipify.org", "https://ipv4.icanhazip.com", "https://v4.ident.me")
EGRESS_TTL_SECONDS = 600
EGRESS_RETRY_SECONDS = 60


async def egress_ipv4(state: GeoDataState) -> str | None:
    """The controller's public IPv4, cached; None when no echo service answered with a public address."""
    async with state.egress_lock:
        expires, value = state.egress
        if time.monotonic() < expires:
            return value
        value = None
        for url in EGRESS_IP_SERVICES:
            try:
                body, _ = await fetch(url, limit=64, timeout=5, redirects=0)
                candidate = ip_address(body.decode("ascii").strip())
            except (FetchError, UnicodeDecodeError, ValueError):
                continue
            if isinstance(candidate, IPv4Address) and candidate.is_global:
                value = str(candidate)
                break
        if value is None:
            logger.warning("无法获取主控公网出口 IPv4，访问位置将退回浏览器时区估算")
        state.egress = (time.monotonic() + (EGRESS_TTL_SECONDS if value else EGRESS_RETRY_SECONDS), value)
        return value


async def locate(state: GeoDataState, host):
    """Location of the requesting browser for the dashboard origin.

    A request from a loopback / private / link-local address (local development behind the Vite
    proxy, LAN access, or a reverse proxy missing from server.trusted_proxies) comes from the
    controller's own network, so its public egress IPv4 is located instead (source="egress").
    """
    result = {
        "ip": host or "",
        "source": "request",
        "country": "",
        "city": "",
        "latitude": None,
        "longitude": None,
        "error": "",
    }
    try:
        address = ip_address(host or "")
        if isinstance(address, IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        result["ip"] = str(address)
        if not address.is_global:
            egress = await egress_ipv4(state)
            if egress is None:
                raise ValueError("请求来源不是公网 IP，且无法获取主控公网出口 IP")
            address = ip_address(egress)
            result["ip"], result["source"] = egress, "egress"
        config = await settings(state)
        if not config.geoip_city_url:
            raise ValueError("未配置城市数据库")
        path = get_path(state, "geoip_city", config.geoip_city_url)
        if path.is_symlink() or not path.is_file():
            raise ValueError("城市数据库尚未下载")
        rows = await asyncio.to_thread(lookup_locations, path, [{"public_ipv4": str(address), "public_ipv6": None}])
        result.update({key: rows[0][key] for key in ("country", "city", "latitude", "longitude")})
        if not result["country"] and result["latitude"] is None:
            result["error"] = "城市数据库中没有该 IP 的位置信息"
    except (OSError, ValueError, InvalidDatabaseError):
        result["error"] = "无法定位：请检查公网来源 IP 和已下载的 City MMDB"
    return result


async def agent_configuration(db: Database, cid=None):
    """Only routing DAT settings cross the authenticated Agent channel; never City."""
    async with db.session() as session:
        return await agent_configuration_in_session(session, cid)


async def agent_configuration_in_session(db: AsyncSession, cid=None):
    config = await _system_settings.read_in_session(db, KEY, GeoDataSetting)
    if not config.revision:
        raise Invalid("GEO 配置尚未初始化")
    refresh = await db.scalar(
        select(Task.id)
        .where(
            or_(
                (Task.kind == "geodata.sync") & Task.source.in_(["request", "retry"]),
                Task.lock_key == f"geodata.agent-sync:{cid}" if cid else false(),
            )
        )
        .order_by(Task.id.desc())
        .limit(1)
    )
    return {
        "protocol": 1,
        "revision": config.revision,
        "geoip_url": config.geoip_url,
        "geosite_url": config.geosite_url,
        "auto_update": config.geo_auto_sync,
        "interval_hours": config.geo_sync_hours,
        "refresh_id": refresh or "",
    }


_AGENT_ERRORS = {
    "invalid_url",
    "private_address",
    "dns_empty",
    "redirect_limit",
    "insecure_redirect",
    "size_limit",
    "compressed_response",
    "invalid_data",
    "storage_failed",
    "timeout",
    "http_status",
    "download_failed",
}


def agent_status(value):
    """Public status whitelist: no URLs, credentials, paths or raw remote errors."""
    if not isinstance(value, dict) or not isinstance(value.get("files"), dict):
        return None
    files = {}
    for kind in ("geoip", "geosite"):
        item = value["files"].get(kind)
        if not isinstance(item, dict):
            continue
        files[kind] = {
            "ready": item.get("ready") is True,
            "matches_source": item.get("matches_source") is True,
            "state": item.get("state")
            if isinstance(item.get("state"), str)
            and item.get("state") in {"missing", "unconfigured", "downloading", "ready", "error"}
            else "unknown",
            "error_code": item.get("error_code")
            if isinstance(item.get("error_code"), str) and item.get("error_code") in _AGENT_ERRORS
            else "download_failed"
            if item.get("error_code")
            else "",
        }
        refresh = item.get("refresh_id")
        files[kind]["refresh_id"] = (
            refresh if isinstance(refresh, str) and re.fullmatch(r"[1-9][0-9]{0,19}", refresh) else ""
        )
        for key in ("source_hash", "sha256"):
            digest = item.get(key)
            files[kind][key] = digest if isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) else ""
        for key in ("updated_at", "checked_at"):
            raw = item.get(key)
            try:
                stamp = datetime.fromisoformat(raw) if isinstance(raw, str) and len(raw) <= 40 else None
                files[kind][key] = stamp.isoformat() if stamp and stamp.tzinfo else None
            except ValueError:
                files[kind][key] = None
    return {"files": files}


def agent_ready(runtime: dict | None, settings=None, kinds=("geoip", "geosite")):
    """Availability of the requested files in the Agent runtime report, independent of the last update outcome."""
    geo = agent_status(runtime.get("geodata")) if isinstance(runtime, dict) else None
    files = geo["files"] if geo else {}
    return all(
        files.get(kind, {}).get("ready")
        and files[kind].get("matches_source")
        and (
            settings is None
            or not settings[kind + "_url"]
            or files[kind].get("source_hash") == hashlib.sha256(settings[kind + "_url"].encode()).hexdigest()
        )
        for kind in kinds
    )
