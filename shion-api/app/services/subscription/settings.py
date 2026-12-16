"""Personal subscription templates, published endpoints, and fixed link lifetimes."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.system.settings as _system_settings
from app.core.database import Database
from app.models import Client, XrayPublication, XrayVersion
from app.schemas.subscription import SubscriptionTemplateSettings
from app.services.clash.builder.defaults import TEMPLATE_TYPES, default_user_config
from app.services.clash.builder.names import PROXY_GROUP_MODULES
from app.services.clash.publishing import render_singbox, render_yaml
from app.services.subscription.links import export_protocols
from app.services.subscription.names import (
    DEFAULT_TEMPLATE,
    VARIABLES,
    compile_template,
    context_for,
    next_region_index,
    render_name,
    unique_name,
    validate_affixes,
)

BUILTIN_TEMPLATES = TEMPLATE_TYPES
TEMPLATE_DATA = {"modules": PROXY_GROUP_MODULES}


def apply_clash_template(proxies: list[dict], template: str) -> bytes:
    return render_yaml({"template": template, **default_user_config(template)}, proxies).encode()


def apply_singbox_template(proxies: list[dict], template: str) -> tuple[bytes, list[str]]:
    """与 Clash 使用同一模板生成 sing-box 完整配置；第二项为未导出节点或规则的说明。"""
    text, warnings = render_singbox({"template": template, **default_user_config(template)}, proxies)
    return text.encode(), warnings


def client_host(client):
    runtime = client.runtime
    return client.domain or (runtime.ipv4 or (runtime.ipv6 if client.show_ipv6 else "") if runtime else "")


async def published_endpoints(session: AsyncSession, client_ids=None):
    latest = select(func.max(XrayPublication.id)).group_by(XrayPublication.client_id)
    if client_ids is not None:
        latest = latest.where(XrayPublication.client_id.in_(client_ids))
    rows = await session.execute(
        select(Client, XrayPublication, XrayVersion)
        .join(XrayPublication, XrayPublication.client_id == Client.id)
        .join(XrayVersion, (XrayVersion.client_id == Client.id) & (XrayVersion.version == XrayPublication.version))
        .where(XrayPublication.id.in_(latest))
        .order_by(Client.id)
    )
    return {client.id: (client, publication, version) for client, publication, version in rows}


SETTINGS_KEY = "subscription.user"


async def read(database: Database) -> SubscriptionTemplateSettings:
    async with database.session() as session:
        return await read_in(session)


async def read_in(session: AsyncSession) -> SubscriptionTemplateSettings:
    result = await _system_settings.read_in_session(session, SETTINGS_KEY, SubscriptionTemplateSettings)
    if not result.node_name_template:
        result.node_name_template = DEFAULT_TEMPLATE
    return result


async def get(database: Database):
    settings = await read(database)
    return {
        **settings.model_dump(),
        "templates": list(BUILTIN_TEMPLATES),
        "node_name_default_template": DEFAULT_TEMPLATE,
        "node_name_variables": VARIABLES,
    }


async def update(database: Database, payload: SubscriptionTemplateSettings):
    validate_affixes(payload.node_name_prefix, payload.node_name_suffix)
    compile_template(payload.node_name_template)
    await _system_settings.write_setting(database, SETTINGS_KEY, payload)
    return await get(database)


async def preview_names(database: Database, source: str, *, prefix: str = "", suffix: str = ""):
    """Preview up to three real published inbounds without deriving any credentials."""
    validate_affixes(prefix, suffix)
    compile_template(source)
    examples, warnings = [], []
    used = {"DIRECT", "REJECT", *(module["name"] for module in TEMPLATE_DATA["modules"])}
    region_counts: dict[str, int] = {}
    async with database.session() as session:
        endpoints = await published_endpoints(session)
        count = 0
        for client, _, version in endpoints.values():
            for inbound in version.editor.get("inbounds", []):
                if not inbound.get("enable") or inbound.get("forbidDirectUse"):
                    continue
                host = client_host(client)
                if not host:
                    warnings.append(f"{client.name}[{inbound['tag']}]：缺少连接域名或可用 IP")
                    continue
                examples.append(
                    {
                        "source": f"{client.name}[{inbound['tag']}]",
                        "entry": "直连",
                        "names": [
                            unique_name(
                                render_name(
                                    source,
                                    context_for(
                                        client,
                                        inbound,
                                        host,
                                        protocol,
                                        region_index=next_region_index(region_counts, client),
                                    ),
                                    prefix=prefix,
                                    suffix=suffix,
                                ),
                                used,
                            )
                            for protocol in export_protocols(inbound)
                        ],
                    }
                )
                count += 1
                if count >= 3:
                    break
            if count >= 3:
                break
    return {"examples": examples, "warnings": warnings}
