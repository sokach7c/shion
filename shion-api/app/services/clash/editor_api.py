"""编辑器导入与安全取源协调。"""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any

from app.common.errors import Invalid
from app.parsers.util import Json
from app.services.clash.sources.agent_fetch import AGENT_USER_AGENT, agent_fetch_text
from app.services.clash.sources.fetcher import fetch_text
from app.services.clash.sources.refresh import (
    refresh_node_snapshot,
)
from app.services.clash.sources.source_import import (
    CONTENT_MAX_BYTES,
    IMPORT_USER_AGENTS,
    FetchText,
    fetch_userinfo_headers,
    import_from_url,
)
from app.services.clash.sources.source_refresh import reconcile_node_name_references

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

from app.services.clash.builder.validation import normalize_subscription_config, validate_node_list
from app.services.clash.settings import allow_unsafe_sources


async def _fetch_text(runtime_state: ClashState, url: str, **kwargs: Any):
    allow_unsafe = await allow_unsafe_sources(runtime_state)
    async with runtime_state.fetch_slots:
        return await fetch_text(url, allow_unsafe=allow_unsafe, **kwargs)


def source_fetcher(runtime_state: ClashState, source: Json) -> tuple[FetchText, tuple[str, ...] | None]:
    """订阅链接设置了拉取节点时经该节点以固定 mihomo UA 拉取，否则由主控直连（多 UA 协商）。"""
    client_id = source.get("fetchClientId")
    if isinstance(client_id, str) and client_id:
        return partial(agent_fetch_text, runtime_state.agent_call, client_id), (AGENT_USER_AGENT,)
    return partial(_fetch_text, runtime_state), None


async def import_source(
    runtime_state: ClashState,
    url: str,
    userinfo_url: str | None = None,
    userinfo_user_agent: str | None = None,
    fetch_client_id: str | None = None,
) -> Json:
    fetch, user_agents = source_fetcher(runtime_state, {"fetchClientId": fetch_client_id})
    return await import_from_url(
        url,
        fetch,
        userinfo_url=userinfo_url,
        userinfo_user_agent=userinfo_user_agent,
        user_agents=user_agents,
    )


async def fetch_source_userinfo(runtime_state: ClashState, source: Json) -> dict[str, str] | None:
    """补充流量信息请求与订阅内容走同一拉取方式。"""
    fetch, _ = source_fetcher(runtime_state, source)
    return await fetch_userinfo_headers(source, fetch)


async def fetch_rule_content(runtime_state: ClashState, url: str) -> str | None:
    result = await _fetch_text(
        runtime_state,
        url,
        user_agent=IMPORT_USER_AGENTS[0],
        purpose="content",
        timeout=15.0,
        max_bytes=CONTENT_MAX_BYTES,
    )
    return result.content if result.ok else None


async def _fetch_source_nodes(runtime_state: ClashState, source: Json) -> Json:
    imported = await import_source(
        runtime_state,
        source["content"],
        source.get("userinfoUrl"),
        source.get("userinfoUserAgent"),
        source.get("fetchClientId"),
    )
    if imported["ok"]:
        return {
            "ok": True,
            "nodes": imported["parsedNodes"],
            "errors": imported["parseErrors"],
            "headers": imported["headers"],
        }
    return {
        "ok": False,
        "nodes": [],
        "responseStatus": imported.get("responseStatus"),
        "error": imported["error"],
        "errorInfo": imported["errorInfo"],
        "publicReason": imported.get("publicReason"),
    }


async def editor_import(runtime_state: ClashState, body: Json) -> Json:
    """编辑器导入：按当前草稿刷新指定（或全部）导入源，返回合并后的节点、导入源状态与改名后的配置。"""
    config = normalize_subscription_config(body)
    nodes = body.get("nodes", [])
    only = set(body.get("sourceIds") or []) or None
    snapshot = await refresh_node_snapshot(
        config,
        [],
        nodes,
        partial(_fetch_source_nodes, runtime_state),
        partial(fetch_source_userinfo, runtime_state),
        only,
    )
    failed_ids = {source["id"] for source in snapshot["failedSources"]}
    sources = []
    for source in snapshot["savedSources"]:
        if (
            (only is None or source["id"] in only)
            and source["id"] not in failed_ids
            and not source.get("useProxyProviders")
        ):
            # 记录本次成功导入时的输入，后续刷新据此区分“换了链接”与“用户手动改名”
            source = {k: v for k, v in source.items() if k not in ("lastParsedTag", "lastParsedNameTemplate")}
            source["lastParsedContent"] = source["content"]
            for key, last in (("tag", "lastParsedTag"), ("nameTemplate", "lastParsedNameTemplate")):
                if source.get(key):
                    source[last] = source[key]
        sources.append(source)
    reconciled = reconcile_node_name_references(
        {**config, "sources": sources}, snapshot["nodes"], snapshot["renameMap"]
    )
    return {
        "nodes": validate_node_list(snapshot["nodes"]),
        "config": reconciled,
        "renameMap": snapshot["renameMap"],
        "subscriptionInfo": snapshot["subscriptionInfo"],
        "failedSources": snapshot["failedSources"],
        "refreshedSourceCount": snapshot["refreshedSourceCount"],
        "failedSourceCount": snapshot["failedSourceCount"],
    }


async def import_source_result(clash, payload):
    result = await import_source(
        clash,
        payload.url,
        payload.userinfoUrl or None,
        payload.userinfoUserAgent or None,
        payload.fetchClientId or None,
    )
    if not result["ok"]:
        raise Invalid(result["error"])
    nodes, errors = result["parsedNodes"], result["parseErrors"]
    return {
        "headers": result["headers"],
        "parseResult": {"nodes": nodes, "errors": errors, "totalParsed": len(nodes), "totalFailed": len(errors)},
    }
