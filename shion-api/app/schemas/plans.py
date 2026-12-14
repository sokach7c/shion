import ipaddress
import re
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.plans import TrafficDirection, TrafficMode
from app.schemas.ids import ID, canonical_id

GIB = 1073741824


def gib_to_bytes(value: Decimal | None) -> int | None:
    """接口流量额度（GiB，两位小数）换算为持久化字节数。"""
    return None if value is None else int(Decimal(str(value)) * GIB)


def bytes_to_gib(value: int | None) -> Decimal | None:
    return None if value is None else (Decimal(value) / GIB).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class IPFilter(Model):
    mode: Literal["off", "allow", "deny"] = "off"
    entries: list[str] = Field(default_factory=list, max_length=256)

    @model_validator(mode="after")
    def canonical(self):
        normalized = []
        for index, entry in enumerate(self.entries, 1):
            try:
                entry = entry.strip()
                if not entry:
                    continue
                if entry.lower().startswith("geoip:"):
                    category = entry[6:]
                    if not re.fullmatch(r"[a-zA-Z0-9_.-][a-zA-Z0-9_.!-]{0,199}", category):
                        raise ValueError
                    normalized.append(f"geoip:{category.lower()}")
                    continue
                if "%" in entry:
                    raise ValueError
                network = ipaddress.ip_network(entry, strict=False)
                if (
                    isinstance(network, ipaddress.IPv6Network)
                    and network.prefixlen >= 96
                    and network.network_address.ipv4_mapped
                ):
                    network = ipaddress.ip_network((network.network_address.ipv4_mapped, network.prefixlen - 96))
                normalized.append(str(network))
            except ValueError as exc:
                raise ValueError(f"第 {index} 行 IP、CIDR 或 GeoIP 分类无效") from exc
        self.entries = list(dict.fromkeys(normalized))
        if self.mode == "allow" and not self.entries:
            raise ValueError("白名单至少需要一个地址")
        if self.mode == "off" and self.entries:
            raise ValueError("关闭名单时请清空地址")
        return self


class Limits(Model):
    ip_limit: int | None = Field(default=None, ge=0, le=1000000)
    ip_filter: IPFilter | None = None
    traffic_limit_gb: Decimal | None = Field(default=None, ge=0, le=8388607, decimal_places=2)
    speed_limit_mbps: Decimal | None = Field(default=None, ge=0, le=1000000, decimal_places=2)
    connection_limit: int | None = Field(default=None, ge=0, le=1000000)


def inbound_key(value: str) -> str:
    canonical_id(value.split(":", 1)[0])
    return value


InboundKey = Annotated[
    str, Field(pattern=r"^[1-9][0-9]*:[A-Za-z0-9_.-]+$", max_length=200), AfterValidator(inbound_key)
]


def milliseconds(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC).replace(microsecond=value.microsecond // 1000 * 1000)
    except OverflowError:
        raise ValueError("时间超出 UTC 范围") from None


GrantTime = Annotated[AwareDatetime, AfterValidator(milliseconds)]


class RelayForwardRef(Model):
    client_id: ID
    forward_id: str = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9_.-]+$")


class RelayForwardOption(RelayForwardRef):
    target_key: str
    client_name: str
    remark: str
    host: str
    port: int
    network: Literal["tcp", "udp", "tcp,udp"]
    online: bool
    published: bool


class RelayForwardCatalog(Model):
    items: list[RelayForwardOption]


class PlanInbound(Model):
    ip_limit: int = Field(default=0, ge=0, le=1000000)
    ip_filter: IPFilter = Field(default_factory=IPFilter)

    key: InboundKey
    relay_forwards: list[RelayForwardRef] = Field(default_factory=list, max_length=32)
    traffic_limit_gb: Decimal = Field(default=Decimal(0), ge=0, le=8388607, decimal_places=2)
    speed_limit_mbps: Decimal = Field(default=Decimal(0), ge=0, le=1000000, decimal_places=2)
    connection_limit: int = Field(default=0, ge=0, le=1000000)
    traffic_direction: TrafficDirection = TrafficDirection.TOTAL
    multiplier: Decimal = Field(default=Decimal("1"), gt=0, le=10000, decimal_places=2)
    traffic_mode: TrafficMode | None = None

    @field_validator("relay_forwards")
    @classmethod
    def distinct_forwards(cls, refs):
        return list({(ref.client_id, ref.forward_id): ref for ref in refs}.values())


class PlanPayload(Model):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    group_name: str = Field(default="", max_length=120)
    is_favorite: bool = False
    cycle_days: int = Field(default=30, ge=1, le=36500)
    is_reset: bool = False
    reset_day: int = Field(default=1, ge=1, le=31)
    traffic_mode: TrafficMode = TrafficMode.ONEWAY
    inbounds: list[PlanInbound] = Field(default_factory=list, max_length=1000)

    @model_validator(mode="after")
    def distinct(self):
        if len({i.key for i in self.inbounds}) != len(self.inbounds):
            raise ValueError("套餐内不能重复选择入站")
        return self


