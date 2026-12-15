"""系统设置页的专用接口模型，不开放任意 settings 键写入。"""

from ipaddress import ip_address
from typing import Literal
from urllib.parse import urlsplit

import idna
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.urls import http_url
from app.schemas.ids import ID

CDN_PRESETS: tuple[dict[str, str], ...] = (
    {"id": "gh-proxy-org", "label": "gh-proxy.org", "prefix": "https://gh-proxy.org/"},
    {"id": "ghfast", "label": "ghfast.top", "prefix": "https://ghfast.top/"},
    {"id": "v4-gh-proxy-org", "label": "v4.gh-proxy.org", "prefix": "https://v4.gh-proxy.org/"},
    {"id": "v6-gh-proxy-org", "label": "v6.gh-proxy.org", "prefix": "https://v6.gh-proxy.org/"},
    {"id": "cdn-gh-proxy-org", "label": "cdn.gh-proxy.org", "prefix": "https://cdn.gh-proxy.org/"},
)
DEFAULT_CDN_PREFIX = CDN_PRESETS[0]["prefix"]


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


class CdnPreset(StrictModel):
    id: str
    label: str
    prefix: str


class CdnSettings(StrictModel):
    enabled: bool = Field(default=False, strict=True)
    base_url: str = Field(default=DEFAULT_CDN_PREFIX, max_length=2048)

    @field_validator("base_url")
    @classmethod
    def valid_base_url(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            return ""
        normalized = http_url(cleaned)
        parts = urlsplit(normalized)
        if parts.scheme != "https":
            raise ValueError("CDN 加速地址必须为 HTTPS 链接")
        if parts.query or parts.fragment:
            raise ValueError("CDN 加速地址不能包含查询参数或锚点")
        return normalized.rstrip("/") + "/"

    @model_validator(mode="after")
    def require_base_url_when_enabled(self):
        if self.enabled and not self.base_url:
            raise ValueError("开启 CDN 加速时必须填写加速地址前缀")
        return self


class CdnSettingsView(CdnSettings):
    presets: list[CdnPreset]


class GeoSettings(StrictModel):
    geo_auto_sync: bool = Field(default=False, strict=True)
    geo_sync_hours: int = Field(default=24, ge=1, le=8760, strict=True)


class AgentUpdateSettings(StrictModel):
    interval_minutes: int = Field(default=30, ge=1, le=1440, strict=True)


def normalize_public_origin(value: str) -> str:
    cleaned = http_url(value, base=True)
    if not cleaned:
        return ""
    parsed = urlsplit(cleaned)
    if parsed.path or "?" in cleaned or "#" in cleaned or "\\" in cleaned:
        raise ValueError("公共地址不能包含路径、查询参数或片段")
    host = parsed.hostname or ""
    try:
        address = ip_address(host)
    except ValueError:
        try:
            host = idna.encode(host, uts46=True).decode().rstrip(".")
        except idna.IDNAError:
            raise ValueError("公共地址域名无效") from None
    else:
        host = f"[{address}]" if address.version == 6 else str(address)
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{host}{port}"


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
        return normalize_public_origin(value)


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
    # probe: derived from the configured network probe province; default: unconfigured, pinned to Shanghai.
    source: Literal["probe", "default"] = "default"
    province: str | None = None
    province_name: str = ""
    country: str
    city: str
    latitude: float
    longitude: float
