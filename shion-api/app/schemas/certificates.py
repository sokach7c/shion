from pathlib import PurePosixPath
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.enums import DnsProvider, ReloadMode
from app.schemas.ids import ID, canonical_id


def normalize_domains(values):
    result = []
    for value in values:
        value = value.strip().lower().rstrip(".")
        wildcard = value.startswith("*.")
        name = (value[2:] if wildcard else value).encode("idna").decode("ascii")
        labels = name.split(".")
        if (
            len(name) > 253
            or len(labels) < 2
            or labels[-1].isdigit()
            or any(
                not label
                or len(label) > 63
                or label.startswith("-")
                or label.endswith("-")
                or any(not c.isascii() or not (c.isalnum() or c == "-") for c in label)
                for label in labels
            )
        ):
            raise ValueError("域名格式无效")
        domain = ("*." if wildcard else "") + name
        if domain not in result:
            result.append(domain)
    if not result:
        raise ValueError("至少填写一个域名")
    return result


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Acme(Model):
    name: str = Field(min_length=1, max_length=120)
    domains: list[str] = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=254)
    dns_provider_id: ID
    staging: bool = False
    auto_renew: bool = True
    propagation_seconds: int = Field(default=60, ge=30, le=600)
    renew_before_days: int = Field(default=30, ge=1, le=60)
    _domains = field_validator("domains")(normalize_domains)

    @field_validator("email")
    @classmethod
    def email_valid(cls, value):
        if value.count("@") != 1 or any(c.isspace() for c in value) or "." not in value.split("@")[-1]:
            raise ValueError("邮箱无效")
        return value


class CreateAcme(Acme):
    terms_accepted: Literal[True]
    issue_now: bool = True


class Manual(Model):
    name: str = Field(min_length=1, max_length=120)
    domains: list[str] = Field(default_factory=list, max_length=100)
    fullchain: str = Field(min_length=1, max_length=512 * 1024)
    privateKey: str = Field(min_length=1, max_length=128 * 1024)


class Material(Model):
    fullchain: str = Field(min_length=1, max_length=512 * 1024)
    privateKey: str = Field(min_length=1, max_length=128 * 1024)


DNS_PROVIDER_FIELDS = {
    "cloudflare": ("token",),
    "alidns": ("access_key_id", "access_key_secret"),
    "tencentcloud": ("secret_id", "secret_key"),
    "dnspod": ("api_id", "api_token"),
}


class Provider(Model):
    name: str = Field(min_length=1, max_length=120)
    type: DnsProvider | None = None
    token: str = Field(default="", max_length=512)
    access_key_id: str = Field(default="", max_length=256)
    access_key_secret: str = Field(default="", max_length=256)
    secret_id: str = Field(default="", max_length=256)
    secret_key: str = Field(default="", max_length=256)
    api_id: str = Field(default="", max_length=256)
    api_token: str = Field(default="", max_length=512)

    @field_validator("token", "access_key_id", "access_key_secret", "secret_id", "secret_key", "api_id", "api_token")
    @classmethod
    def credential_chars(cls, value):
        if value and any(ord(c) < 32 for c in value):
            raise ValueError("凭据不能包含控制字符")
        return value

    def credential_fields(self) -> dict[str, str]:
        return {
            key: getattr(self, key).strip()
            for fields in DNS_PROVIDER_FIELDS.values()
            for key in fields
            if getattr(self, key).strip()
        }

    @model_validator(mode="after")
    def credentials_valid(self):
        if self.token and any(not char.isascii() or not (char.isalnum() or char in "-_") for char in self.token):
            raise ValueError("Cloudflare Token 格式无效")
        # 创建时 type 必填且字段齐全；更新时由服务层结合是否换密再校验。
        if self.type is None:
            return self
        fields = DNS_PROVIDER_FIELDS[self.type]
        provided = [key for key in fields if getattr(self, key).strip()]
        if provided and len(provided) != len(fields):
            raise ValueError("请完整填写该 DNS 厂商所需凭据")
        return self


class Deployment(Model):
    id: ID | None = None
    type: Literal["agent"]
    cert_path: str = Field(default="", max_length=1024)
    private_key_path: str = Field(default="", max_length=1024)
    client_id: ID
    reload: ReloadMode = ReloadMode.NONE
    command: str = Field(default="", max_length=16384)
    clear_command: bool = False
    command_timeout: int = Field(default=60, ge=1, le=300)

    @field_validator("command")
    @classmethod
    def command_valid(cls, value):
        if "\x00" in value:
            raise ValueError("命令不能包含 NUL")
        return value

    expected_revision: ID | None = None

    @field_validator("cert_path", "private_key_path")
    @classmethod
    def path_valid(cls, value):
        if not value:
            return value
        path = PurePosixPath(value)
        if not path.is_absolute() or str(path) == "/" or ".." in path.parts or any(ord(c) < 32 for c in value):
            raise ValueError("部署路径必须为绝对文件路径")
        return str(path)

    @model_validator(mode="after")
    def target_valid(self):
        if self.cert_path and self.cert_path == self.private_key_path:
            raise ValueError("证书和私钥路径不能相同")
        return self


