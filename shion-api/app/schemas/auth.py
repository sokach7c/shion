from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.users import UserRecord


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256, repr=False)
    turnstile_token: str = Field(default="", max_length=2048, repr=False)


class SessionRecord(BaseModel):
    app_version: str | None = None
    app_revision: str | None = None
    session_id: str
    csrf_token: str
    expires_at: str
    user: UserRecord
    permissions: list[str]


class LoginOptions(BaseModel):
    turnstile_enabled: bool
    site_key: str
    action: str
