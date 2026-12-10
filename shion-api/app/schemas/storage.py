from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.common.urls import http_url


def validate_optional_http_base_url(value: str) -> str:
    return http_url(value, base=True)


class StorageSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint: str = Field(default="", max_length=2048)
    region: str = Field(default="us-east-1", min_length=1, max_length=128)
    bucket: str = Field(default="", max_length=255)
    prefix: str = Field(default="agents", max_length=255)
    addressing_style: Literal["path", "virtual"] = "path"

    _endpoint = field_validator("endpoint")(validate_optional_http_base_url)

    @field_validator("region", "bucket", "prefix")
    @classmethod
    def clean(cls, value: str) -> str:
        value = value.strip()
        if any(ord(char) < 32 for char in value):
            raise ValueError("不能包含控制字符")
        return value

    @field_validator("region")
    @classmethod
    def require_region(cls, value: str) -> str:
        if not value:
            raise ValueError("Region 不能为空")
        return value

    @field_validator("prefix")
    @classmethod
    def clean_prefix(cls, value: str) -> str:
        value = value.strip("/")
        if "\\" in value or any(part in {".", ".."} for part in value.split("/")):
            raise ValueError("存储前缀不能包含相对路径")
        return value

    @field_validator("bucket")
    @classmethod
    def clean_bucket(cls, value: str) -> str:
        if any(char in value for char in "/\\:@ "):
            raise ValueError("请填写桶名称，而非 URL 或路径")
        return value


class StorageConfiguration(StorageSettings):
    access_key_id: str = Field(default="", repr=False)
    secret_access_key: str = Field(default="", repr=False)


class StorageUpdate(StorageSettings):
    access_key_id: SecretStr | None = Field(default=None, max_length=512)
    secret_access_key: SecretStr | None = Field(default=None, max_length=2048)
    clear_access_key: bool = False
    clear_secret_key: bool = False


class StoragePublic(StorageSettings):
    configured: bool
    access_key_configured: bool
    secret_key_configured: bool