class Deployments(Model):
    deployments: list[Deployment] = Field(max_length=20)
    auto_deploy: bool

    @model_validator(mode="after")
    def unique(self):
        if len({t.id for t in self.deployments if t.id}) != sum(t.id is not None for t in self.deployments):
            raise ValueError("部署目标 ID 重复")
        paths = set()
        for target in self.deployments:
            identity = ("agent", target.client_id)
            for path in (target.cert_path, target.private_key_path):
                if not path:
                    continue
                key = (*identity, path)
                if key in paths:
                    raise ValueError("同一部署主机的目标文件路径不能重复")
                paths.add(key)
        return self


class Flags(Model):
    auto_renew: bool | None = None
    auto_deploy: bool | None = None


class DeployRequest(Model):
    target_ids: list[ID] | None = Field(default=None, max_length=20)


def deployment_paths(certificate_id: str, cert_path: str = "", private_key_path: str = ""):

    certificate_id = canonical_id(certificate_id)
    base = f"/etc/shion-agent/certs/{certificate_id}"
    certificate = cert_path or f"{base}/fullchain.pem"
    key = private_key_path or f"{base}/privkey.pem"
    if certificate == key:
        raise ValueError("证书和私钥路径不能相同")
    return certificate, key


def normalize_local_domains(values):
    import ipaddress

    result = []
    for value in values:
        name = value.strip().lower().rstrip(".")
        try:
            ipaddress.ip_address(name)
        except ValueError:
            pass
        else:
            raise ValueError("IP 地址请填写到 IP 列表")
        wildcard = name.startswith("*.")
        host = (name[2:] if wildcard else name).encode("idna").decode("ascii")
        labels = host.split(".")
        if (
            not host
            or len(host) > 253
            or (wildcard and len(labels) < 2)
            or any(
                not x
                or len(x) > 63
                or x.startswith("-")
                or x.endswith("-")
                or any(not c.isascii() or not (c.isalnum() or c == "-") for c in x)
                for x in labels
            )
        ):
            raise ValueError("域名或主机名无效")
        name = ("*." if wildcard else "") + host
        if name not in result:
            result.append(name)
    return result


class SelfSigned(Model):
    name: str = Field(min_length=1, max_length=120)
    domains: list[str] = Field(default_factory=list, max_length=100)
    ip_addresses: list[str] = Field(default_factory=list, max_length=100)
    validity_days: int = Field(default=365, ge=7, le=3650)
    auto_renew: bool = False
    renew_before_days: int = Field(default=30, ge=1, le=60)
    _domains = field_validator("domains")(normalize_local_domains)

    @field_validator("ip_addresses")
    @classmethod
    def addresses(cls, values):
        import ipaddress

        if any("%" in v for v in values):
            raise ValueError("IP 不允许 zone ID")
        return list(dict.fromkeys(str(ipaddress.ip_address(v.strip())) for v in values))

    @model_validator(mode="after")
    def limits(self):
        if not 1 <= len(self.domains) + len(self.ip_addresses) <= 100:
            raise ValueError("DNS 名称与 IP 合计需要 1–100 个")
        if "renew_before_days" not in self.model_fields_set:
            self.renew_before_days = min(30, self.validity_days - 1)
        if self.renew_before_days >= self.validity_days:
            raise ValueError("提前续期天数必须小于有效期")
        return self


class CreateSelfSigned(SelfSigned):
    issue_now: bool = True


class CertificateCreated(BaseModel):
    id: str
    task_id: str | None = None
    website_task_id: str | None = None
    deployment: str | None = None
    website_deployment: str | None = None


class ExecutionView(BaseModel):
    id: str
    version_id: str
    target_revision: str
    status: str
    file_status: str
    reload_status: str
    command_status: str
    exit_code: int | None = None
    duration_ms: int | None = None
    error_code: str | None = None
    updated_at: str


class ExecutionHistoryItem(ExecutionView):
    client_id: str
    target_id: str


class ExecutionHistory(BaseModel):
    items: list[ExecutionHistoryItem]
    has_more: bool


class DeploymentView(BaseModel):
    id: str
    type: Literal["agent"]
    client_id: str
    cert_path: str
    private_key_path: str
    reload: ReloadMode
    command: str
    command_configured: bool
    command_timeout: int
    expected_revision: str
    last_status: str | None
    last_deployed_at: str | None
    last_error: str | None
    execution: ExecutionView | None


class ProviderView(BaseModel):
    id: str
    name: str
    type: DnsProvider
    token_configured: bool
    token_hint: str
    created_at: str


class CertificateView(BaseModel):
    id: str
    name: str
    source: Literal["acme", "manual", "self_signed"]
    domains: list[str]
    ip_addresses: list[str]
    validity_days: int | None
    email: str
    dns_provider_id: str | None
    staging: bool
    auto_renew: bool
    auto_deploy: bool
    propagation_seconds: int
    renew_before_days: int
    deployments: list[DeploymentView]
    status: Literal["pending", "issuing", "valid", "expired", "error"]
    operation: str | None
    needs_reissue: bool
    version_staging: bool
    issuer: str | None
    issued_at: str | None
    expires_at: str | None
    last_attempt_at: str | None
    error: str | None
    created_at: str
    updated_at: str


class CertificateEvent(BaseModel):
    id: str
    certId: str
    at: int
    title: str
    detail: str | None = None
    tone: Literal["ok", "warn", "error", "info"]


class CertificateList(BaseModel):
    certs: list[CertificateView]
    providers: list[ProviderView]
    events: list[CertificateEvent]
