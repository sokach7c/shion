"""系统设置页的专用接口模型，不开放任意 settings 键写入。"""

from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.urls import http_url
from app.schemas.ids import ID


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TurnstileConfig(StrictModel):
    enabled: bool = False
    site_key: str = Field(default="", max_length=256)
    secret_key: str = Field(default="", max_length=256, repr=False)

    @model_validator(mode="after")
    def validate_keys(self) -> "TurnstileConfig":
        self.site_key = self.site_key.strip()
        self.secret_key = self.secret_key.strip()
        if self.enabled and (not self.site_key or not self.secret_key):
            raise ValueError("开启 Turnstile 必须配置 site_key 和 secret_key")
        return self


class TurnstileUpdate(StrictModel):
    enabled: bool = Field(strict=True)
    site_key: str = Field(max_length=256)
    secret_key: str | None = Field(default=None, max_length=256, repr=False)
    revision: ID


class SecuritySettings(StrictModel):
    login_enabled: bool = Field(default=True, strict=True)
    login_ip_failures: int = Field(default=30, ge=1, le=1000, strict=True)
    login_pair_failures: int = Field(default=5, ge=1, le=1000, strict=True)
    login_account_failures: int = Field(default=10, ge=1, le=1000, strict=True)
    external_enabled: bool = Field(default=True, strict=True)
    external_ip_requests: int = Field(default=120, ge=1, le=10000, strict=True)
    external_link_requests: int = Field(default=60, ge=1, le=10000, strict=True)


class GeoSettings(StrictModel):
    geoip_url: str = Field(
        default="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat", max_length=4096
    )
    geosite_url: str = Field(
        default="https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat", max_length=4096
    )
    geoip_city_url: str = Field(
        default="https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-City.mmdb", max_length=4096
    )
    geo_auto_sync: bool = Field(default=False, strict=True)
    geo_sync_hours: int = Field(default=24, ge=1, le=8760, strict=True)
    _urls = field_validator("geoip_url", "geosite_url", "geoip_city_url")(http_url)

    @model_validator(mode="after")
    def source_required(self):
        if self.geo_auto_sync and not (self.geoip_url or self.geosite_url or self.geoip_city_url):
            raise ValueError("开启自动同步需要至少一个下载地址")
        return self


class AgentUpdateSettings(StrictModel):
    interval_minutes: int = Field(default=30, ge=1, le=1440, strict=True)


class AccessSettings(StrictModel):
    https_enabled: bool = False
    certificate_id: ID | None = None
    public_url: str = Field(default="", max_length=2048)
    revision: str = ""

    subscription_enabled: bool = False
    subscription_url: str = Field(default="", max_length=2048)
    subscription_certificate_id: ID | None = None

    @field_validator("public_url", "subscription_url")
    @classmethod
    def valid_url(cls, value):
        value = http_url(value, base=True)
        if value and (urlsplit(value).path or "?" in value or "#" in value or "\\" in value):
            raise ValueError("公共地址不能包含路径、查询参数或片段")
        return value


class TurnstileSettings(StrictModel):
    enabled: bool
    site_key: str
    secret_configured: bool
    revision: str


class TurnstileSaved(TurnstileSettings):
    sessions_revoked: bool


class AccessState(StrictModel):
    subscription_enabled: bool = False
    subscription_url: str = Field(default="", max_length=2048)
    subscription_certificate_id: ID | None = None
    public_url: str
    https_enabled: bool
    certificate_id: str | None
    revision: str
    status: str
    operation_id: str | None
    error: str
    target_url: str
    port: int
    route_prefix: str = ""
    # 独立订阅域名的隔离风险提示（证书互相覆盖、同主域、明文传输）
    warnings: list[str] = []


class AgentReleaseStatus(StrictModel):
    interval_minutes: int
    latest_version: str | None
    published_at: str | None
    checked_at: str | None
    last_success_at: str | None
    next_check_at: str | None
    status: str
    checking: bool
    error: str


class GeoFile(StrictModel):
    kind: str
    configured: bool
    categories: list[str]
    updated_at: str | None
    error: str


class GeoCatalogue(StrictModel):
    syncing: bool
    files: list[GeoFile]


class GeoSyncCreated(StrictModel):
    syncing: bool
    task_id: str


class GeoLocation(StrictModel):
    ip: str
    # request: the request's own public address; egress: the controller's public egress address,
    # used when the request came from the controller's own network (loopback / LAN / dev proxy).
    source: Literal["request", "egress"] = "request"
    country: str
    city: str
    latitude: float | None
    longitude: float | None
    error: str
