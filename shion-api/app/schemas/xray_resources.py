from pydantic import BaseModel, ConfigDict, Field

from app.schemas.ids import ID
from app.schemas.xray_editor import Editor


class ClientDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    client_id: ID
    base: int = Field(ge=0)
    editor: Editor


class ResourceChoices(BaseModel):
    model_config = ConfigDict(extra="forbid")
    configurations: list[ClientDraft] = Field(default_factory=list, max_length=2048)


class XrayResource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str
    client_id: ID | None = None
    resource_id: str
    address: str
    port: int
    label: str
    protocol: str | None = None
    networks: list[str] | None = None
    proxy_available: bool
    proxy_reason: str


class ResourceDirectory(BaseModel):
    targets: list[XrayResource]
    users: list[dict]
