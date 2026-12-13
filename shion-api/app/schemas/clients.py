import re
from datetime import date
from decimal import Decimal
from ipaddress import ip_address
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.urls import http_url
from app.models.enums import BillingCycle, ClientColor, ConnectionMode, Currency
from app.schemas.records import TaskRecord


class ClientCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=120)
    domain: str | None = Field(default=None, max_length=253)
    color: ClientColor = ClientColor.SKY
    group_name: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=30)
    provider: str = Field(default="", max_length=120)
    route_info: str = Field(default="", max_length=2000)
    bandwidth_mbps: int | None = Field(default=None, gt=0, le=2**63 - 1)
    sort_order: int = Field(default=0, ge=-2147483648, le=2147483647)
    price_amount: Decimal = Field(default=Decimal(0), ge=0, le=10**12, decimal_places=2)
    price_currency: Currency = Currency.USD
    billing_cycle: BillingCycle = BillingCycle.MONTH
    purchased_on: date | None = None
    expires_at: AwareDatetime | None = None
    auto_renew: bool = False
    traffic_limit_bytes: int | None = Field(default=None, gt=0, le=2**63 - 1)
    traffic_block_percent: int = Field(default=0, ge=0, le=2147483647, strict=True)
    traffic_reset_day: int = Field(default=1, ge=1, le=31)
    # one_way：取网卡上行、下行中较大者；two_way：上下行相加（约为单向的两倍）。
    traffic_count_mode: Literal["one_way", "two_way"] = "two_way"
    enabled: bool = True
    maintenance: bool = False
    connection_mode: ConnectionMode = ConnectionMode.AUTO
    agent_address: str | None = Field(default=None, max_length=2048)
    show_ipv6: bool = True

    @field_validator("bandwidth_mbps", mode="before")
    @classmethod
    def integer_bandwidth(cls, value):
        if isinstance(value, bool):
            raise ValueError("带宽必须为正整数 Mbps")
        return value

    @field_validator("domain")
    @classmethod
    def valid_domain(cls, value):
        if not value:
            return None
        value = value.lower().removesuffix(".")
        labels = value.split(".")
        if (
            len(labels) < 2
            or labels[-1].isdigit()
            or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
        ):
            raise ValueError("域名须为完整英文域名或 Punycode，不含协议、路径、端口或通配符")
        return value

    @field_validator("tags")
    @classmethod
    def valid_tags(cls, values):
        tags = [v.strip() for v in values]
        if any(not v or len(v) > 80 for v in tags):
            raise ValueError("标签长度必须为 1–80 字符")
        return list(dict.fromkeys(tags))

    @model_validator(mode="after")
    def valid_address(self):
        if self.traffic_block_percent and self.traffic_limit_bytes is None:
            raise ValueError("启用入站阻断需要流量限额")
        if self.agent_address == "":
            self.agent_address = None
        if self.connection_mode in {"http", "pull"} and not self.agent_address:
            raise ValueError("HTTP/Pull 模式需要 Agent 地址")
        if self.agent_address:
            self.agent_address = http_url(self.agent_address, base=True, allow_empty=False)
        return self


class ClientUpdate(ClientCreate):
    """完整资产编辑，机器和凭据字段不在白名单。"""


class ClientFlags(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_favorite: bool | None = Field(default=None, strict=True)
    enabled: bool | None = None
    maintenance: bool | None = None
    auto_renew: bool | None = None


class MachineInfo(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    hostname: str | None = Field(default=None, max_length=255)
    os_name: str | None = Field(default=None, max_length=255)
    kernel_version: str | None = Field(default=None, max_length=255)
    arch: str | None = Field(default=None, max_length=64)
    cpu_model: str | None = Field(default=None, max_length=255)
    cpu_cores: int | None = Field(default=None, gt=0, le=2147483647)
    memory_total_bytes: int | None = Field(default=None, ge=0, le=2**63 - 1)
    disk_total_bytes: int | None = Field(default=None, ge=0, le=2**63 - 1)
    ipv4: str | None = None
    ipv6: str | None = None
    agent_version: str | None = Field(default=None, max_length=64)

    @field_validator("ipv4", "ipv6")
    @classmethod
    def valid_ip(cls, value, info):
        if not value:
            return None
        address = ip_address(value)
        if address.version != (4 if info.field_name == "ipv4" else 6):
            raise ValueError("IP 地址类型错误")
        return str(address)


class AgentUpgradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(pattern=r"^v?\d+\.\d+\.\d+$", max_length=64)


class LogAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["clear", "remove"]
    name: str = Field(default="", max_length=255, pattern=r"^[^/\\]*$")


class MasterProbe(BaseModel):
    model_config = ConfigDict(extra="forbid")
    challenge: str = Field(pattern=r"^[a-f0-9]{64}$")
    target_digest: str = Field(pattern=r"^[a-f0-9]{64}$")


class TokenConflictInfo(BaseModel):
    reason: Literal["machine_mismatch", "live_session"]
    detected_at: str
    incoming_ip: str
    existing_ip: str
    incoming_machine_id: str = ""
    incoming_hostname: str = ""
    incoming_os: str = ""
    count: int


class MachineBindingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    machine_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class ClientRecord(BaseModel):
    token_conflict: TokenConflictInfo | None = None
    id: str
    name: str
    domain: str | None
    is_favorite: bool
    color: ClientColor
    group_name: str
    notes: str
    tags: list[str]
    provider: str
    route_info: str
    bandwidth_mbps: str | None
    sort_order: int
    price_amount: str
    price_currency: Currency
    billing_cycle: BillingCycle
    purchased_on: str | None
    expires_at: str | None
    auto_renew: bool
    traffic_limit_bytes: str | None
    traffic_block_percent: int
    traffic_reset_day: int
    traffic_count_mode: Literal["one_way", "two_way"]
    enabled: bool
    maintenance: bool
    connection_mode: ConnectionMode
    agent_address: str | None
    show_ipv6: bool
    hostname: str | None
    os_name: str | None
    kernel_version: str | None
    arch: str | None
    cpu_model: str | None
    cpu_cores: int | None
    memory_total_bytes: str | None
    disk_total_bytes: str | None
    ipv4: str | None
    ipv6: str | None
    country: str | None
    city: str | None
    latitude: float | None
    longitude: float | None
    agent_version: str | None
    bound_machine_id: str | None = None
    first_seen_at: str | None
    last_seen_at: str | None
    info_updated_at: str | None
    created_at: str
    updated_at: str
    online: bool
    status: Literal["disabled", "maintenance", "online", "offline", "pending"]


class UninstallationCommand(BaseModel):
    command: str


class InstallationCommand(UninstallationCommand):
    script_url: str


class AgentUpgradeInfo(BaseModel):
    current: str | None
    latest: str | None
    available: bool
    online: bool
    operation: TaskRecord | None


class MasterMigrationResult(BaseModel):
    message: str = ""
    confirmed: bool | None = None
    error_code: str | None = None


class MasterMigrationStatus(BaseModel):
    target: str
    can_migrate: bool
    task_id: str | None
    status: str
    result: MasterMigrationResult
    manual_command: str


class AgentLogs(BaseModel):
    file: str
    service: str
    logs: str
    enabled: bool
    truncated: bool
    message: str


class AgentLogFile(BaseModel):
    name: str
    size: int
    modified: str
    active: bool


class AgentLogFiles(BaseModel):
    files: list[AgentLogFile]
    total_size: int
    dir: str


class AgentLogCleanup(BaseModel):
    removed: int | None = None
    freed: int | None = None
    failed: int | None = None
