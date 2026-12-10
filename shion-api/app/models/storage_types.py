"""Consistent storage semantics, without changing public API types."""

import hashlib
import json
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import overload

from sqlalchemy import JSON, Numeric, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.types import TypeDecorator

from app.core.vault import cipher


def PlainJSON() -> JSON:
    """Unencrypted JSON (JSONB on PostgreSQL); Python None is stored as SQL NULL."""
    return JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")  # type: ignore[return-value]


def parse_utc(value: str) -> datetime:
    instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if instant.utcoffset() is None:
        raise ValueError("Timestamp requires an explicit timezone")
    return instant.astimezone(UTC)


@overload
def utc_timestamp(value: str | datetime) -> str: ...


@overload
def utc_timestamp(value: None) -> None: ...


def utc_timestamp(value: str | datetime | None) -> str | None:
    if value is None:
        return None
    if value == "":
        return ""
    instant = parse_utc(value) if isinstance(value, str) else value
    if instant.utcoffset() is None:
        raise ValueError("Timestamp requires an explicit timezone")
    return instant.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class UTCText(TypeDecorator):
    impl = Text
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return utc_timestamp(value)

    def process_result_value(self, value, dialect):
        return utc_timestamp(value)


class EncryptedText(TypeDecorator):
    impl = Text
    cache_ok = True

    def __init__(self, purpose):
        self.purpose = purpose
        super().__init__()

    def process_bind_param(self, value, dialect):
        return None if value is None else cipher(self.purpose).encrypt(value.encode()).decode()

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return cipher(self.purpose).decrypt(value.encode()).decode()


class EncryptedJSON(TypeDecorator):
    impl = Text
    cache_ok = True

    def __init__(self, purpose):
        self.purpose = purpose
        super().__init__()

    def process_bind_param(self, value, dialect):
        return (
            None
            if value is None
            else cipher(self.purpose)
            .encrypt(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
            .decode()
        )

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("Unencrypted persistent JSON")
        return json.loads(cipher(self.purpose).decrypt(value.encode()))


class SessionDigest(TypeDecorator):
    impl = Text
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return None if value is None else "sha256:" + hashlib.sha256(value.encode()).hexdigest()


class BusinessDecimal(TypeDecorator):
    """业务定点数（两位小数）；取值范围与精度由请求 schema 校验，这里只负责精确存取。"""

    impl = Numeric
    cache_ok = True

    def __init__(self, precision: int):
        self.precision = precision
        super().__init__(precision=precision, scale=2)

    def process_bind_param(self, value, dialect):
        return None if value is None else Decimal(str(value))

    def process_result_value(self, value, dialect):
        return None if value is None else Decimal(str(value))


class CoordinateDecimal(TypeDecorator):
    """GEO 坐标存两位定点数，公开接口仍使用数值；范围由表 CHECK 约束保证。"""

    impl = Numeric(5, 2)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return None if value is None else Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    def process_result_value(self, value, dialect):
        return None if value is None else float(value)


class MetricDecimal(TypeDecorator):
    """Exact arbitrary precision metric values; SQLite must never coerce to REAL.

    Aggregations merge Decimal moments in Python on both dialects. No SQL SUM is
    applied to these fields, so SQLite TEXT preserves large byte counters too.
    """

    impl = Numeric
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "sqlite":
            return dialect.type_descriptor(Text())
        return dialect.type_descriptor(Numeric())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        return format(value, "f") if dialect.name == "sqlite" else value

    def process_result_value(self, value, dialect):
        return Decimal(value) if value is not None else None
