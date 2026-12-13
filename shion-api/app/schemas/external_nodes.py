import json

from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator

from app.schemas.ids import ID


class Proxy(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=256)
    type: str = Field(min_length=1, max_length=64)
    server: str = Field(min_length=1, max_length=253)
    port: int = Field(ge=1, le=65535, strict=True)

    @model_validator(mode="after")
    def bounded_options(self):
        for key, value in (self.model_extra or {}).items():
            limit = 16384 if key in {"ws-opts", "grpc-opts", "reality-opts"} else 4096
            if len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode()) > limit:
                raise ValueError("节点凭据或传输选项过长")
        return self

    @field_validator("name", "type", "server")
    @classmethod
    def clean(cls, value):
        value = value.strip()
        if not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("节点名称、协议和地址不能为空或包含控制字符")
        return value


class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config: Proxy
    original_link: str | None = Field(default=None, max_length=65536)

    @field_validator("original_link")
    @classmethod
    def single_line(cls, value):
        if value is not None and any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("原始分享链接必须为单行文本")
        return value


class ImportNodes(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: str = Field(min_length=1, max_length=120)
    items: list[Item] = Field(min_length=1, max_length=10000)

    @field_validator("source")
    @classmethod
    def source_name(cls, value):
        value = value.strip()
        if not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("分组名称不能为空或包含控制字符")
        return value

    @model_validator(mode="after")
    def bounded(self):
        try:
            size = len(json.dumps(self.model_dump(), ensure_ascii=False, allow_nan=False).encode())
        except (ValueError, TypeError):
            raise ValueError("节点配置必须为有效 JSON") from None
        if size > 10 * 1024 * 1024:
            raise ValueError("单次导入数据超过 10 MiB")
        return self


class EditNode(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    config: Proxy | None = None
    name: str | None = Field(default=None, min_length=1, max_length=256)
    source: str | None = Field(default=None, min_length=1, max_length=120)

    @field_validator("name", "source")
    @classmethod
    def clean_text(cls, value):
        if value is not None and any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("名称和分组不能包含控制字符")
        return value

    @model_validator(mode="after")
    def nonempty(self):
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("至少提供名称、分组或配置，且不能为 null")
        if self.config is not None:
            try:
                size = len(json.dumps(self.config.model_dump(), ensure_ascii=False, allow_nan=False).encode())
            except (ValueError, TypeError):
                raise ValueError("节点配置必须为有效 JSON") from None
            if size > 10 * 1024 * 1024:
                raise ValueError("节点配置超过 10 MiB")
        return self


class DeleteNodes(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[ID] = Field(min_length=1, max_length=10000)

    @field_validator("ids")
    @classmethod
    def valid_ids(cls, values):
        return list(dict.fromkeys(values))


class ExternalNodeRecord(BaseModel):
    id: str
    subscription_id: str | None
    source: str
    config: dict[str, JsonValue]
    original_link: str | None
    created_at: str
    updated_at: str


class ImportedNodes(BaseModel):
    ids: list[str]
    imported: int
