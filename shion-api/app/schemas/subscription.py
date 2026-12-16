"""Only the selected account's serialized links leave the delivery service."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.links import SubscriptionFormat
from app.schemas.plans import AssignmentView, PlanView
from app.services.subscription.names import valid_affix


class SubscriptionNode(BaseModel):
    key: str
    name: str
    protocol: str
    link: str


class PersonalSubscriptionExport(BaseModel):
    nodes: list[SubscriptionNode]
    warnings: list[str]


class SubscriptionLinks(BaseModel):
    formats: list[SubscriptionFormat]
    links_expires_at: str | None
    public_url_configured: bool


class NodeNameAffixes(BaseModel):
    node_name_prefix: str = Field(default="", max_length=64)
    node_name_suffix: str = Field(default="", max_length=64)

    @field_validator("node_name_prefix", "node_name_suffix")
    @classmethod
    def validate_affix(cls, value: str) -> str:
        if not valid_affix(value):
            raise ValueError("节点名称前后缀不能包含换行或控制字符")
        return value


class SubscriptionTemplateSettings(NodeNameAffixes):
    model_config = ConfigDict(extra="forbid")
    template: Literal["minimal", "standard", "personal", "full"] = "personal"
    node_name_template: str = Field(default="", max_length=4000)
    link_minutes: int = Field(default=30, ge=0, le=525600, strict=True)


class NodeNamePreview(NodeNameAffixes):
    node_name_template: str = Field(min_length=1, max_length=4000)


class SubscriptionSettingsView(SubscriptionTemplateSettings):
    templates: list[str]
    node_name_default_template: str
    node_name_variables: dict[str, str]


class NodeNameExample(BaseModel):
    source: str
    entry: str
    names: list[str]


class NodeNamePreviewResult(BaseModel):
    examples: list[NodeNameExample]
    warnings: list[str]


class OverviewNode(BaseModel):
    key: str
    name: str
    protocol: str
    region: str
    enabled: bool
    connected: bool


class SubscriptionOverview(SubscriptionLinks):
    plan: PlanView | None
    assignment: AssignmentView | None
    nodes: list[OverviewNode]
    warnings: list[str]


class RotatedLink(BaseModel):
    rotated: bool


class RenewedLink(BaseModel):
    renewed: bool
