import os
from pathlib import Path

import yaml
from pydantic import ValidationError

from app.core.timezone import configure_timezone
from app.schemas.config import AppConfig


class ConfigError(ValueError):
    pass


API_ROOT = Path(__file__).resolve().parents[2]


def default_config_path() -> Path:
    configured = os.environ.get("SHION_CONFIG")
    if configured:
        return Path(configured).expanduser().resolve()
    current = Path.cwd()
    candidates = tuple(dict.fromkeys((current / "config.yml", current.parent / "config.yml", API_ROOT / "config.yml")))
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    raise ConfigError(
        f"未找到 config.yml，已依次检查：{'、'.join(str(path) for path in candidates)}；"
        "请使用 --config 或 SHION_CONFIG 指定配置文件"
    )


def load_config(path: str | Path | None = None) -> AppConfig:
    config_path = Path(path).expanduser().resolve() if path is not None else default_config_path()
    try:
        data = yaml.safe_load(config_path.read_text())
        overrides = {
            field: os.environ[name]
            for field, name in {
                "host": "POSTGRES_HOST",
                "port": "POSTGRES_PORT",
                "database": "POSTGRES_DB",
                "user": "POSTGRES_USER",
                "password": "POSTGRES_PASSWORD",
                "sslmode": "POSTGRES_SSLMODE",
                "sslrootcert": "POSTGRES_SSLROOTCERT",
            }.items()
            if name in os.environ
        }
        database_type = os.environ.get("SHION_DATABASE_TYPE")
        sqlite_path = os.environ.get("SHION_SQLITE_PATH")
        has_postgres_env = bool(overrides)
        if has_postgres_env or database_type is not None or sqlite_path is not None:
            if not isinstance(data, dict) or not isinstance(data.get("database", {}), dict):
                raise ConfigError("数据库配置必须为对象")
            database = data.setdefault("database", {})
            if database_type is not None:
                database["type"] = database_type
            elif "type" not in database and has_postgres_env:
                database["type"] = "postgresql"
            database.update(overrides)
            if sqlite_path is not None:
                database["path"] = sqlite_path
        config = AppConfig.model_validate(data)
        try:
            configure_timezone()
        except ValueError as error:
            raise ConfigError(str(error)) from None

        def absolute(value: str) -> str:
            location = Path(value).expanduser()
            return str((location if location.is_absolute() else config_path.parent / location).resolve())

        config.server.data_dir = absolute(config.server.data_dir)
        config.logging.file = absolute(config.logging.file or "logs/shion.log")
        if config.database.sslrootcert:
            config.database.sslrootcert = absolute(config.database.sslrootcert)
        return config
    except OSError as error:
        raise ConfigError(f"无法读取配置文件：{config_path}，系统错误号={error.errno}") from None
    except ValidationError as error:
        fields = "; ".join(
            f"{'.'.join(map(str, item['loc'])) or '<root>'}: {item['msg']}"
            for item in error.errors(include_input=False, include_context=False)[:8]
        )
        raise ConfigError(f"配置无效：{config_path}，{fields}") from None
    except yaml.YAMLError:
        raise ConfigError(f"配置无效：{config_path}，请检查 YAML 格式与缩进") from None
