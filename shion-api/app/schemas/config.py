from __future__ import annotations

import math
import re
from datetime import timedelta
from ipaddress import ip_address, ip_network
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator


def parse_duration(value: Any) -> timedelta:
    if isinstance(value, timedelta):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        amount = float(value)
        if not math.isfinite(amount) or amount <= 0:
            raise ValueError("必须是有限的正数")
        try:
            return timedelta(seconds=amount)
        except OverflowError as error:
            raise ValueError("持续时间超出支持范围") from error
    if not isinstance(value, str):
        raise ValueError("必须是持续时间字符串")  # noqa: TRY004 - Pydantic 校验需 ValueError
    match = re.fullmatch(r"(?P<value>\d+(?:\.\d+)?)(?P<unit>ms|s|m|h|d)", value.strip())
    if not match:
        raise ValueError("格式应为 500ms、30s、5m、1h 或 1d")
    amount = float(match.group("value"))
    if not math.isfinite(amount) or amount <= 0:
        raise ValueError("必须是有限的正数")
    scale = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400}[match.group("unit")]
    try:
        return timedelta(seconds=amount * scale)
    except OverflowError as error:
        raise ValueError("持续时间超出支持范围") from error


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


RESERVED_ROUTE_PREFIXES = frozenset(
    {
        "api",
        "v1",
        "s",
        "f",
        "r",
        "portal",
        "assets",
        "sub-source",
        "_shion_health",
        "docs",
        "redoc",
        "openapi.json",
        "favicon.svg",
    }
)
ROUTE_PREFIX_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{11,63}$")


class ServerConfig(StrictModel):
    listen: str = "127.0.0.1"
    port: int = Field(default=29880, ge=1, le=65535)
    route_prefix: str = Field(default="", max_length=66)
    data_dir: str = "data"

    @property
    def base_path(self) -> str:
        return f"/{self.route_prefix}" if self.route_prefix else ""

    @field_validator("route_prefix")
    @classmethod
    def validate_route_prefix(cls, value: str) -> str:
        cleaned = value.strip().strip("/")
        if not cleaned:
            return ""
        if not ROUTE_PREFIX_PATTERN.fullmatch(cleaned):
            raise ValueError("主控路由后缀须为 12–64 位单段路径（仅支持字母、数字、下划线与短横线）")
        if cleaned.lower() in RESERVED_ROUTE_PREFIXES:
            raise ValueError("主控路由后缀不能使用系统保留路径")
        return cleaned

    @field_validator("data_dir")
    @classmethod
    def validate_data_dir(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("数据目录不能为空")
        return value

    trusted_proxies: list[str] = Field(default_factory=list, max_length=64)

    @field_validator("trusted_proxies")
    @classmethod
    def validate_trusted_proxies(cls, values):
        result = []
        for value in values:
            try:
                network = ip_network(value.strip(), strict=False)
            except ValueError:
                raise ValueError("可信代理须为 IP 地址或 CIDR 网段") from None
            if network.prefixlen == 0:
                raise ValueError("可信代理不能包含全部地址")
            result.append(str(network))
        return result

    shutdown_timeout: timedelta = timedelta(seconds=3)

    _parse_timeout = field_validator("shutdown_timeout", mode="before")(parse_duration)

    @field_validator("listen")
    @classmethod
    def validate_listen(cls, value: str) -> str:
        value = value.strip()
        try:
            ip_address(value)
        except ValueError as error:
            raise ValueError("监听地址必须为 IPv4 或 IPv6 地址，端口请配置 port") from error
        return value


class AuthConfig(StrictModel):
    secret_key: str = Field(repr=False)
    token_ttl: timedelta = timedelta(hours=24)

    _parse_ttl = field_validator("token_ttl", mode="before")(parse_duration)

    @model_validator(mode="after")
    def validate_credentials(self) -> AuthConfig:
        if len(self.secret_key) < 32:
            raise ValueError("secret_key 至少需要 32 个字符")
        return self


class DatabaseConfig(StrictModel):
    type: Literal["sqlite", "postgresql"] = "sqlite"
    path: str = "shion.db"
    host: str = "127.0.0.1"
    port: int = Field(default=5432, ge=1, le=65535)
    database: str = "shion"
    user: str = "shion"
    password: str = Field(default="", repr=False)
    sslmode: Literal["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] = "prefer"
    sslrootcert: str | None = None

    @field_validator("path")
    @classmethod
    def sqlite_path(cls, value: str) -> str:
        if not value.strip() or any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in value):
            raise ValueError("SQLite 路径不能为空或包含控制字符")
        return value.strip()

    @field_validator("password")
    @classmethod
    def password_line(cls, value: str) -> str:
        if any(c in value for c in "\r\n\0"):
            raise ValueError("数据库密码不能包含换行或空字符")
        return value

    @field_validator("host", "database", "user")
    @classmethod
    def nonempty(cls, value: str, info: ValidationInfo) -> str:
        if info.data.get("type") == "postgresql" and (not value.strip() or any(ord(c) < 32 for c in value)):
            raise ValueError("连接字段不能为空或包含控制字符")
        return value.strip()


class LoggingConfig(StrictModel):
    access_log: bool = True
    level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    console: bool = True
    file: str | None = None
    rotation: str = Field(default="10 MB", min_length=1)
    retention: str = Field(default="14 days", min_length=1)

    @field_validator("file", "rotation", "retention")
    @classmethod
    def nonempty(cls, value: str | None):
        if value is not None and not value.strip():
            raise ValueError("日志路径和轮转策略不能为空")
        return value.strip() if value is not None else None


class IDConfig(StrictModel):
    worker_id: int = Field(default=0, ge=0, le=1023, strict=True)


class AppConfig(StrictModel):
    server: ServerConfig = Field(default_factory=ServerConfig)
    database: DatabaseConfig = Field(default_factory=DatabaseConfig)
    auth: AuthConfig
    ids: IDConfig = Field(default_factory=IDConfig)
    logging: LoggingConfig = Field(default_factory=LoggingConfig)
