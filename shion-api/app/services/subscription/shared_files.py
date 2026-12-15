"""Shared files with case-insensitive, unambiguous paths and encrypted bodies."""

import hashlib
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from loguru import logger
from sqlalchemy import Text, case, or_, select, type_coerce, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.common.errors import Conflict, Invalid, NotFound, TooLarge
from app.core.blocking import run_blocking
from app.core.database import Database
from app.core.vault import cipher
from app.models import SharedFile
from app.models.base import utc_now
from app.models.storage_types import utc_timestamp
from app.schemas.shared_files import SharedFileCreate, SharedFileFormat, SharedFileUpdate
from app.services.subscription.short_links import public_origin, shared_file_path, shared_file_url

_SEGMENT = re.compile(r"[A-Za-z0-9._-]{1,64}")
MAX_CONTENT_BYTES = 2 * 1024 * 1024


def normalize_path(raw: str) -> str:
    if any(ord(char) < 32 or ord(char) == 127 or char in "\\?#%" for char in raw):
        raise Invalid("文件路径包含非法字符")
    path = raw.strip().strip("/")
    parts = path.split("/")
    if not path or len(path) > 255 or len(parts) > 8:
        raise Invalid("文件路径长度或层级无效")
    if any(not _SEGMENT.fullmatch(part) or part.startswith(".") for part in parts):
        raise Invalid("文件路径包含非法目录或文件名")
    return path


def infer_format(path: str) -> SharedFileFormat:
    path = path.lower()
    return "yaml" if path.endswith((".yaml", ".yml")) else "json" if path.endswith(".json") else "plaintext"


def content_metadata(content: str) -> tuple[int, str]:
    if "\x00" in content:
        raise Invalid("文件正文不能包含 NUL 字符")
    try:
        encoded = content.encode("utf-8")
    except UnicodeEncodeError:
        raise Invalid("文件正文必须是有效的 UTF-8 文本") from None
    if len(encoded) > MAX_CONTENT_BYTES:
        raise TooLarge("文件正文不能超过 2 MiB")
    return len(encoded), hashlib.sha256(encoded).hexdigest()


async def check_path(session: AsyncSession, path: str, file_id: str | None = None) -> None:
    key = path.lower()
    parts = key.split("/")
    ancestors = ["/".join(parts[:index]) for index in range(1, len(parts))]
    query = select(SharedFile.id).where(
        or_(SharedFile.path_key.in_([key, *ancestors]), SharedFile.path_key.startswith(key + "/", autoescape=True))
    )
    if file_id is not None:
        query = query.where(SharedFile.id != file_id)
    if await session.scalar(query.limit(1)) is not None:
        raise Conflict("文件路径已存在或与目录冲突")


def summary(row: SharedFile, origin: str) -> dict:
    return {
        field: getattr(row, field)
        for field in (
            "id",
            "path",
            "name",
            "format",
            "description",
            "size_bytes",
            "content_sha256",
            "enabled",
            "last_accessed_at",
            "created_at",
            "updated_at",
        )
    } | {"url": shared_file_url(origin, row.path), "public_path": shared_file_path(row.path)}


def detail(row: SharedFile, origin: str) -> dict:
    return summary(row, origin) | {"content": row.content_secret}


async def require_file(session: AsyncSession, file_id: str) -> SharedFile:
    row = await session.get(SharedFile, file_id)
    if row is None:
        raise NotFound("文件不存在")
    return row


async def list_files(db: Database) -> list[dict]:
    origin = await public_origin(db)
    async with db.session() as session:
        rows = await session.scalars(
            select(SharedFile).options(defer(SharedFile.content_secret)).order_by(SharedFile.path_key)
        )
        return [summary(row, origin) for row in rows]


async def get_file(db: Database, file_id: str) -> dict:
    origin = await public_origin(db)
    async with db.session() as session:
        return detail(await require_file(session, file_id), origin)


async def create_file(db: Database, payload: SharedFileCreate) -> dict:
    path = normalize_path(payload.path)
    size, digest = content_metadata(payload.content)
    origin = await public_origin(db)
    async with db.session(write=True, lock_key="shared_files") as session:
        await check_path(session, path)
        row = SharedFile(
            path=path,
            path_key=path.lower(),
            name=payload.name.strip() or path.rsplit("/", 1)[-1],
            format=payload.format or infer_format(path),
            description=payload.description,
            content_secret=payload.content,
            size_bytes=size,
            content_sha256=digest,
            enabled=payload.enabled,
        )
        session.add(row)
        await session.flush()
        return detail(row, origin)


