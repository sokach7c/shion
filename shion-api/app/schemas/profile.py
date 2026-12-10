from __future__ import annotations

import re
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

MAX_AVATAR_BYTES = 1024 * 1024
MAX_NICKNAME_LENGTH = 32
EMAIL_PATTERN = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")


def _password(value: str) -> str:
    if not value.strip():
        raise ValueError("密码不能全部为空白字符")
    return value


Password = Annotated[str, Field(min_length=8, max_length=256, repr=False), AfterValidator(_password)]


def _contact(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if any(ord(char) < 32 for char in value):
        raise ValueError("联系方式不能包含控制字符")
    return value


class ProfileUpdate(BaseModel):
    """PATCH 语义：只修改提交的字段；email/phone/nickname 传 null 清空，avatar 传 null 清除头像。"""

    model_config = ConfigDict(extra="forbid")
    email: Annotated[str | None, AfterValidator(_contact)] = Field(default=None, max_length=254)
    phone: Annotated[str | None, AfterValidator(_contact)] = Field(default=None, max_length=32)
    nickname: str | None = Field(default=None, max_length=MAX_NICKNAME_LENGTH * 4)
    # base64 data URL，例如 data:image/png;base64,....；图片内容在服务层解码校验
    avatar: str | None = Field(default=None, max_length=MAX_AVATAR_BYTES * 4 // 3 + 64)

    @field_validator("email")
    @classmethod
    def _email(cls, value: str | None) -> str | None:
        if value and not EMAIL_PATTERN.fullmatch(value):
            raise ValueError("邮箱格式无效")
        return value

    @field_validator("nickname")
    @classmethod
    def _nickname(cls, value: str | None) -> str | None:
        if value is not None and len(value := value.strip()) > MAX_NICKNAME_LENGTH:
            raise ValueError(f"昵称不能超过 {MAX_NICKNAME_LENGTH} 个字符")
        return value


class SecretUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(min_length=1, max_length=256, repr=False)
    password: Password


class ProfileRecord(BaseModel):
    nickname: str
    avatar: str | None
    email: str
    phone: str
    created_at: str
    updated_at: str
