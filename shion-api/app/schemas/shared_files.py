"""Shared file management contracts."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SharedFileFormat = Literal["yaml", "json", "plaintext"]


class SharedFileSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    path: str
    name: str
    format: SharedFileFormat
    description: str
    size_bytes: int
    content_sha256: str
    enabled: bool
    url: str
    public_path: str
    last_accessed_at: str | None
    created_at: str
    updated_at: str


class SharedFileDetail(SharedFileSummary):
    content: str


class SharedFileCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str = Field(min_length=1, max_length=255)
    name: str = Field(default="", max_length=120)
    format: SharedFileFormat | None = None
    description: str = Field(default="", max_length=255)
    content: str = ""
    enabled: bool = True


class SharedFileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str | None = Field(default=None, min_length=1, max_length=255)
    name: str | None = Field(default=None, max_length=120)
    format: SharedFileFormat | None = None
    description: str | None = Field(default=None, max_length=255)
    content: str | None = None
    enabled: bool | None = None


class SharedDirectoryVisibility(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prefix: str = Field(min_length=1, max_length=255)
    enabled: bool


class SharedDirectoryResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    updated: int
