import ipaddress
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.urls import http_url
from app.schemas.certificates import normalize_domains
from app.schemas.ids import ID

SLUG = r"^[a-z0-9][a-z0-9_-]{0,63}$"
DEFAULT_FAKE_SITE_REPO_URL = "https://github.com/sokach7c/shion-fake-sites"


class FakeSiteRepoSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    repo_url: str = Field(default=DEFAULT_FAKE_SITE_REPO_URL, max_length=2048)
    ref: str = Field(default="main", pattern=r"^[A-Za-z0-9._/-]{1,120}$")

    @field_validator("repo_url")
    @classmethod
    def valid_url(cls, value):
        if value and urlsplit(http_url(value)).scheme != "https":
            raise ValueError("仓库地址必须为公开 HTTPS 地址")
        return value

    @field_validator("ref")
    @classmethod
    def valid_ref(cls, value):
        if ".." in value or value.startswith("/"):
            raise ValueError("分支或标签格式无效")
        return value


class FakeSiteRepoStatus(FakeSiteRepoSettings):
    configured: bool
    synced_at: str | None
    revision: str
    site_count: int
    syncing: bool
    last_error: str


class FakeSiteSyncCreated(BaseModel):
    syncing: bool
    task_id: str


class SiteEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: str = Field(pattern=SLUG)
    name: str = Field(min_length=1, max_length=120)
    dir: str = Field(min_length=1, max_length=1024)
    cover: str = Field(default="", max_length=1024)
    category: str = Field(default="", max_length=60)
    description: str = Field(default="", max_length=500)


class SiteManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(default=1, strict=True, ge=1, le=1)
    sites: list[SiteEntry] = Field(max_length=256)

    @model_validator(mode="after")
    def unique_ids(self):
        if len({site.id for site in self.sites}) != len(self.sites):
            raise ValueError("站点 ID 重复")
        return self


class SiteView(SiteEntry):
    has_cover: bool
    revision: str


class Operation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "configure", "start", "stop", "remove"]
    site_id: str | None = Field(default=None, pattern=SLUG)
    address: str = "127.0.0.1"
    port: int = Field(default=20667, ge=1, le=65535)

    https: bool = False
    domain: str = Field(default="", max_length=253)
    https_address: str = "0.0.0.0"
    https_port: int = Field(default=443, ge=1, le=65535)
    certificate_id: ID | None = None
    auto_update: bool = False
    expected_updated_at: str | None = None

    @model_validator(mode="after")
    def tls_valid(self):
        if self.action in {"deploy", "configure"} and self.https:
            if not self.certificate_id or not self.domain or "*" in self.domain:
                raise ValueError("开启 HTTPS 需选择证书并填写完整域名")
            self.domain = normalize_domains([self.domain])[0]
        return self

    @field_validator("address", "https_address")
    @classmethod
    def address_valid(cls, value):
        return str(ipaddress.ip_address(value))


class SiteAccess(BaseModel):
    address: str | None = None
    port: int | None = None
    https: bool = False
    domain: str = ""
    https_address: str | None = None
    https_port: int | None = None
    certificate_id: str | None = None
    auto_update: bool = False
    version_id: str | None = None
    fingerprint: str | None = None
    certificate_name: str | None = None
    expires_at: str | None = None
    untrusted: bool = False
    execution_id: str | None = None


class SiteReport(BaseModel):
    site_name: str | None = None
    status: str = "unknown"
    address: str | None = None
    port: int | None = None
    enabled: bool | None = None
    running: bool | None = None
    digest: str | None = None
    error_code: str | None = None
    access: SiteAccess = Field(default_factory=SiteAccess)
    https_running: bool | None = None
    removed: bool | None = None
    certificate_status: str | None = None
    tls_status: str | None = None
    requested_action: str | None = None
    applied_digest: str | None = None


class CertificateInstallation(BaseModel):
    status: str
    file_status: str
    error_code: str | None


class ClientSiteView(BaseModel):
    id: str
    site_id: str | None
    pending_site_id: str | None
    address: str
    port: int
    operation_id: str | None
    status: str
    result: SiteReport
    updated_at: str
    desired_access: SiteAccess
    applied_access: SiteAccess
    certificate_installation: CertificateInstallation | None
    syncing: bool
    live: SiteReport


class ClientSiteResponse(BaseModel):
    site: ClientSiteView | None
