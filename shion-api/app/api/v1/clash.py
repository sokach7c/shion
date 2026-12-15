from __future__ import annotations

import asyncio
from typing import cast

from fastapi import APIRouter, Depends, Query

from app.api.audit import bounded_audited_route
from app.api.response import ok
from app.api.v1.deps import Admin, ClashStateDep, require_admin
from app.common.errors import Invalid, Unavailable
from app.parsers import parse_subscription
from app.parsers.util import Json, is_record
from app.schemas import clash as dto
from app.schemas.clash import DetectPayload, EditorInboundSelection, ParsePayload, ResetLinkPayload, SourceImportPayload
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.schemas.system_settings import CDN_PRESETS
from app.services.clash import editor_api, subscriptions, templates
from app.services.clash.builder.advanced import REGION_PRESETS
from app.services.clash.builder.defaults import (
    DEFAULT_BASE_CONFIG_YAML,
    DEFAULTS,
    TEMPLATE_CONFIG_SCHEMA,
    TEMPLATE_TYPES,
    default_user_config,
    template_list,
)
from app.services.clash.builder.names import PROXY_GROUP_MODULES
from app.services.clash.builder.rule_catalog import (
    CURATED_RULES,
    RULE_CATEGORIES,
    RuleIndexUnavailable,
    detect_rule_content,
    is_known_rule_type,
)
from app.services.clash.builder.rules import CUSTOM_RULE_DEFINITIONS, parse_rule_set_url
from app.services.clash.builder.template_config import validate_template_config
from app.services.clash.editor import apply_template, base_listener_ports, config_to_template, preview, rule_entries
from app.services.subscription import short_links as link_specs

router = APIRouter(
    route_class=bounded_audited_route(timeout_code="clash_timeout"),
    prefix="/clash",
    tags=["clash"],
    dependencies=[Depends(require_admin)],
)


def with_links(address: str, item: Json) -> Json:
    token = item["token"]
    return {
        **item,
        "subscriptionUrl": link_specs.short_url(address, token),
        "formats": link_specs.build_subscription_formats(token, address, kind="clash"),
    }


# ---- 元数据与设置 ----


@router.get("/meta", response_model=ApiResponse[dto.ClashMeta])
async def get_meta(_: Admin):
    """编辑器所需的静态数据：内置代理组模块、自定义规则类型、模板预设与默认值。"""
    presets = {key: default_user_config(key) for key in TEMPLATE_TYPES}
    return ok(
        {
            "modules": PROXY_GROUP_MODULES,
            "customRuleTypes": CUSTOM_RULE_DEFINITIONS,
            "templates": template_list(),
            "templateDefaults": {key: value["enabledGroups"] for key, value in presets.items()},
            "templateRuleEdits": {key: value["builtinRuleEdits"] for key, value in presets.items()},
            "defaults": {**DEFAULTS, "dnsYaml": DEFAULT_BASE_CONFIG_YAML},
            "templateSchema": TEMPLATE_CONFIG_SCHEMA,
            "ruleCategories": RULE_CATEGORIES,
            "curatedRules": CURATED_RULES,
            "regions": [{key: item[key] for key in ("id", "label", "emoji")} for item in REGION_PRESETS],
            "cdnPresets": [dict(item) for item in CDN_PRESETS],
        }
    )


# ---- 解析、导入与预览 ----


@router.post("/parse", response_model=ApiResponse[dto.ParseResult])
async def parse(payload: ParsePayload, _: Admin):
    return ok(await asyncio.to_thread(parse_subscription, payload.content))


@router.post("/source-import", response_model=ApiResponse[dto.SourceImportResult])
async def source_import(payload: SourceImportPayload, _: Admin, clash: ClashStateDep):
    return ok(await editor_api.import_source_result(clash, payload))


@router.get("/editor/my-inbounds", response_model=ApiResponse[dto.EditorInbounds])
async def my_inbounds(claims: Admin, clash: ClashStateDep):
    return ok(await clash.my_inbounds(claims["sub"]))


