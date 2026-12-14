"""WARP 操作请求模型。"""

import base64
import ipaddress
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator

from app.common.urls import valid_host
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


def _wireguard_key(value: str) -> str:
    if len(base64.b64decode(value, validate=True)) != 32:
        raise ValueError("WireGuard 密钥长度无效")
    return value


def _interface(value: str) -> str:
    ipaddress.ip_interface(value)
    return value


WireGuardKey = Annotated[str, AfterValidator(_wireguard_key)]


class WireGuardPeer(BaseModel):
    publicKey: WireGuardKey
    endpoint: str

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        endpoint = urlsplit("//" + value)
        if (
            any(c.isspace() or c in "/?#@" for c in value)
            or not endpoint.port
            or not valid_host(endpoint.hostname or "")
        ):
            raise ValueError("WireGuard 端点无效")
        return value


class WireGuardSettings(BaseModel):
    secretKey: WireGuardKey
    address: list[Annotated[str, AfterValidator(_interface)]] = Field(min_length=1)
    reserved: list[Annotated[int, Field(ge=0, le=255)]] = Field(min_length=3, max_length=3)
    peers: list[WireGuardPeer] = Field(min_length=1, max_length=1)
    mtu: int = Field(default=1420, ge=1, le=65535)
    noKernelTun: bool = True


class WarpOutbound(BaseModel):
    tag: Literal["warp-v4", "warp-v6"]
    protocol: Literal["wireguard"]
    settings: WireGuardSettings


class WarpReport(BaseModel):
    status: Literal["registered", "unregistered"]
    device_id: str | None = Field(default=None, max_length=256)
    outbounds: list[WarpOutbound] = Field(default_factory=list, max_length=2)
