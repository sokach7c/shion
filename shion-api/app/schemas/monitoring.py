"""Monitoring sampling configuration. Storage policies are independent."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.ids import ID


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Groups(StrictModel):
    system: bool = True
    network: bool = True
    probe: bool = True
    xray: bool = True


class MonitoringSettings(StrictModel):
    revision: ID | None = None
    groups: Groups = Field(default_factory=Groups)
    user_details: bool = True
    speed_interval_seconds: int = Field(default=3, ge=1, le=60, strict=True)
    report_interval_seconds: int = Field(default=5, ge=1, le=60, strict=True)
    system_interval_seconds: int = Field(default=10, ge=3, le=300, strict=True)
    probe_interval_seconds: int = Field(default=180, ge=10, le=300, strict=True)
    refresh_interval_seconds: int = Field(default=5, ge=1, le=60, strict=True)

    @model_validator(mode="after")
    def require_xray(self):
        if self.report_interval_seconds < self.speed_interval_seconds:
            raise ValueError("上报间隔不能短于速度采样间隔")
        if self.user_details and not self.groups.xray:
            raise ValueError("用户入站明细需要开启 Xray 监控")
        return self


class ClientConfig(MonitoringSettings):
    client_enabled: bool
    config_revision: ID | None
    applied_revision: ID | None
    group_status: dict[str, object]
    committed_at: str | None


class Definition(BaseModel):
    name: str
    group: str
    unit: str
    kind: Literal["gauge", "counter"]
    tags: list[str]
    retention_days: int
    delta_name: str | None


class MaintenanceProgress(BaseModel):
    job: str
    completed_at: str | None
    backlog_count: int
    error_code: str | None


class NetworkTotals(BaseModel):
    rx: str | None
    tx: str | None
    incomplete: bool


class XrayTotals(BaseModel):
    uplink: str | None
    downlink: str | None
    incomplete: bool


class UsageStat(BaseModel):
    avg: str
    max: str | None


class ProbeSummary(BaseModel):
    engine: Literal["tcp_connect", "icmp_echo"]
    province: str
    target_revision: str
    sent: int
    received: int
    latency: str | None
    latency_min: str | None
    latency_max: str | None
    loss_rate: str | None
    failure_rate: str | None


MonitoringRange = Literal["1h", "6h", "24h", "3d", "7d", "30d"]


class ClientSummary(BaseModel):
    range: Literal["1h", "6h", "24h", "3d", "7d", "30d", "custom"]
    start: str
    end: str
    coverage_start: str
    resolution_ms: int
    groups: Groups
    user_details: bool
    network: NetworkTotals | None
    xray: XrayTotals | None
    system: dict[Literal["cpu", "memory", "disk"], UsageStat | None]
    probe: dict[Literal["ct", "cu", "cm"], ProbeSummary | None]


class UserTraffic(BaseModel):
    user_id: ID
    username: str
    nickname: str
    client_id: ID
    client_name: str
    inbound_id: ID
    editor_id: str
    inbound_label: str
    status: str
    sampled_at: str | None
    uplink_rate: str | None
    downlink_rate: str | None
    connections: int | None
    uplink: str | None
    downlink: str | None
    coverage_ms: int
    incomplete: bool
    estimated: bool


class TrafficTotals(BaseModel):
    uplink: str | None
    downlink: str | None


class UserTrafficResult(BaseModel):
    items: list[UserTraffic]
    total: int
    start: str
    end: str
    incomplete: bool
    summary: TrafficTotals
    refresh_interval_seconds: int
