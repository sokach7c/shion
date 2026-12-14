"""Control-plane lease settings and receipts; no user accounting persistence."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class LeaseSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offline_tolerance_seconds: int = Field(default=900, ge=300, le=86400, strict=True)
    maintenance_grace_seconds: int = Field(default=0, ge=0, le=86400, strict=True)
    offline_action: Literal["stop", "keep_running"] = "keep_running"


class AuthorizationReceipt(BaseModel):
    revision: str = ""
    digest: str = ""
    report: dict[str, Any] = Field(default_factory=dict)