class PlanUpdate(PlanPayload):
    expected_updated_at: str = Field(min_length=1, max_length=40)


class PlanPatch(Model):
    expected_updated_at: str = Field(min_length=1, max_length=40)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    group_name: str | None = Field(default=None, max_length=120)
    is_favorite: bool | None = None
    cycle_days: int | None = Field(default=None, ge=1, le=36500)
    is_reset: bool | None = None
    reset_day: int | None = Field(default=None, ge=1, le=31)
    traffic_mode: TrafficMode | None = None
    inbounds: list[PlanInbound] | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def valid_patch(self):
        changed = self.model_fields_set - {"expected_updated_at"}
        if not changed or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("套餐更新不能为空或包含 null")
        if self.inbounds is not None and len({i.key for i in self.inbounds}) != len(self.inbounds):
            raise ValueError("套餐内不能重复选择入站")
        return self


class Assignment(Model):
    plan_id: ID
    starts_at: GrantTime
    expires_at: GrantTime
    is_reset: bool
    reset_day: int = Field(ge=1, le=31)
    limit_overrides: dict[str, Limits] = Field(default_factory=dict, max_length=1000)
    # 编辑时为读取到的 updated_at；新建为空。
    expected_updated_at: str | None = Field(default=None, min_length=1, max_length=40)

    @model_validator(mode="after")
    def ordered(self):
        if self.expires_at <= self.starts_at:
            raise ValueError("到期时间必须晚于开始时间")
        return self


class Enabled(Model):
    enabled: bool


class Renew(Model):
    days: int = Field(ge=-36500, le=36500)

    @field_validator("days")
    @classmethod
    def nonzero(cls, value):
        if value == 0:
            raise ValueError("调整天数不能为零")
        return value


class Reset(Model):
    key: InboundKey


class ReleaseSource(Reset):
    binding: str = Field(pattern=r"^[0-9a-f]{32}$")


class DirectInbound(PlanInbound):
    expected_updated_at: str | None = Field(default=None, min_length=1, max_length=40)
    enabled: bool = True
    starts_at: GrantTime
    expires_at: GrantTime
    is_reset: bool = False
    reset_day: int = Field(default=1, ge=1, le=31)
    traffic_mode: TrafficMode = TrafficMode.ONEWAY

    @model_validator(mode="after")
    def period(self):
        if self.expires_at <= self.starts_at:
            raise ValueError("有效期必须包含时区，且到期时间晚于生效时间")
        return self


class CredentialRotation(Model):
    expected_version: int = Field(ge=0)


class IDResult(BaseModel):
    id: str


class AcceptedResult(BaseModel):
    accepted: bool


class CredentialResult(BaseModel):
    version: int
    status: Literal["pending"]


class PlanView(PlanPayload):
    id: str
    created_at: str
    updated_at: str


class UserView(BaseModel):
    id: str
    username: str
    uuid: str
    enabled: bool


class UsageView(BaseModel):
    uplink: int | str
    downlink: int | str
    billed_bytes: int | str
    state: str
    reported_at: str | None
    connections: int = 0
    period_start: str | None = None
    next_reset: str | None = None
    reset_sequence: str = "0"


class AssignmentView(BaseModel):
    id: str
    user_id: str
    plan_id: str
    enabled: bool
    updated_at: str
    starts_at: str
    expires_at: str
    is_reset: bool
    reset_day: int
    limit_overrides: dict[str, Limits]
    usage: dict[str, UsageView]


class AuthorizationView(BaseModel):
    client_traffic_sample_error: bool = False
    source_geoip_pending: bool = False
    revision: str
    applied_revision: str | None = None
    reported_at: str | None = None
    keys: list[str] = Field(default_factory=list)
    error: str | None = None


class PlanData(BaseModel):
    plans: list[PlanView]
    users: list[UserView]
    userPlans: list[AssignmentView]
    authorizations: dict[str, AuthorizationView]


class DirectView(DirectInbound):
    id: str
    user_id: str
    updated_at: str
    usage: UsageView | None


class CredentialView(BaseModel):
    user_id: str
    version: int


class DirectData(BaseModel):
    bindings: list[DirectView]
    credentials: list[CredentialView]


class SourceBinding(BaseModel):
    address: str
    binding: str


class SourceBindings(BaseModel):
    missing_geoip: str | None
    confirmed: bool
    count: int
    more: bool
    items: list[SourceBinding]
    ip_limit: int | None
    ip_filter: IPFilter | None


class ReleasedBinding(BaseModel):
    binding: str