@router.post(
    "/editor/my-inbounds/export",
    response_model=ApiResponse[list[dto.ExportedInbound]],
)
async def export_my_inbounds(payload: EditorInboundSelection, claims: Admin, clash: ClashStateDep):
    return ok(await clash.export_my_inbounds(claims["sub"], payload.keys))


@router.post("/editor/import", response_model=ApiResponse[dto.EditorImportResult])
async def editor_import(body: dto.EditorPayload, _: Admin, clash: ClashStateDep):
    return ok(await editor_api.editor_import(clash, body.model_dump(exclude_none=True)))


@router.post("/editor/preview", response_model=ApiResponse[dto.PreviewResult])
async def editor_preview(body: dto.EditorPayload, _: Admin):
    config = body.config
    nodes = body.nodes
    return ok(await asyncio.to_thread(preview, config, nodes))


@router.post("/editor/rules", response_model=ApiResponse[dto.RuleEntries])
async def editor_rules(body: dto.EditorPayload, _: Admin):
    config = body.config
    try:
        return ok(await asyncio.to_thread(rule_entries, config))
    except ValueError as error:
        raise Invalid(str(error)) from error


@router.post("/editor/listener-ports", response_model=ApiResponse[list[dto.ListenerPort]])
async def editor_listener_ports(body: dto.EditorPayload, _: Admin):
    config = body.config
    return ok(await asyncio.to_thread(base_listener_ports, config))


@router.post("/editor/apply-template", response_model=ApiResponse[dto.ApplyTemplateResult])
async def editor_apply_template(body: dto.ApplyTemplatePayload, _: Admin, clash: ClashStateDep):
    config = body.config
    template = await templates.get_template(clash, body.templateId)
    try:
        applied = apply_template(config, cast(Json, template["config"]))
    except ValueError as error:
        raise Invalid(str(error)) from error
    return ok({"config": applied, "appliedTemplateId": body.templateId})


# ---- 模板 ----


@router.get("/templates", response_model=ApiResponse[list[dto.TemplateSummary]])
async def list_templates(
    _: Admin, clash: ClashStateDep, tab: str = Query(default="builtin", pattern="^(builtin|mine)$")
):
    return ok((await templates.list_templates(clash, tab)))


@router.get("/templates/{template_id}", response_model=ApiResponse[dto.TemplateDetail])
async def get_template(template_id: str, _: Admin, clash: ClashStateDep):
    return ok((await templates.get_template(clash, template_id)))


def _template_payload(body: Json) -> Json:
    """允许直接提交编辑器配置（fromConfig），由后端提取模板字段。"""
    if is_record(body.get("fromConfig")):
        try:
            return {**body, "config": config_to_template(body["fromConfig"])}
        except ValueError as error:
            raise Invalid(str(error)) from error
    return body


@router.post("/templates/validate", response_model=ApiResponse[dto.TemplateConfig])
async def validate_template(body: dto.TemplatePayload, _: Admin):
    try:
        return ok(validate_template_config(body.config))
    except ValueError as error:
        raise Invalid(str(error)) from error


@router.post(
    "/templates",
    status_code=201,
    response_model=ApiResponse[dto.TemplateSummary],
)
async def create_template(body: dto.TemplatePayload, _: Admin, clash: ClashStateDep):
    return ok((await templates.create_template(clash, _template_payload(body.model_dump(exclude_unset=True)))))


@router.patch("/templates/{template_id}", response_model=ApiResponse[dto.TemplateSummary])
async def update_template(template_id: str, body: dto.TemplateUpdatePayload, _: Admin, clash: ClashStateDep):
    return ok(
        (await templates.update_template(clash, template_id, _template_payload(body.model_dump(exclude_unset=True))))
    )


@router.delete("/templates/{template_id}", response_model=ApiResponse[None])
async def delete_template(template_id: str, _: Admin, clash: ClashStateDep):
    await templates.delete_template(clash, template_id)
    return ok(None)


