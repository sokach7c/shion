"""Typed persistent values. Public settings use their dedicated strict DTOs."""

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.system_settings import AccessSettings, AgentUpdateSettings, GeoSettings, TurnstileConfig


class TurnstileSetting(TurnstileConfig):
    revision: str = ""


class AccessSetting(AccessSettings):
    status: str = "applied"
    operation_id: str | None = None
    audit_id: str | None = None
    error: str = ""
    version_id: str | None = None
    previous_version_id: str | None = None
    subscription_version_id: str | None = None
    previous_subscription_version_id: str | None = None
    desired: dict[str, Any] | None = None


class NotificationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    notifications_enabled: bool = True
    alert_notifications_enabled: bool = True
    offline_notifications_enabled: bool = True
    task_notifications_enabled: bool = True
    bark_enabled: bool = False
    bark_url: str = "https://api.day.app"
    bark_key: str = Field(default="", repr=False)


class GeoFileStatus(BaseModel):
    source: str = ""
    error: str = ""
    checked_at: str | None = None


class GeoDataSetting(GeoSettings):
    model_config = ConfigDict(extra="ignore")
    revision: str = ""
    files: dict[str, GeoFileStatus] = Field(default_factory=dict)


class ReleaseSnapshot(BaseModel):
    source: str = ""
    status: str = "pending"
    latest_version: str | None = None
    published_at: str | None = None
    checked_at: str | None = None
    last_success_at: str | None = None
    checked_unix: float = 0
    error: str = ""


class AgentReleaseSetting(AgentUpdateSettings):
    snapshot: ReleaseSnapshot = Field(default_factory=ReleaseSnapshot)


class FakeSiteRepoSetting(BaseModel):
    model_config = ConfigDict(extra="ignore")
    synced_at: str | None = None
    revision: str = ""
    site_count: int = 0
    last_error: str = ""
