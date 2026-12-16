"""Metric query and dashboard projections and controlled network probe settings."""

from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.schemas.ids import ID
from app.services.observability.registry import METRICS, PROVINCES


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProbeSettings(StrictModel):
    province: str | None = "sh"
    engine: Literal["tcp_connect", "icmp_echo"] = "tcp_connect"

    @field_validator("province")
    @classmethod
    def known_province(cls, value):

        if value is not None and value not in {p["code"] for p in PROVINCES}:
            raise ValueError("省份无效")
        return value


class ProbeSetting(ProbeSettings):
    revision: ID | None = None


class Province(StrictModel):
    code: str
    name: str


class ProbeConfig(ProbeSettings):
    revision: ID
    provinces: list[Province]


class TrafficQuery(StrictModel):
    client_ids: list[ID] = Field(min_length=1, max_length=20)

    @field_validator("client_ids")
    @classmethod
    def distinct(cls, values):
        return list(dict.fromkeys(values))


class TrafficTotals(StrictModel):
    rx: str | None
    tx: str | None


class TrafficDisplay(StrictModel):
    series_id: ID
    tags: dict[str, str]
    status: str
    value: str | None
    reset_at: str | None


class ClientTraffic(StrictModel):
    # Agent 账本统计的本周期用量（按客户端统计方式折算），与流量阻断判断同源。
    cycle_used_bytes: str | None
    cycle_incomplete: bool
    start: str
    end: str
    observed: TrafficTotals
    incomplete: bool
    resolution_ms: int
    display: list[TrafficDisplay]


Aggregation = Literal["sum", "avg", "min", "max", "count"]


class MetricQuery(StrictModel):
    client_ids: list[ID] = Field(min_length=1, max_length=100)
    names: list[str] = Field(min_length=1, max_length=128)
    tags: dict[str, str] = Field(default_factory=dict)
    start: AwareDatetime | None = None
    end: AwareDatetime | None = None
    resolution_ms: Literal[60000, 300000, 900000, 1800000, 3600000, 7200000, 14400000, 86400000] | None = None

    aggregations: list[Aggregation] = Field(
        default_factory=lambda: ["sum", "avg", "min", "max", "count"],
        min_length=1,
        max_length=16,
    )

    @field_validator("names")
    @classmethod
    def known_names(cls, values):

        if set(values) - METRICS.keys():
            raise ValueError("未知指标")
        return list(dict.fromkeys(values))

    @field_validator("aggregations")
    @classmethod
    def distinct_aggregations(cls, values):
        return list(dict.fromkeys(values))


class LatestMetric(BaseModel):
    series_id: ID
    client_id: ID
    name: str
    tags: dict[str, str]
    status: str
    value: str | None
    last_value: str | None
    observed_at: str | None
    value_at: str | None


class HistoryPoint(StrictModel):
    series_id: ID
    client_id: ID
    name: str
    tags: dict[str, str]
    time: str
    resolution_ms: int
    count: str
    sum: str | None = None
    avg: str | None = None
    min: str | None = None
    max: str | None = None
    quality: Literal["collecting", "partial", "error", "complete"]
    incomplete: bool
    provisional: bool
    coverage_ms: int
    estimated: bool
    gap_count: str
    reset_count: str
    error_count: str


class Availability(BaseModel):
    series_id: ID
    name: str
    tags: dict[str, str]
    last_sample_at: str | None
    available_since: str | None
    reason: Literal["retention_disabled", "outside_retention"] | None


class MetricHistory(BaseModel):
    start: str
    end: str
    resolution_ms: int
    incomplete: bool
    provisional: bool
    items: list[HistoryPoint]
    coveragestart: str
    coverageend: str
    availability: list[Availability]


class DisplayReset(BaseModel):
    reset_at: str
    series: int


class XrayReset(StrictModel):
    scope: Literal["inbound"]
    object_id: ID


class XrayMetricObject(BaseModel):
    scope: Literal["inbound"]
    id: ID
    editor_id: str
    tag: str
    status: str
    uplink: str | None
    downlink: str | None
    uplink_rate: str | None
    downlink_rate: str | None
    reset_at: str | None
    since: str | None
    interval_ms: int


class MetricBudget(BaseModel):
    limit: int
    estimated: int
    active: int
    remaining: int


class XrayMetricSummary(BaseModel):
    items: list[XrayMetricObject]
    budget: MetricBudget
    mapping_available: bool
    complete: bool