# ---- 订阅 ----


@router.get("/subscriptions", response_model=ApiResponse[list[dto.SubscriptionSummary]])
async def list_subscriptions(_: Admin, clash: ClashStateDep):
    address = await clash.origin()
    items = await subscriptions.list_subscriptions(clash)
    return ok([with_links(address, item) for item in items])


@router.post(
    "/subscriptions",
    status_code=201,
    response_model=ApiResponse[dto.SubscriptionSummary],
)
async def create_subscription(body: dto.SubscriptionPayload, _: Admin, clash: ClashStateDep):
    address = await clash.origin()
    return ok(with_links(address, await subscriptions.create_subscription(clash, body.model_dump(exclude_unset=True))))


@router.get(
    "/subscriptions/{subscription_id}",
    response_model=ApiResponse[dto.SubscriptionDetail],
)
async def get_subscription(subscription_id: ID, _: Admin, clash: ClashStateDep):
    address = await clash.origin()
    return ok(with_links(address, await subscriptions.get_subscription(clash, subscription_id)))


@router.patch(
    "/subscriptions/{subscription_id}",
    response_model=ApiResponse[dto.SubscriptionSummary],
)
async def update_subscription(
    subscription_id: ID,
    body: dto.SubscriptionUpdatePayload,
    _: Admin,
    clash: ClashStateDep,
):
    address = await clash.origin()
    return ok(
        with_links(
            address,
            await subscriptions.update_subscription(clash, subscription_id, body.model_dump(exclude_unset=True)),
        )
    )


@router.delete("/subscriptions/{subscription_id}", response_model=ApiResponse[None])
async def delete_subscription(subscription_id: ID, _: Admin, clash: ClashStateDep):
    await subscriptions.delete_subscription(clash, subscription_id)
    return ok(None)


@router.post(
    "/subscriptions/{subscription_id}/refresh",
    response_model=ApiResponse[dto.RefreshResult],
)
async def refresh_subscription(subscription_id: ID, _: Admin, clash: ClashStateDep):
    return ok(await subscriptions.refresh(clash, subscription_id))


@router.post(
    "/subscriptions/{subscription_id}/reset-link",
    response_model=ApiResponse[dto.ResetLinkResult],
)
async def reset_link(
    subscription_id: ID,
    payload: ResetLinkPayload,
    _: Admin,
    clash: ClashStateDep,
):
    address = await clash.origin()
    return ok(with_links(address, await subscriptions.reset_link(clash, subscription_id, payload.token)))


# ---- 规则库 ----


@router.get("/rules/search", response_model=ApiResponse[dto.RuleSearchResult])
async def search_rules(
    _: Admin,
    clash: ClashStateDep,
    keyword: str = Query(default="", max_length=200),
    type: str = Query(default="all"),  # noqa: A002 - 与原接口参数名一致
    page: int = Query(default=1, ge=1, le=5000),
    size: int = Query(default=20, ge=1, le=50),
):
    try:
        return ok(await clash.rules.search(keyword, type if is_known_rule_type(type) else "all", page, size))
    except RuleIndexUnavailable as error:
        raise Unavailable("规则库暂不可用，请稍后重试") from error


@router.post("/rules/detect", response_model=ApiResponse[dto.DetectedRule])
async def detect_rule(payload: DetectPayload, _: Admin, clash: ClashStateDep):
    try:
        parsed = parse_rule_set_url(payload.url)
    except ValueError as error:
        raise Invalid("请输入有效的规则集 HTTP/HTTPS 链接") from error
    content = await editor_api.fetch_rule_content(clash, parsed["path"])
    if content is None:
        raise Invalid("无法读取规则文件，请检查链接或稍后重试")
    try:
        detected = await asyncio.to_thread(detect_rule_content, content)
    except ValueError as error:
        raise Invalid(str(error)) from error
    return ok({"name": parsed["name"], "path": parsed["path"], **detected})
