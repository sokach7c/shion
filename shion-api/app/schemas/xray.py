"""Xray 配置版本与监控操作请求模型。"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from app.schemas.xray_editor import Editor


class Save(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base: int = Field(ge=0, le=2147483646)
    editor: Editor
    description: str = Field(default="保存配置", max_length=500)


class Publish(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1, le=2147483647)
    expected: str = Field(pattern=r"^(0|[1-9][0-9]{0,18})$")
    retry: bool = False


class XrayDiagnosis(BaseModel):
    task_id: str = ""
    cancelable: bool = False
    model_config = ConfigDict(extra="forbid")
    category: Literal["offline", "maintenance", "geodata", "authorization", "config", "runtime", "timeout", "unknown"]
    stage: str = ""
    code: str = ""
    title: str
    detail: str
    hint: str = ""
    action: Literal[
        "retry_publish", "force_sync", "open_geodata", "open_tasks", "edit_inbounds", "open_certs", "none"
    ] = "none"


class XrayVersionState(BaseModel):
    diagnosis: XrayDiagnosis | None = None
    model_config = ConfigDict(extra="forbid")
    geodata_ready: bool
    geodata_required: dict[str, list[str]]
    publication_stage: str
    publication_issue: str
    confirmation_overdue: bool
    current_config: dict | None
    target_config: dict | None
    running_version: int
    cached_version: int
    latest: int
    editor: dict | None
    publication: dict | None
    runtime: dict | None
    online: bool
    busy: bool
    retryable: bool
    error_code: str = ""


class VersionRecord(BaseModel):
    version: int
    actor: str | None
    description: str
    restored_from: int | None
    created_at: str


class VersionDetail(BaseModel):
    version: int
    editor: dict[str, JsonValue]
    config: dict[str, JsonValue]


class ValidationResult(BaseModel):
    ok: bool
    error: str


class PublicationRecord(BaseModel):
    id: str
    client_id: str
    version: int
    status: str
    log_id: str | None
    report: dict[str, JsonValue]
    created_at: str
    updated_at: str


class ResourceUsageItem(BaseModel):
    client_id: str
    name: str
    stage: str


class ResourceUsage(BaseModel):
    resources: list[ResourceUsageItem]
    plans: list[dict[str, JsonValue]]
