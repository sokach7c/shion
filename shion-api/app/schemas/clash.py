from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.links import SubscriptionFormat
from app.schemas.system_settings import DEFAULT_CDN_PREFIX, CdnPreset, CdnSettings

MAX_CONTENT_LENGTH = 10 * 1024 * 1024


class ParsePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str = Field(max_length=MAX_CONTENT_LENGTH)


class SourceImportPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(min_length=1, max_length=8192)
    userinfoUrl: str | None = Field(default=None, max_length=8192)
    userinfoUserAgent: str | None = Field(default=None, max_length=512)
    # 经指定节点（Agent）以固定 mihomo UA 拉取；为空时由主控直连。
    fetchClientId: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,18}$")


class ResetLinkPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=1, max_length=256)


class DetectPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(min_length=1, max_length=8192)


class EditorInboundSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keys: list[str] = Field(min_length=1)


# Configuration and nodes retain Mihomo extension fields; response envelopes are explicit.


class EditorPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: dict[str, Any] = Field(default_factory=dict)
    nodes: list[dict[str, Any]] = Field(default_factory=list)
    sourceIds: list[str] | None = None


class ApplyTemplatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: dict[str, Any] = Field(default_factory=dict)
    templateId: str = Field(min_length=1)


class NamedPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("name", check_fields=False)
    @classmethod
    def clean_name(cls, value: str | None) -> str:
        if value is None or not value.strip():
            raise ValueError("名称不能为空")
        return value.strip()

    @field_validator("*", mode="before")
    @classmethod
    def reject_null(cls, value: Any, info):
        if value is None and info.field_name != "autoUpdateInterval":
            raise ValueError("字段不能为 null")
        return value


