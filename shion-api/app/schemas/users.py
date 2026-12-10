from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import UserRole
from app.schemas.profile import Password, ProfileUpdate


class UserUpdate(ProfileUpdate):
    """PATCH body: only the fields sent are changed."""

    model_config = ConfigDict(extra="forbid")
    role: UserRole | None = None
    enabled: bool | None = None
    login_enabled: bool | None = None


class UserCreate(ProfileUpdate):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    password: Password
    role: UserRole = UserRole.USER
    enabled: bool = True
    login_enabled: bool | None = None


class PasswordUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: Password


class UserRecord(BaseModel):
    id: str
    uuid: str
    username: str
    role: UserRole
    enabled: bool
    login_enabled: bool
    builtin: bool
    nickname: str
    avatar: str | None
    email: str
    phone: str
    created_at: str
    updated_at: str
    last_login_at: str | None


class PortalLinkRecord(BaseModel):
    url: str
