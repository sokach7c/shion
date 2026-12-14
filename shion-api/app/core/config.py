from __future__ import annotations

import json
import os
from datetime import timedelta
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import AliasChoices, Field, ValidationError, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.core.timezone import configure_timezone
from app.schemas.config import (
    AppConfig,
    AuthConfig,
    DatabaseConfig,
    IDConfig,
    LoggingConfig,
    ServerConfig,
    parse_duration,
)


class ConfigError(ValueError):
    pass


API_ROOT = Path(__file__).resolve().parents[2]
_ENV_FIELD_PATHS = {
    "server_listen": "server.listen",
    "server_port": "server.port",
    "server_route_prefix": "server.route_prefix",
    "server_data_dir": "server.data_dir",
    "server_trusted_proxies": "server.trusted_proxies",
    "server_shutdown_timeout": "server.shutdown_timeout",
    "auth_secret_key": "auth.secret_key",
    "auth_token_ttl": "auth.token_ttl",
    "database_type": "database.type",
    "database_path": "database.path",
    "database_host": "database.host",
    "database_port": "database.port",
    "database_name": "database.database",
    "database_user": "database.user",
    "database_password": "database.password",
    "database_sslmode": "database.sslmode",
    "database_sslrootcert": "database.sslrootcert",
    "log_access_log": "logging.access_log",
    "log_level": "logging.level",
    "log_console": "logging.console",
    "log_file": "logging.file",
    "log_rotation": "logging.rotation",
    "log_retention": "logging.retention",
    "worker_id": "ids.worker_id",
}
_POSTGRES_FIELDS = (
    "database_host",
    "database_port",
    "database_name",
    "database_user",
    "database_password",
    "database_sslmode",
    "database_sslrootcert",
)


def _blank_to_none(value: Any) -> Any:
    if isinstance(value, str) and not value.strip():
        return None
    return value


def _parse_trusted_proxies(value: Any) -> Any:
    if value is None:
        return []
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return []
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError as error:
                raise ValueError("可信代理 JSON 格式无效") from error
            if not isinstance(parsed, list):
                raise ValueError("可信代理必须为列表")
            return parsed
        return [item.strip() for item in stripped.split(",") if item.strip()]
    return value


