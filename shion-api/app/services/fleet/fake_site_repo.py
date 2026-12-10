"""Manually synchronize public repository archives; never schedule or invoke git."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import quote, urlsplit, urlunsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import Conflict, NotFound
from app.core.safe_fetch import fetch
from app.models import Task
from app.models.base import utc_now
from app.schemas.persistent_settings import FakeSiteRepoSetting
from app.services.fleet import fake_site_storage as storage
from app.services.system.settings import read_in_session, write_in_session
from app.services.system.tasks import ACTIVE

if TYPE_CHECKING:
    from app.services.fleet.fake_sites import FakeSiteState


KEY = "fake_sites.repo"


def archive_url(repo_url, ref):
    parts = urlsplit(repo_url)
    if parts.path.endswith(".zip"):
        return repo_url
    path = parts.path.rstrip("/").removesuffix(".git")
    gitlab = "gitlab" in parts.hostname or "/-/" in path
    path = path.split("/-/", 1)[0]
    base = urlunsplit((parts.scheme, parts.netloc, path, "", ""))
    ref = quote(ref, safe="")
    if parts.hostname == "github.com":
        return f"{base}/archive/{ref}.zip"
    if gitlab:
        return f"{base}/-/archive/{ref}/{path.rsplit('/', 1)[-1]}-{ref}.zip"
    return f"{base}/archive/{ref}.zip"


async def syncing(session: AsyncSession):
    return bool(
        await session.scalar(select(Task.id).where(Task.kind == "fake_sites.sync", Task.status.in_(ACTIVE)).limit(1))
    )


async def status(state: FakeSiteState):
    async with state.db.session() as session:
        config = await read_in_session(session, KEY, FakeSiteRepoSetting)
        return {**config.model_dump(), "configured": bool(config.repo_url), "syncing": await syncing(session)}


async def update(state: FakeSiteState, data):
    async with state.repo_lock, state.db.session(write=True, lock_key=KEY) as session:
        if await syncing(session):
            raise Conflict("仓库正在同步，请完成后再修改设置")
        current = await read_in_session(session, KEY, FakeSiteRepoSetting)
        value = (
            FakeSiteRepoSetting(**{**current.model_dump(), **data.model_dump()})
            if data.repo_url
            else FakeSiteRepoSetting(repo_url="", ref=data.ref)
        )
        await write_in_session(session, KEY, value)
    return await status(state)


async def enqueue(state: FakeSiteState, actor, log):
    async with state.repo_lock, state.db.session(write=True, lock_key=KEY) as session:
        config = await read_in_session(session, KEY, FakeSiteRepoSetting)
        if not config.repo_url:
            raise Conflict("请先配置公开仓库地址")
        return await state.tasks.enqueue_in_session(
            session,
            "fake_sites.sync",
            "request",
            actor=actor,
            log=log,
            payload={"repo_url": config.repo_url, "ref": config.ref},
        )


async def catalog(state: FakeSiteState, session):
    config = await read_in_session(session, KEY, FakeSiteRepoSetting)
    if not config.revision:
        return [], config.revision
    data = await asyncio.to_thread(storage.manifest, storage.root(state.db) / "repo")
    return data.sites, config.revision


async def listing(state: FakeSiteState):
    async with state.repo_lock, state.db.session() as session:
        sites, revision = await catalog(state, session)
        return [{**site.model_dump(), "has_cover": bool(site.cover), "revision": revision} for site in sites]


async def get(state: FakeSiteState, session, site_id):
    sites, _ = await catalog(state, session)
    site = next((site for site in sites if site.id == site_id), None)
    if site is None:
        raise NotFound("站点不在当前仓库中，请同步仓库并重新选择")
    return site


async def cover(state: FakeSiteState, site_id):
    async with state.repo_lock, state.db.session() as session:
        site = await get(state, session, site_id)

        def read():
            path, media = storage.cover_file(storage.root(state.db) / "repo", site)
            return path.read_bytes(), media

        return await asyncio.to_thread(read)


async def run(state: FakeSiteState, payload):
    root = storage.root(state.db)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = tempfile.mkdtemp(prefix=".staging-", dir=root)
    staging = Path(temporary)
    try:
        archive = staging / "archive.zip"
        with archive.open("wb") as sink:
            await fetch(
                archive_url(payload["repo_url"], payload["ref"]), limit=200 * 1024 * 1024, timeout=180, sink=sink
            )
        with archive.open("rb") as source:
            revision = hashlib.file_digest(source, "sha256").hexdigest()
        work = asyncio.create_task(asyncio.to_thread(storage.extract_archive, archive, staging / "content"))
        try:
            directory, data = await asyncio.shield(work)
        except asyncio.CancelledError:
            await work
            raise
        async with state.repo_lock:
            current, previous = root / "repo", staging / "previous"
            if current.exists():
                os.replace(current, previous)
            try:
                os.replace(directory, current)
                async with state.db.session(write=True, lock_key=KEY) as session:
                    config = FakeSiteRepoSetting(
                        **payload, synced_at=utc_now(), revision=revision, site_count=len(data.sites)
                    )
                    await write_in_session(session, KEY, config)
            except BaseException:
                if current.exists():
                    os.replace(current, staging / "rejected")
                if previous.exists():
                    os.replace(previous, current)
                raise
        return {"revision": revision, "site_count": len(data.sites)}
    finally:
        await asyncio.to_thread(shutil.rmtree, staging)


async def settle(session, task, status, explicit):
    if status != "succeeded":
        config = await read_in_session(session, KEY, FakeSiteRepoSetting)
        config.last_error = task.error_message
        await write_in_session(session, KEY, config)
    return False