async def update_file(db: Database, file_id: str, payload: SharedFileUpdate) -> dict:
    origin = await public_origin(db)
    async with db.session(write=True, lock_key="shared_files") as session:
        row = await require_file(session, file_id)
        if payload.path is not None:
            path = normalize_path(payload.path)
            await check_path(session, path, file_id)
            row.path, row.path_key = path, path.lower()
        if payload.name is not None:
            row.name = payload.name.strip() or row.path.rsplit("/", 1)[-1]
        if payload.format is not None:
            row.format = payload.format
        elif payload.path is not None:
            row.format = infer_format(row.path)
        if payload.description is not None:
            row.description = payload.description
        if payload.content is not None:
            row.size_bytes, row.content_sha256 = content_metadata(payload.content)
            row.content_secret = payload.content
        if payload.enabled is not None:
            row.enabled = payload.enabled
        await session.flush()
        return detail(row, origin)


async def delete_file(db: Database, file_id: str) -> None:
    async with db.session(write=True, lock_key="shared_files") as session:
        await session.delete(await require_file(session, file_id))


async def set_directory_visibility(db: Database, prefix: str, enabled: bool) -> dict[str, int]:
    key = normalize_path(prefix).lower()
    async with db.session(write=True, lock_key="shared_files") as session:
        ids = await session.scalars(
            update(SharedFile)
            .where(SharedFile.path_key.startswith(key + "/", autoescape=True))
            .values(enabled=enabled)
            .returning(SharedFile.id)
        )
        return {"updated": len(ids.all())}


@dataclass(frozen=True)
class PublicDelivery:
    content: bytes
    path: str
    etag: str
    size_bytes: int
    not_modified: bool
    access_id: str | None = None


async def public_delivery(db: Database, path: str, if_none_match: str, *, head: bool) -> PublicDelivery:
    try:
        key = normalize_path(path).lower()
    except Invalid:
        raise NotFound("文件不存在") from None
    tags = {tag.strip().removeprefix("W/") for tag in if_none_match.split(",")}
    digests = [tag[1:-1] for tag in tags if re.fullmatch(r'"[0-9a-f]{64}"', tag)]
    # Read metadata and the encrypted body from one row version. HEAD and cache hits skip the body.
    body = type_coerce(SharedFile.content_secret, Text)
    if digests:
        body = case((SharedFile.content_sha256.in_(digests), None), else_=body)
    query = select(
        SharedFile.id, SharedFile.path, SharedFile.size_bytes, SharedFile.content_sha256, SharedFile.last_accessed_at
    )
    if not head and "*" not in tags:
        query = query.add_columns(body.label("ciphertext"))
    async with db.session() as session:
        row = (
            await session.execute(query.where(SharedFile.path_key == key, SharedFile.enabled.is_(True)))
        ).one_or_none()
    if row is None:
        raise NotFound("文件不存在")
    etag = f'"{row.content_sha256}"'
    if "*" in tags or etag in tags:
        return PublicDelivery(b"", row.path, etag, row.size_bytes, True)
    content = b"" if head else await run_blocking(cipher("shared_files.content").decrypt, row.ciphertext.encode())
    due = not row.last_accessed_at or row.last_accessed_at <= access_cutoff()
    return PublicDelivery(content, row.path, etag, row.size_bytes, False, row.id if due else None)


def access_cutoff() -> str:
    return utc_timestamp(datetime.now(UTC) - timedelta(seconds=60))


async def record_access(db: Database, file_id: str) -> None:
    """Best effort after the response. Never advance the administrator's edit timestamp."""
    try:
        async with db.session(write=True, lock_key="shared_files") as session:
            await session.execute(
                update(SharedFile)
                .where(
                    SharedFile.id == file_id,
                    SharedFile.enabled.is_(True),
                    or_(SharedFile.last_accessed_at.is_(None), SharedFile.last_accessed_at <= access_cutoff()),
                )
                .values(last_accessed_at=utc_now(), updated_at=SharedFile.updated_at)
            )
    except Exception as exc:
        logger.warning("共享文件访问时间更新失败 file_id={} error_type={}", file_id, type(exc).__name__)
