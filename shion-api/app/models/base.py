"""ORM 生成主键及 UTC 时间。"""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import BigInteger, MetaData
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator

from app.core.ids import MAX_ID, new_id

from .storage_types import UTCText, utc_timestamp


def new_uuid() -> str:
    return str(uuid4())


def utc_now() -> str:
    return utc_timestamp(datetime.now(UTC))


class SnowflakeID(TypeDecorator[str]):
    """数据库 BIGINT，Python/API 使用十进制字符串，避免前端精度丢失。"""

    impl = BigInteger
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, (str, int)):
            raise TypeError("ID 必须为十进制字符串或整数")
        text = str(value)
        if not text.isascii() or not text.isdecimal() or len(text) > 19:
            raise ValueError("ID 格式无效")
        number = int(text)
        if not 0 < number <= MAX_ID:
            raise ValueError("ID 超出范围")
        return number

    def process_result_value(self, value, dialect):
        return str(value) if value is not None else None


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_name)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class TimestampMixin:
    """ORM 维护的创建/更新时间；sort_order 保证它们位于业务字段之后。"""

    created_at: Mapped[str] = mapped_column(UTCText(), default=utc_now, sort_order=100, comment="创建时间")
    updated_at: Mapped[str] = mapped_column(
        UTCText(), default=utc_now, onupdate=utc_now, sort_order=101, comment="更新时间"
    )


class EntityMixin(TimestampMixin):
    """雪花主键与创建/更新时间；与操作审计（Log）无关。"""

    id: Mapped[str] = mapped_column(
        SnowflakeID(), primary_key=True, autoincrement=False, default=new_id, sort_order=-100, comment="主键"
    )
