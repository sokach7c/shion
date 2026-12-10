from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.ids import ID


class ToolFactView(BaseModel):
    label: str
    value: str


class ToolStructuredResult(BaseModel):
    summary: str = ""
    tone: Literal["ok", "warn", "error", "muted"] = "muted"
    facts: list[ToolFactView] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)
    meta: dict[str, Any] = Field(default_factory=dict)


class ToolParamOptionView(BaseModel):
    value: str
    label: str


class ToolParamView(BaseModel):
    key: str
    label: str
    type: Literal["enum", "string", "int", "bool"]
    default: str | int | bool | None = None
    description: str = ""
    placeholder: str = ""
    required: bool = True
    pattern: str | None = None
    min_value: int | None = None
    max_value: int | None = None
    options: list[ToolParamOptionView] = Field(default_factory=list)


class ToolActionView(BaseModel):
    id: str
    label: str
    interpreter: Literal["sh", "bash"]
    variant: Literal["primary", "outline", "destructive"]
    confirm: str | None = None
    script_sha256: str
    script_preview: str
    params: list[ToolParamView] = Field(default_factory=list)


class ToolDefinitionView(BaseModel):
    id: str
    name: str
    category: Literal["network", "system", "diagnostics"]
    category_label: str
    description: str
    mode: Literal["stateful", "oneshot"]
    risk: Literal["read_only", "normal", "destructive"]
    exclusive: bool
    timeout_seconds: int
    os: list[Literal["linux"]]
    has_inspect: bool
    inspect_script_preview: str = ""
    actions: list[ToolActionView]


class ToolCatalogResponse(BaseModel):
    items: list[ToolDefinitionView]


class ToolInspectResponse(BaseModel):
    online: bool
    supported_by_agent: bool
    tool_id: str
    status: str
    exit_code: int | None = None
    output: str = ""
    truncated: bool = False
    duration_ms: int = 0
    result: ToolStructuredResult | None = None
    error: str = ""
    error_code: str = ""


class ToolRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)


class ToolExecutionView(BaseModel):
    id: ID
    client_id: ID
    tool_id: str
    action: str
    status: Literal["running", "succeeded", "failed", "timed_out", "cancelled", "unknown"]
    actor: str = ""
    script_sha256: str
    params: dict[str, Any] = Field(default_factory=dict)
    exit_code: int | None = None
    duration_ms: int = 0
    output: str = ""
    next_offset: int = 0
    truncated: bool = False
    result: ToolStructuredResult | None = None
    error_message: str = ""
    created_at: str
    finished_at: str | None = None


class ToolExecutionListResponse(BaseModel):
    items: list[ToolExecutionView]