class TemplatePayload(NamedPayload):
    name: str | None = Field(default=None, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    config: dict[str, Any] | None = None
    fromConfig: dict[str, Any] | None = None


class SubscriptionCdnSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = Field(default=False, strict=True)
    baseUrl: str = Field(default=DEFAULT_CDN_PREFIX, max_length=2048)
    directDownload: bool = Field(default=False, strict=True)

    @field_validator("baseUrl")
    @classmethod
    def valid_base_url(cls, value: str) -> str:
        return CdnSettings.valid_base_url(value)

    @model_validator(mode="after")
    def require_base_url_when_enabled(self):
        if self.enabled and not self.baseUrl:
            raise ValueError("开启 CDN 加速时必须填写加速地址前缀")
        return self


class SubscriptionPayload(NamedPayload):
    name: str | None = Field(default=None, max_length=100)
    urls: list[Annotated[str, Field(max_length=32768)]] | None = Field(default=None, max_length=32)
    nodes: list[dict[str, Any]] | None = None
    config: dict[str, Any] | None = None
    subscriptionInfo: dict[str, Any] | None = None
    autoUpdateInterval: int | None = Field(default=None, ge=360, le=31536000)
    smartNodeMatchingEnabled: bool | None = None
    cdn: SubscriptionCdnSettings | None = None


class TemplateUpdatePayload(TemplatePayload):
    expectedVersion: int = Field(ge=1, strict=True)


class SubscriptionUpdatePayload(SubscriptionPayload):
    expectedVersion: int = Field(ge=1, strict=True)


class ParseResult(BaseModel):
    nodes: list[dict[str, Any]]
    errors: list[str]
    totalParsed: int
    totalFailed: int


class SourceImportResult(BaseModel):
    headers: dict[str, str]
    parseResult: ParseResult


class EditorInbound(BaseModel):
    key: str
    name: str
    host: str
    protocols: list[str]


class EditorInbounds(BaseModel):
    items: list[EditorInbound]
    warnings: list[str]


class ExportedInbounds(BaseModel):
    keys: list[str]
    content: str


class FailedSource(BaseModel):
    id: str
    type: str
    content: str | None = None
    errorMessage: str
    errorCategory: str | None = None
    httpStatus: int | None = None
    publicReason: str | None = None


class SubscriptionInfo(BaseModel):
    upload: int | float | None = None
    download: int | float | None = None
    total: int | float | None = None
    expire: int | None = None
    profileWebPageUrl: str | None = None
    planName: str | None = None


class EditorImportResult(BaseModel):
    nodes: list[dict[str, Any]]
    config: dict[str, Any]
    renameMap: dict[str, str]
    subscriptionInfo: SubscriptionInfo
    failedSources: list[FailedSource]
    refreshedSourceCount: int
    failedSourceCount: int


class PreviewGroup(BaseModel):
    name: str
    type: str
    proxies: list[str]
    use: list[str]
    filter: str | None = None
    excludeFilter: str | None = None
    dialerProxy: str | None = None
    hidden: bool


class PreviewStats(BaseModel):
    rawNodeCount: int
    excludedNodeCount: int
    effectiveNodeCount: int
    providerCount: int
    groupCount: int | None = None
    ruleCount: int | None = None


class PreviewListener(BaseModel):
    name: str
    port: int
    proxy: str | None = None


class PreviewResult(BaseModel):
    yaml: str
    error: str | None
    groups: list[PreviewGroup]
    rules: list[str]
    ruleProviders: list[str]
    listeners: list[PreviewListener] = Field(default_factory=list)
    infoNodes: list[str] = Field(default_factory=list)
    excludedNodes: list[str]
    stats: PreviewStats


class ListenerPort(BaseModel):
    port: int
    label: str


class RuleEntry(BaseModel):
    key: str
    text: str
    kind: str
    sourceLabel: str
    summary: str
    target: str
    noResolve: bool
    editable: bool
    enabled: bool


class RuleEntries(BaseModel):
    entries: list[RuleEntry]
    match: RuleEntry


class ApplyTemplateResult(BaseModel):
    config: dict[str, Any]
    appliedTemplateId: str


class TemplateConfig(BaseModel):
    model_config = ConfigDict(extra="allow")
    schema_: str = Field(alias="schema")
    template: Literal["minimal", "standard", "personal", "full"]
    enabledProxyGroups: list[str]
    hiddenProxyGroups: list[str]
    customProxyGroups: list[dict[str, Any]]
    customRuleSets: list[dict[str, Any]]
    customRules: list[dict[str, Any]]
    dialerProxyGroups: list[dict[str, Any]]
    dnsYaml: str
    testUrl: str
    testInterval: int


class TemplateSummary(BaseModel):
    version: int
    id: str
    name: str
    description: str
    builtin: bool
    proxyGroupCount: int | None
    ruleCount: int | None
    createdAt: str | None
    updatedAt: str | None


class TemplateDetail(TemplateSummary):
    config: TemplateConfig


class AutoUpdateState(BaseModel):
    externalFailureCount: int
    lastFailedAt: str | None
    lastAttemptedAt: str | None
    nodeQuotaFailureCount: int
    lastNodeQuotaExceededAt: str | None
    lastNodeQuotaActual: int | None
    lastNodeQuotaLimit: int | None
    disabledAt: str | None
    disabledReason: str | None
    disabledPreviousInterval: int | None


class SubscriptionSummary(BaseModel):
    version: int
    id: str
    name: str
    token: str
    path: str
    subscriptionUrl: str
    formats: list[SubscriptionFormat] = Field(default_factory=list)
    nodeCount: int
    sourceCount: int
    autoUpdateInterval: int | None
    smartNodeMatchingEnabled: bool
    cdn: SubscriptionCdnSettings = Field(default_factory=SubscriptionCdnSettings)
    subscriptionInfo: SubscriptionInfo
    cacheExpiresAt: str | None
    lastAccessedAt: str | None
    lastUpdatedAt: str | None
    createdAt: str
    updatedAt: str
    autoUpdateState: AutoUpdateState
    refreshing: bool


class SubscriptionDetail(SubscriptionSummary):
    urls: list[str]
    nodes: list[dict[str, Any]]
    config: dict[str, Any]


class RefreshResult(BaseModel):
    subscriptionId: str
    nodeCount: int
    failedSources: list[FailedSource]
    refreshableSourceCount: int
    refreshedSourceCount: int
    failedSourceCount: int
    updatedAt: str


class ResetLinkResult(BaseModel):
    id: str
    token: str
    path: str
    subscriptionUrl: str
    formats: list[SubscriptionFormat] = Field(default_factory=list)


class RuleSearchItem(BaseModel):
    id: str
    name: str
    nameZh: str
    category: str
    behavior: Literal["domain", "ipcidr", "classical"]
    format: Literal["mrs"]
    url: str


class RuleSearchResult(BaseModel):
    items: list[RuleSearchItem]
    keyword: str
    page: int
    size: int
    totalMatched: int
    totalRules: int
    source: Literal["remote", "stale"]


class DetectedRule(BaseModel):
    name: str
    path: str
    format: Literal["mrs", "yaml", "text"]
    behavior: Literal["domain", "ipcidr", "classical"]


class ClashMeta(BaseModel):
    modules: list[dict[str, Any]]
    customRuleTypes: dict[str, dict[str, Any]]
    templates: list[dict[str, Any]]
    templateRuleEdits: dict[str, dict[str, dict[str, bool]]]
    templateDefaults: dict[str, list[str]]
    defaults: dict[str, Any]
    templateSchema: str
    ruleCategories: dict[str, dict[str, Any]]
    curatedRules: list[dict[str, Any]]
    regions: list[dict[str, str]]
    cdnPresets: list[CdnPreset]


class SourceSecuritySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allowUnsafeSubscriptionSources: bool = False
