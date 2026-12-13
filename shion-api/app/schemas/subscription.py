"""Only the selected account's serialized links leave the delivery service."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.links import SubscriptionFormat
from app.schemas.plans import AssignmentView, DirectInbound, PlanView, UsageView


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


class SubscriptionTemplateSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template: Literal["minimal", "standard", "full"] = "standard"
    node_name_template: str = Field(default="", max_length=4000)
    link_minutes: int = Field(default=30, ge=0, le=525600, strict=True)


class NodeNamePreview(BaseModel):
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


class PersonalDirectBinding(DirectInbound):
    id: str
    updated_at: str
    usage: UsageView | None


class SubscriptionOverview(SubscriptionLinks):
    plan: PlanView | None
    assignment: AssignmentView | None
    direct_bindings: list[PersonalDirectBinding] = Field(default_factory=list)
    nodes: list[OverviewNode]
    warnings: list[str]


class RotatedLink(BaseModel):
    rotated: bool


class RenewedLink(BaseModel):
    renewed: bool
