"""受控内部设置存储，公共接口由专用模型提供。

设置值明文保存在 ``value``；schema 中以 ``Field(repr=False)`` 标记的顶层密钥字段单独加密保存在 ``secret``。
"""

from __future__ import annotations

from typing import TypeVar

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import Database
from app.models import Setting

Model = TypeVar("Model", bound=BaseModel)


async def read_setting(db: Database, key: str, schema: type[Model]) -> Model:
    async with db.session() as session:
        return await read_in_session(session, key, schema)


def secret_fields(schema: type[BaseModel]) -> frozenset[str]:
    return frozenset(name for name, field in schema.model_fields.items() if not field.repr)


async def read_in_session(db: AsyncSession, key: str, schema: type[Model]) -> Model:
    row = await db.scalar(select(Setting).where(Setting.key == key))
    if row is None or row.value is None:
        return schema()
    return schema.model_validate({**row.value, **(row.secret or {})})


async def write_in_session(db: AsyncSession, key: str, model: BaseModel) -> None:
    row = await db.scalar(select(Setting).where(Setting.key == key))
    if row is None:
        row = Setting(key=key)
        db.add(row)
    value = model.model_dump(mode="json")
    secret = {name: value.pop(name) for name in secret_fields(type(model)) if name in value}
    row.value = value
    row.secret = secret or None


async def write_setting(db: Database, key: str, model: Model) -> Model:
    async with db.session(write=True) as session:
        await write_in_session(session, key, model)
    return model