class EnvSettings(BaseSettings):
    """Pydantic-settings definition loaded from environment variables and .env."""

    model_config = SettingsConfigDict(
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
        case_sensitive=False,
    )

    server_listen: str = Field(
        default="127.0.0.1",
        validation_alias=AliasChoices("SHION_SERVER_LISTEN", "SHION_LISTEN"),
    )
    server_port: int = Field(
        default=29880,
        validation_alias="SHION_SERVER_PORT",
    )
    server_route_prefix: str = Field(
        default="",
        validation_alias=AliasChoices("SHION_ROUTE_PREFIX", "SHION_SERVER_ROUTE_PREFIX"),
    )
    server_data_dir: str = Field(
        default="data",
        validation_alias=AliasChoices("SHION_DATA_DIR", "SHION_SERVER_DATA_DIR"),
    )
    server_trusted_proxies: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        validation_alias=AliasChoices("SHION_TRUSTED_PROXIES", "SHION_SERVER_TRUSTED_PROXIES"),
    )
    server_shutdown_timeout: timedelta = Field(
        default=timedelta(seconds=3),
        validation_alias=AliasChoices("SHION_SHUTDOWN_TIMEOUT", "SHION_SERVER_SHUTDOWN_TIMEOUT"),
    )

    auth_secret_key: str = Field(
        repr=False,
        validation_alias=AliasChoices("SHION_SECRET_KEY", "SHION_AUTH_SECRET_KEY"),
    )
    auth_token_ttl: timedelta = Field(
        default=timedelta(hours=24),
        validation_alias=AliasChoices("SHION_TOKEN_TTL", "SHION_AUTH_TOKEN_TTL"),
    )

    database_type: Literal["sqlite", "postgresql"] | None = Field(
        default=None,
        validation_alias="SHION_DATABASE_TYPE",
    )
    database_path: str = Field(
        default="shion.db",
        validation_alias=AliasChoices("SHION_SQLITE_PATH", "SHION_DATABASE_PATH"),
    )
    database_host: str = Field(
        default="127.0.0.1",
        validation_alias=AliasChoices("POSTGRES_HOST", "SHION_DATABASE_HOST"),
    )
    database_port: int | None = Field(
        default=None,
        validation_alias=AliasChoices("POSTGRES_PORT", "SHION_DATABASE_PORT"),
    )
    database_name: str = Field(
        default="shion",
        validation_alias=AliasChoices("POSTGRES_DB", "SHION_DATABASE_NAME"),
    )
    database_user: str = Field(
        default="shion",
        validation_alias=AliasChoices("POSTGRES_USER", "SHION_DATABASE_USER"),
    )
    database_password: str = Field(
        default="",
        repr=False,
        validation_alias=AliasChoices("POSTGRES_PASSWORD", "SHION_DATABASE_PASSWORD"),
    )
    database_sslmode: Literal["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] | None = Field(
        default=None,
        validation_alias=AliasChoices("POSTGRES_SSLMODE", "SHION_DATABASE_SSLMODE"),
    )
    database_sslrootcert: str | None = Field(
        default=None,
        validation_alias=AliasChoices("POSTGRES_SSLROOTCERT", "SHION_DATABASE_SSLROOTCERT"),
    )

    log_access_log: bool = Field(default=True, validation_alias="SHION_LOG_ACCESS_LOG")
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO",
        validation_alias="SHION_LOG_LEVEL",
    )
    log_console: bool = Field(default=True, validation_alias="SHION_LOG_CONSOLE")
    log_file: str | None = Field(default=None, validation_alias="SHION_LOG_FILE")
    log_rotation: str = Field(default="10 MB", validation_alias="SHION_LOG_ROTATION")
    log_retention: str = Field(default="14 days", validation_alias="SHION_LOG_RETENTION")

    worker_id: int = Field(
        default=0,
        validation_alias=AliasChoices("SHION_WORKER_ID", "SHION_IDS_WORKER_ID"),
    )
    timezone: str | None = Field(default=None, validation_alias="TZ")

    _parse_proxies = field_validator("server_trusted_proxies", mode="before")(_parse_trusted_proxies)
    _parse_shutdown = field_validator("server_shutdown_timeout", mode="before")(parse_duration)
    _parse_ttl = field_validator("auth_token_ttl", mode="before")(parse_duration)
    _blank_optional = field_validator(
        "database_type",
        "database_port",
        "database_sslmode",
        "database_sslrootcert",
        "log_file",
        "timezone",
        mode="before",
    )(_blank_to_none)

    def _effective_database_type(self) -> Literal["sqlite", "postgresql"]:
        if self.database_type is not None:
            return self.database_type
        for field_name in _POSTGRES_FIELDS:
            if field_name not in self.model_fields_set:
                continue
            value = getattr(self, field_name)
            if value is not None and (not isinstance(value, str) or bool(value.strip())):
                return "postgresql"
        return "sqlite"

    def to_app_config(self, base_dir: Path) -> AppConfig:
        def absolute(value: str) -> str:
            location = Path(value).expanduser()
            return str((location if location.is_absolute() else base_dir / location).resolve())

        config = AppConfig(
            server=ServerConfig(
                listen=self.server_listen,
                port=self.server_port,
                route_prefix=self.server_route_prefix,
                data_dir=self.server_data_dir,
                trusted_proxies=self.server_trusted_proxies,
                shutdown_timeout=self.server_shutdown_timeout,
            ),
            database=DatabaseConfig(
                type=self._effective_database_type(),
                path=self.database_path,
                host=self.database_host,
                port=self.database_port if self.database_port is not None else 5432,
                database=self.database_name,
                user=self.database_user,
                password=self.database_password,
                sslmode=self.database_sslmode if self.database_sslmode is not None else "prefer",
                sslrootcert=self.database_sslrootcert,
            ),
            auth=AuthConfig(
                secret_key=self.auth_secret_key,
                token_ttl=self.auth_token_ttl,
            ),
            ids=IDConfig(worker_id=self.worker_id),
            logging=LoggingConfig(
                access_log=self.log_access_log,
                level=self.log_level,
                console=self.log_console,
                file=self.log_file,
                rotation=self.log_rotation,
                retention=self.log_retention,
            ),
        )
        config.server.data_dir = absolute(config.server.data_dir)
        config.logging.file = absolute(config.logging.file or "logs/shion.log")
        if config.database.sslrootcert:
            config.database.sslrootcert = absolute(config.database.sslrootcert)
        return config


def default_env_file() -> Path | None:
    """Resolve the .env file from SHION_ENV_FILE or standard search directories."""
    configured = os.environ.get("SHION_ENV_FILE")
    if configured:
        resolved = Path(configured).expanduser().resolve()
        if not resolved.is_file():
            raise ConfigError(f"未找到环境配置文件：{resolved}")
        return resolved
    current = Path.cwd()
    candidates = tuple(dict.fromkeys((current / ".env", current.parent / ".env", API_ROOT / ".env")))
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def _build_field_path_map() -> dict[str, str]:
    mapping = dict(_ENV_FIELD_PATHS)
    mapping["timezone"] = "TZ"
    for field_name, field_info in EnvSettings.model_fields.items():
        target = mapping.get(field_name, field_name)
        alias = field_info.validation_alias
        if isinstance(alias, str):
            mapping[alias] = target
        elif isinstance(alias, AliasChoices):
            for choice in alias.choices:
                if isinstance(choice, str):
                    mapping[choice] = target
    return mapping


