from pydantic import BaseModel, ConfigDict, Field


class HistorySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = True
    audit_days: int = Field(default=180, ge=7, le=3650)
    event_days: int = Field(default=90, ge=7, le=3650)
    snapshot_days: int = Field(default=180, ge=7, le=3650)
    batch_size: int = Field(default=200, ge=10, le=1000)
    interval_seconds: int = Field(default=3600, ge=300, le=86400)
