"""Declarative tool manifest loader, script digest resolver, and strict parameter validator."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.common.errors import Invalid, NotFound

BUILTIN_DIR = Path(__file__).resolve().parent / "builtin"
SLUG_RE = r"^[a-z0-9][a-z0-9_-]{0,63}$"
PARAM_KEY_RE = r"^[a-z][a-z0-9_]{0,47}$"
MAX_SCRIPT_BYTES = 256 * 1024


class ToolParamOption(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=120)


class ToolParamSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(pattern=PARAM_KEY_RE)
    label: str = Field(min_length=1, max_length=120)
    type: Literal["enum", "string", "int", "bool"]
    default: str | int | bool | None = None
    description: str = ""
    placeholder: str = ""
    required: bool = True
    pattern: str | None = None
    min_value: int | None = None
    max_value: int | None = None
    options: list[ToolParamOption] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_spec(self) -> ToolParamSpec:
        if self.type == "enum" and not self.options:
            raise ValueError(f"enum param {self.key} requires options")
        if self.pattern:
            re.compile(self.pattern)
        return self


class ToolScriptRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    script: str = Field(min_length=1, max_length=128)
    interpreter: Literal["sh", "bash"] = "sh"


class ToolActionSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=SLUG_RE)
    label: str = Field(min_length=1, max_length=80)
    script: str = Field(min_length=1, max_length=128)
    interpreter: Literal["sh", "bash"] = "sh"
    variant: Literal["primary", "outline", "destructive"] = "primary"
    confirm: str | None = None
    params: list[ToolParamSpec] = Field(default_factory=list)


class ToolManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=SLUG_RE)
    name: str = Field(min_length=1, max_length=120)
    category: Literal["network", "system", "diagnostics"]
    category_label: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=1, max_length=500)
    mode: Literal["stateful", "oneshot"] = "oneshot"
    risk: Literal["read_only", "normal", "destructive"] = "normal"
    exclusive: bool = True
    timeout_seconds: int = Field(default=60, ge=5, le=300)
    os: list[Literal["linux"]] = Field(default_factory=lambda: ["linux"])
    order: int = 100
    inspect: ToolScriptRef | None = None
    actions: list[ToolActionSpec] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_actions(self) -> ToolManifest:
        ids = [a.id for a in self.actions]
        if len(set(ids)) != len(ids):
            raise ValueError("duplicate action id")
        return self


@dataclass(frozen=True)
class LoadedScript:
    name: str
    interpreter: Literal["sh", "bash"]
    content: str
    sha256: str


@dataclass(frozen=True)
class LoadedTool:
    manifest: ToolManifest
    inspect_script: LoadedScript | None
    action_scripts: dict[str, LoadedScript]


class ToolRegistry:
    """In-memory catalog of validated built-in tool manifests and shell scripts."""

    def __init__(self, root: Path = BUILTIN_DIR):
        self.root = root
        self._tools: dict[str, LoadedTool] = {}
        self.reload()

    def reload(self) -> None:
        loaded: dict[str, LoadedTool] = {}
        if not self.root.is_dir():
            self._tools = loaded
            return
        for manifest_file in sorted(self.root.glob("*/manifest.json")):
            tool_dir = manifest_file.parent.resolve()
            manifest = ToolManifest.model_validate_json(manifest_file.read_bytes())
            if manifest.id in loaded:
                raise ValueError(f"Duplicate tool id: {manifest.id}")
            inspect_script = (
                self._load_script(tool_dir, manifest.inspect.script, manifest.inspect.interpreter)
                if manifest.inspect
                else None
            )
            action_scripts: dict[str, LoadedScript] = {}
            for action in manifest.actions:
                action_scripts[action.id] = self._load_script(tool_dir, action.script, action.interpreter)
            loaded[manifest.id] = LoadedTool(
                manifest=manifest,
                inspect_script=inspect_script,
                action_scripts=action_scripts,
            )
        self._tools = dict(sorted(loaded.items(), key=lambda pair: (pair[1].manifest.order, pair[0])))

    @staticmethod
    def _load_script(tool_dir: Path, filename: str, interpreter: Literal["sh", "bash"]) -> LoadedScript:
        if "/" in filename or "\\" in filename or ".." in filename:
            raise ValueError(f"Invalid script path: {filename}")
        path = (tool_dir / filename).resolve()
        if path.parent != tool_dir or not path.is_file() or path.is_symlink():
            raise ValueError(f"Script file missing or unsafe: {path}")
        raw = path.read_bytes()
        if not raw or len(raw) > MAX_SCRIPT_BYTES:
            raise ValueError(f"Script size invalid: {path}")
        content = raw.decode("utf-8")
        return LoadedScript(
            name=filename,
            interpreter=interpreter,
            content=content,
            sha256=hashlib.sha256(raw).hexdigest(),
        )

    def list_tools(self) -> list[LoadedTool]:
        return list(self._tools.values())

    def get(self, tool_id: str) -> LoadedTool:
        tool = self._tools.get(tool_id)
        if tool is None:
            raise NotFound("未找到对应的实用工具")
        return tool

    @staticmethod
    def get_action(tool: LoadedTool, action_id: str) -> tuple[ToolActionSpec, LoadedScript]:
        for action in tool.manifest.actions:
            if action.id == action_id:
                return action, tool.action_scripts[action.id]
        raise Invalid("该工具不支持请求的操作")

    @staticmethod
    def validate_params(action: ToolActionSpec, raw_params: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
        """Validate action parameters strictly and map them to safe SHION_PARAM_* env vars."""
        allowed = {param.key: param for param in action.params}
        extra = set(raw_params) - set(allowed)
        if extra:
            raise Invalid(f"包含未知参数：{', '.join(sorted(extra))}")

        normalized: dict[str, Any] = {}
        env: dict[str, str] = {"SHION_ACTION": action.id}

        for param in action.params:
            val = raw_params.get(param.key, param.default)
            if val is None or (isinstance(val, str) and not val.strip() and param.required):
                raise Invalid(f"参数「{param.label}」不能为空")
            if val is None:
                continue

            if param.type == "enum":
                text = str(val).strip()
                valid_values = {opt.value for opt in param.options}
                if text not in valid_values:
                    raise Invalid(f"参数「{param.label}」取值无效")
                normalized[param.key] = text
                env_val = text
            elif param.type == "bool":
                if not isinstance(val, bool):
                    raise Invalid(f"参数「{param.label}」必须为布尔值")
                normalized[param.key] = val
                env_val = "true" if val else "false"
            elif param.type == "int":
                if isinstance(val, bool) or not isinstance(val, int):
                    raise Invalid(f"参数「{param.label}」必须为整数")
                if param.min_value is not None and val < param.min_value:
                    raise Invalid(f"参数「{param.label}」不能小于 {param.min_value}")
                if param.max_value is not None and val > param.max_value:
                    raise Invalid(f"参数「{param.label}」不能大于 {param.max_value}")
                normalized[param.key] = val
                env_val = str(val)
            else:  # string
                if not isinstance(val, str):
                    raise Invalid(f"参数「{param.label}」必须为字符串")
                text = val.strip()
                if "\x00" in text or "\n" in text or "\r" in text:
                    raise Invalid(f"参数「{param.label}」包含非法控制字符")
                if param.pattern and not re.fullmatch(param.pattern, text):
                    raise Invalid(f"参数「{param.label}」格式不符合要求")
                normalized[param.key] = text
                env_val = text

            env[f"SHION_PARAM_{param.key.upper()}"] = env_val

        return normalized, env
