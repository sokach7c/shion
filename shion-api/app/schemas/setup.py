"""First-boot setup and online backup restore DTO contracts."""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from app.common.urls import http_url
from app.schemas.profile import EMAIL_PATTERN, MAX_NICKNAME_LENGTH, Password


def normalize_public_origin(value: str, *, allow_empty: bool = False) -> str:
    cleaned = http_url(value, base=True)
    if not cleaned:
        if allow_empty:
            return ""
        raise ValueError("请填写有效的公共访问地址")
    if urlsplit(cleaned).path or "?" in cleaned or "#" in cleaned or "\\" in cleaned:
        raise ValueError("公共地址不能包含路径、查询参数或片段")
    return cleaned


def _contact(value: str) -> str:
    cleaned = value.strip()
    if any(ord(char) < 32 for char in cleaned):
        raise ValueError("联系方式不能包含控制字符")
    return cleaned


class SetupStatus(BaseModel):
    initialized: bool
    default_public_url: str
    database_type: Literal["sqlite", "postgresql"]
    max_backup_bytes: int


class SetupInitializeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    public_url: str = Field(min_length=1, max_length=2048)
    username: str = Field(default="admin", min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    password: Password
    nickname: str = Field(default="超级管理员", max_length=MAX_NICKNAME_LENGTH * 4)
    email: Annotated[str, AfterValidator(_contact)] = Field(default="", max_length=254)
    phone: Annotated[str, AfterValidator(_contact)] = Field(default="", max_length=32)

    @field_validator("public_url")
    @classmethod
    def _public_url(cls, value: str) -> str:
        return normalize_public_origin(value, allow_empty=False)

    @field_validator("nickname")
    @classmethod
    def _nickname(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) > MAX_NICKNAME_LENGTH:
            raise ValueError(f"昵称不能超过 {MAX_NICKNAME_LENGTH} 个字符")
        return cleaned

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        if value and not EMAIL_PATTERN.fullmatch(value):
            raise ValueError("邮箱格式无效")
        return value


class RestoreResult(BaseModel):
    restored: bool
    engine: Literal["sqlite", "postgresql"]
    public_url: str
    https_disabled: bool
    backup_created_at: str
