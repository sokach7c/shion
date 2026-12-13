"""内置与自定义 Clash 模板。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.parsers.util import Json, is_record
from app.services.clash.builder.defaults import BUILTIN_TEMPLATE_IDS, default_template_config, template_list
from app.services.clash.builder.names import MODULE_BY_ID
from app.services.clash.builder.rules import module_rule_key
from app.services.clash.builder.template_config import validate_template_config

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

from app.services.clash.builder.validation import ClashError


def _template_rule_count(config: Json) -> int | None:
    """与内置模板口径一致：启用分组的模块规则（扣除已禁用的）+ 自定义规则集 + 自定义规则。"""
    enabled = config.get("enabledProxyGroups")
    if not isinstance(enabled, list):
        return None
    edits = config["builtinRuleEdits"] if is_record(config.get("builtinRuleEdits")) else {}
    hidden = set(config.get("hiddenProxyGroups") or [])
    count = 0
    for module_id in enabled:
        module = MODULE_BY_ID.get(module_id)
        if module is None or module_id in hidden:
            continue
        for rule in module["rules"]:
            edit = edits.get(module_rule_key(module_id, rule["id"]))
            if not (isinstance(edit, dict) and edit.get("enabled") is False):
                count += 1
    return count + len(config.get("customRuleSets") or []) + len(config.get("customRules") or [])


def format_template(row: Json) -> Json:
    config = row["config"]
    return {
        "id": row["id"],
        "version": row["version"],
        "name": row["name"],
        "description": row["description"],
        "builtin": False,
        "proxyGroupCount": len(config["enabledProxyGroups"]) + len(config.get("customProxyGroups") or [])
        if isinstance(config.get("enabledProxyGroups"), list)
        else None,
        "ruleCount": _template_rule_count(config),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def builtin_templates() -> list[Json]:
    return [
        {
            "id": BUILTIN_TEMPLATE_IDS[item["id"]],
            "version": 1,
            "name": item["name"],
            "description": item["description"],
            "builtin": True,
            "proxyGroupCount": item["groupCount"],
            "ruleCount": item["ruleCount"],
            "createdAt": None,
            "updatedAt": None,
        }
        for item in template_list()
    ]


def _validate_template_payload(payload: Json, partial_update: bool = False) -> Json:
    out: Json = {}
    if "name" in payload or not partial_update:
        name = payload.get("name", "").strip()
        if not name:
            raise ClashError("模板名称不能为空")
        out["name"] = name
    if "description" in payload or not partial_update:
        out["description"] = payload.get("description", "").strip()
    if "config" in payload or not partial_update:
        try:
            out["config"] = validate_template_config(payload.get("config"))
        except ValueError as error:
            raise ClashError(str(error)) from error
    return out


async def list_templates(runtime_state: ClashState, tab: str) -> list[Json]:
    if tab == "builtin":
        return builtin_templates()
    return [format_template(row) for row in (await runtime_state.repository.list_templates())]


async def get_template(runtime_state: ClashState, template_id: str) -> Json:
    builtin = next((item for item in builtin_templates() if item["id"] == template_id), None)
    if builtin:
        template_type = next(key for key, value in BUILTIN_TEMPLATE_IDS.items() if value == template_id)
        return {**builtin, "config": default_template_config(template_type)}
    row = await runtime_state.repository.get_template(template_id)
    if row is None:
        raise ClashError("模板不存在", 404)
    return {**format_template(row), "config": row["config"]}


async def create_template(runtime_state: ClashState, payload: Json) -> Json:
    fields = _validate_template_payload(payload)
    return format_template(
        (await runtime_state.repository.insert_template(fields["name"], fields["description"], fields["config"]))
    )


async def update_template(runtime_state: ClashState, template_id: str, payload: Json) -> Json:
    if template_id in BUILTIN_TEMPLATE_IDS.values():
        raise ClashError("内置模板不能修改", 403)
    row = await runtime_state.repository.update_template(
        template_id, _validate_template_payload(payload, partial_update=True), payload["expectedVersion"]
    )
    if row is None:
        raise ClashError("模板不存在", 404)
    return format_template(row)


async def delete_template(runtime_state: ClashState, template_id: str) -> None:
    if template_id in BUILTIN_TEMPLATE_IDS.values():
        raise ClashError("内置模板不能删除", 403)
    if not (await runtime_state.repository.delete_template(template_id)):
        raise ClashError("模板不存在", 404)
