"""WARP 操作请求模型。"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from app.schemas.ids import ID
from app.schemas.xray_editor import Editor, Outbound


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base: int = Field(ge=0, le=2147483646)
    editor: Editor
    outbound_template: Outbound


class Operation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["register", "refresh", "license", "unregister"]
    license: str = Field(default="", max_length=512)
    terms_accepted: bool = False

    @model_validator(mode="after")
    def check(self):
        if self.action == "register" and not self.terms_accepted:
            raise ValueError("注册需要接受 Cloudflare 服务条款")
        if self.action == "license" and not self.license.strip():
            raise ValueError("请输入 WARP+ 许可证")
        return self


class Reconcile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: ID | None = None


class OperationResult(BaseModel):
    account_status: str | None = None
    draft: str | None = None
    version: int | None = None
    message: str | None = None
    error: str | None = None


class OperationView(BaseModel):
    id: str
    action: str
    status: str
    result: OperationResult
    updated_at: str


class WarpView(BaseModel):
    status: str
    device_id: str | None = None
    addr_v4: str | None = None
    addr_v6: str | None = None
    license_active: bool = False
    revision: str
    reported_at: str | None = None
    operations: list[OperationView]


class DraftResponse(BaseModel):
    base: int
    editor: dict[str, JsonValue]