_ERROR_LOC_PATHS = _build_field_path_map()


def _format_validation_error(error: ValidationError) -> str:
    parts = []
    for item in error.errors(include_input=False, include_context=False)[:8]:
        loc = item["loc"]
        if len(loc) == 1 and str(loc[0]) in _ERROR_LOC_PATHS:
            path = _ERROR_LOC_PATHS[str(loc[0])]
        else:
            path = ".".join(map(str, loc)) or "<root>"
        parts.append(f"{path}: {item['msg']}")
    return "; ".join(parts)


def load_config(env_file: str | Path | None = None) -> AppConfig:
    """Load validated AppConfig via pydantic-settings from .env and process environment."""
    resolved_env: Path | None
    if env_file is not None:
        resolved_env = Path(env_file).expanduser().resolve()
        if not resolved_env.is_file():
            raise ConfigError(f"无法读取环境配置文件：{resolved_env}")
    else:
        resolved_env = default_env_file()

    source_label = str(resolved_env) if resolved_env is not None else "环境变量"
    base_dir = resolved_env.parent if resolved_env is not None else Path.cwd().resolve()
    try:
        settings = EnvSettings(_env_file=resolved_env)  # type: ignore[call-arg]
        config = settings.to_app_config(base_dir)
        try:
            if settings.timezone is not None:
                configure_timezone(settings.timezone)
            else:
                configure_timezone()
        except ValueError as error:
            raise ConfigError(str(error)) from None
        return config
    except OSError as error:
        raise ConfigError(f"无法读取环境配置文件：{source_label}，系统错误号={error.errno}") from None
    except ValidationError as error:
        raise ConfigError(f"配置无效：{source_label}，{_format_validation_error(error)}") from None


def _format_duration(value: timedelta) -> str:
    total_ms = int(round(value.total_seconds() * 1000))
    if total_ms % 86_400_000 == 0:
        return f"{total_ms // 86_400_000}d"
    if total_ms % 3_600_000 == 0:
        return f"{total_ms // 3_600_000}h"
    if total_ms % 60_000 == 0:
        return f"{total_ms // 60_000}m"
    if total_ms % 1000 == 0:
        return f"{total_ms // 1000}s"
    return f"{total_ms}ms"


def render_env_file(config: AppConfig) -> str:
    """Render an AppConfig snapshot into a .env file (used by offline backup restore)."""
    lines = [
        "# 由 Shion 离线恢复生成；请核对凭据与数据库连接后再启动。",
        f"SHION_SERVER_LISTEN={config.server.listen}",
        f"SHION_SERVER_PORT={config.server.port}",
        f"SHION_ROUTE_PREFIX={config.server.route_prefix}",
        f"SHION_DATA_DIR={config.server.data_dir}",
        f"SHION_TRUSTED_PROXIES={','.join(config.server.trusted_proxies)}",
        f"SHION_SHUTDOWN_TIMEOUT={_format_duration(config.server.shutdown_timeout)}",
        f"SHION_SECRET_KEY={config.auth.secret_key}",
        f"SHION_TOKEN_TTL={_format_duration(config.auth.token_ttl)}",
        f"SHION_DATABASE_TYPE={config.database.type}",
    ]
    if config.database.type == "sqlite":
        lines.append(f"SHION_SQLITE_PATH={config.database.path}")
    else:
        lines.extend(
            [
                f"POSTGRES_HOST={config.database.host}",
                f"POSTGRES_PORT={config.database.port}",
                f"POSTGRES_DB={config.database.database}",
                f"POSTGRES_USER={config.database.user}",
                f"POSTGRES_PASSWORD={config.database.password}",
                f"POSTGRES_SSLMODE={config.database.sslmode}",
            ]
        )
        if config.database.sslrootcert:
            lines.append(f"POSTGRES_SSLROOTCERT={config.database.sslrootcert}")
    lines.extend(
        [
            f"SHION_LOG_ACCESS_LOG={'true' if config.logging.access_log else 'false'}",
            f"SHION_LOG_LEVEL={config.logging.level}",
            f"SHION_LOG_CONSOLE={'true' if config.logging.console else 'false'}",
            f"SHION_LOG_FILE={config.logging.file or 'logs/shion.log'}",
            f"SHION_LOG_ROTATION={config.logging.rotation}",
            f"SHION_LOG_RETENTION={config.logging.retention}",
            f"SHION_WORKER_ID={config.ids.worker_id}",
        ]
    )
    return "\n".join(lines) + "\n"
