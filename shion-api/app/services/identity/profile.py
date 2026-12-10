from __future__ import annotations

import asyncio
import base64
import binascii
import io
import re

from PIL import Image, UnidentifiedImageError
from sqlalchemy import select

from app.common.errors import Invalid, NotFound
from app.core.database import Database
from app.models.users import User
from app.schemas.profile import MAX_AVATAR_BYTES, ProfileRecord, ProfileUpdate

AVATAR_PATTERN = re.compile(r"data:image/(png|jpeg|webp|gif);base64,(?P<data>[A-Za-z0-9+/]+={0,2})")


def validate_avatar(value: str) -> str:
    match = AVATAR_PATTERN.fullmatch(value)
    if not match:
        raise Invalid("头像必须是 png、jpeg、webp 或 gif 格式的 base64 data URL")
    try:
        content = base64.b64decode(match.group("data"), validate=True)
        size = len(content)
    except (binascii.Error, ValueError):
        raise Invalid("头像 base64 数据无效") from None
    kind = match.group(1)
    valid = (
        kind == "png"
        and content.startswith(b"\x89PNG\r\n\x1a\n")
        or kind == "jpeg"
        and content.startswith(b"\xff\xd8\xff")
        or kind == "gif"
        and content[:6] in (b"GIF87a", b"GIF89a")
        or kind == "webp"
        and content.startswith(b"RIFF")
        and content[8:12] == b"WEBP"
    )
    if not valid:
        raise Invalid("头像内容与声明的图片格式不符")
    if size > MAX_AVATAR_BYTES:
        raise Invalid("头像不能超过 1MB")
    try:
        with Image.open(io.BytesIO(content)) as image:
            if image.format != {"png": "PNG", "jpeg": "JPEG", "webp": "WEBP", "gif": "GIF"}[kind]:
                raise ValueError("format mismatch")
            if image.width * image.height > 16_000_000:
                raise ValueError("image too large")
            image.verify()
    except (
        OSError,
        ValueError,
        SyntaxError,
        UnidentifiedImageError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ):
        raise Invalid("头像图片无效或尺寸过大") from None
    return value


PROFILE_FIELDS = frozenset({"nickname", "avatar", "email", "phone"})


async def profile_values(changes: ProfileUpdate) -> dict[str, str | None]:
    """Column values for the profile fields that were sent; the schema already validated text fields."""
    values: dict[str, str | None] = {key: getattr(changes, key) for key in changes.model_fields_set & PROFILE_FIELDS}
    for key in ("nickname", "email", "phone"):
        if key in values and values[key] is None:
            values[key] = ""
    if avatar := values.get("avatar"):
        values["avatar"] = await asyncio.to_thread(validate_avatar, avatar)
    return values


def _profile(user: User) -> ProfileRecord:
    return ProfileRecord.model_validate(user, from_attributes=True)


async def get(db: Database, subject: str) -> ProfileRecord:
    async with db.session() as session:
        user = await session.scalar(select(User).where(User.id == subject))
        if user is None:
            raise NotFound("用户不存在")
        return _profile(user)


async def update(db: Database, subject: str, changes: ProfileUpdate) -> ProfileRecord:
    values = await profile_values(changes)
    async with db.session(write=True) as session:
        user = await session.get(User, subject)
        if user is None:
            raise NotFound("用户不存在")
        for key, value in values.items():
            setattr(user, key, value)
        await session.flush()
        await session.refresh(user)
        return _profile(user)
