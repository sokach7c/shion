"""Generic metric protocol v5; no legacy report shapes."""

from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from app.schemas.ids import ID
from app.services.observability.registry import DERIVED_METRICS, definition, validate_tags


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MetricPoint(StrictModel):
    name: str = Field(min_length=1, max_length=191)
    tags: dict[str, str] = Field(default_factory=dict, max_length=16)
    labels: dict[str, str] = Field(default_factory=dict, max_length=16)
    sampled_at: AwareDatetime
    status: Literal["ok", "unavailable", "error", "unsupported", "disabled"]
    value: str | None = Field(default=None, pattern=r"^-?(0|[1-9][0-9]{0,37})(\.[0-9]{1,6})?$")
    window_ms: int | None = Field(default=None, ge=1, le=180000, strict=True)
    counter_epoch: str | None = Field(default=None, min_length=1, max_length=128)
    monotonic_ms: int | None = Field(default=None, ge=0, le=2**63 - 1, strict=True)

    @model_validator(mode="after")
    def valid_sample(self):
        if (self.status == "ok") != (self.value is not None):
            raise ValueError("valid samples require a value; failed samples must not contain one")
        if self.value is not None and not Decimal(self.value).is_finite():
            raise ValueError("nonfinite value")
        if any(not key or len(key) > 64 or len(value) > 256 for key, value in self.labels.items()):
            raise ValueError("invalid labels")

        validate_tags(self.name, self.tags)
        spec = definition(self.name)
        if self.name in DERIVED_METRICS:
            raise ValueError("derived_metric_not_reportable")
        if self.value is not None:
            number = Decimal(self.value)
            if number < 0 or spec.unit == "%" and number > 100:
                raise ValueError("metric_value_range")
            if spec.unit in ("count", "bytes") and number != number.to_integral_value():
                raise ValueError("integer_metric_required")
            if self.name in ("probe.sent", "probe.received") and (
                number > 5 or self.name == "probe.sent" and number != 5
            ):
                raise ValueError("invalid_probe_count")
        if spec.unit == "bytes/s" and self.status == "ok":
            if self.window_ms is None:
                raise ValueError("rate_window_required")
        elif self.window_ms is not None:
            raise ValueError("unexpected_rate_window")
        if spec.kind == "counter":
            if not self.counter_epoch or self.monotonic_ms is None:
                raise ValueError("counter_identity_required")
        elif self.counter_epoch is not None or self.monotonic_ms is not None:
            raise ValueError("unexpected_counter_identity")
        return self


class MetricGroupStatus(StrictModel):
    sampled_at: AwareDatetime
    status: Literal["ok", "unavailable", "error", "unsupported", "disabled"]
    error_code: str | None = Field(default=None, max_length=64, pattern=r"^[a-z_]+$")


class MetricReport(StrictModel):
    version: Literal[5]
    request_id: str = Field(min_length=1, max_length=128)
    report_epoch: UUID
    sequence: ID
    config_revision: ID
    points: list[MetricPoint] = Field(max_length=16384)
    group_status: dict[Literal["system", "network", "probe", "xray", "user_inbound"], MetricGroupStatus] = Field(
        default_factory=dict
    )

    @model_validator(mode="after")
    def unique_samples(self):
        identities = [(p.name, tuple(sorted(p.tags.items())), p.sampled_at) for p in self.points]
        if len(identities) != len(set(identities)):
            raise ValueError("duplicate metric sample")
        return self


class MetricStorageSettings(StrictModel):
    revision: ID | None = None
    default_retention_days: int = Field(default=7, ge=0, le=36500, strict=True)
    minute_retention_minutes: int = Field(default=600, ge=20, le=525600, strict=True)
    five_minute_retention_minutes: int = Field(default=3000, ge=80, le=5256000, strict=True)
    hour_retention_hours: int = Field(default=600, ge=25, le=876000, strict=True)

    @model_validator(mode="after")
    def ordered_windows(self):
        if not self.minute_retention_minutes <= self.five_minute_retention_minutes <= self.hour_retention_hours * 60:
            raise ValueError("retention windows must increase with resolution")
        return self


class MetricRetentionOverride(StrictModel):
    retention_days: int = Field(ge=0, le=36500, strict=True)


class MetricRetentionSettings(StrictModel):
    revision: ID | None = None
    overrides: dict[str, MetricRetentionOverride] = Field(default_factory=dict, max_length=1024)


class MetricPolicySettings(StrictModel):
    storage: MetricStorageSettings
    metrics: MetricRetentionSettings


class ProbeEnvelope(StrictModel):
    version: int
    request_id: str = Field(min_length=1, max_length=128)


class ProbeSync(ProbeEnvelope):
    capabilities: list[str] = Field(default_factory=list, max_length=32)


class ProbeEpoch(ProbeEnvelope):
    report_epoch: UUID
    expected_epoch: UUID | None = None


class ProbeApplied(ProbeEnvelope):
    config_revision: ID
    status: Literal["applied", "error", "unsupported"]


PROBE_SCHEMAS = {"sync": ProbeSync, "epoch": ProbeEpoch, "applied": ProbeApplied, "report": MetricReport}
