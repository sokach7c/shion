"""Clash 订阅快照管理与手动刷新。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from functools import partial
from typing import TYPE_CHECKING

from app.models.storage_types import utc_timestamp
from app.parsers.util import Json
from app.services.clash.builder.subscription_config import build_proxy_providers, effective_test_options
from app.services.clash.sources.refresh import (
    empty_auto_update_state,
    manual_refresh_failure,
    prepare_refresh_result,
    refresh_node_snapshot,
    smart_matching_enabled,
)
from app.services.clash.sources.userinfo import (
    normalize_response_info,
)
from app.services.subscription.short_links import short_path

if TYPE_CHECKING:
    from app.services.clash.service import ClashState

from app.services.clash.builder.validation import (
    MAX_NODES_PER_SUBSCRIPTION,
    ClashError,
    normalize_subscription_config,
    normalize_url_list,
    read_cdn_config,
    validate_delivery,
    validate_node_list,
)
from app.services.clash.editor_api import _fetch_source_nodes, fetch_source_userinfo
from app.services.clash.publishing import generate_public_delivery as generate_public_delivery
from app.services.clash.publishing import generate_public_yaml as generate_public_yaml
from app.services.clash.service import is_refreshing, subscription_lock
from app.services.clash.storage import _state_from_row, decode_subscription_secrets, subscription_cache_fields


def format_subscription(row: Json, detail: bool = False) -> Json:
    data = decode_subscription_secrets(row)
    state = _state_from_row(row)
    state.pop("failureSourceState")
    sources = data["config"].get("sources")
    summary = {
        "id": row["id"],
        "version": row["version"],
        "name": row["name"],
        "token": row["token"],
        "path": short_path(row["token"]),
        "nodeCount": len(data["nodes"]),
        "sourceCount": len(sources) if isinstance(sources, list) else 0,
        "autoUpdateInterval": row["auto_update_interval"],
        "smartNodeMatchingEnabled": smart_matching_enabled(data["config"]),
        "cdn": read_cdn_config(data["config"]).model_dump(),
        "subscriptionInfo": data["subscriptionInfo"],
        "cacheExpiresAt": row["cache_expires_at"],
        "lastAccessedAt": row["last_accessed_at"],
        "lastUpdatedAt": row["last_updated_at"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "autoUpdateState": state,
    }
    return {**summary, "urls": data["urls"], "nodes": data["nodes"], "config": data["config"]} if detail else summary


async def list_subscriptions(runtime_state: ClashState) -> list[Json]:
    return [
        {**format_subscription(row), "refreshing": is_refreshing(runtime_state, row["id"])}
        for row in (await runtime_state.repository.list_subscriptions())
    ]


async def get_subscription(runtime_state: ClashState, subscription_id: str, detail: bool = True) -> Json:
    row = await runtime_state.repository.get_subscription(subscription_id)
    if row is None:
        raise ClashError("订阅不存在", 404)
    return {**format_subscription(row, detail), "refreshing": is_refreshing(runtime_state, subscription_id)}


async def create_subscription(runtime_state: ClashState, body: Json) -> Json:
    name = body.get("name", "").strip()
    if not name:
        raise ClashError("订阅名称不能为空")
    urls = normalize_url_list(body.get("urls"))
    nodes = validate_node_list(body.get("nodes"))
    config = normalize_subscription_config(body)
    if not urls and not nodes and not config.get("sources"):
        raise ClashError("至少需要一个订阅链接或节点")
    await asyncio.to_thread(validate_delivery, nodes, config, allow_draft=True)
    subscription_id = await runtime_state.repository.insert_subscription(
        {
            "name": name,
            "urls": urls,
            "nodes": nodes,
            "config": config,
            "subscriptionInfo": normalize_response_info(body.get("subscriptionInfo")) or {},
            "autoUpdateInterval": body.get("autoUpdateInterval"),
        }
    )
    return await get_subscription(runtime_state, subscription_id, detail=False)


async def update_subscription(runtime_state: ClashState, subscription_id: str, body: Json) -> Json:
    row = await runtime_state.repository.get_subscription(subscription_id)
    if row is None:
        raise ClashError("订阅不存在", 404)
    if body.get("expectedVersion") != row["version"]:
        raise ClashError("订阅已被修改，请刷新后重试", 409)
    current = decode_subscription_secrets(row)
    fields: Json = {}
    if "name" in body:
        fields["name"] = body["name"].strip()
    if "urls" in body:
        fields["urls"] = normalize_url_list(body["urls"])
    if "nodes" in body:
        fields["nodes"] = validate_node_list(body["nodes"])
    if "config" in body or "smartNodeMatchingEnabled" in body or "cdn" in body:
        fields["config"] = normalize_subscription_config(body, current["config"])
    if "subscriptionInfo" in body:
        fields["subscriptionInfo"] = normalize_response_info(body["subscriptionInfo"]) or {}
    if {"urls", "nodes", "config"} & fields.keys():
        urls = fields.get("urls", current["urls"])
        nodes = fields.get("nodes", current["nodes"])
        config = fields.get("config", current["config"])
        if not urls and not nodes and not config.get("sources"):
            raise ClashError("至少需要一个订阅链接或节点")
        allow_draft = not current["nodes"] and not build_proxy_providers(
            current["config"], *effective_test_options(current["config"])
        )
        await asyncio.to_thread(validate_delivery, nodes, config, allow_draft=allow_draft)
    state = None
    if "autoUpdateInterval" in body:
        interval = body["autoUpdateInterval"]
        fields["autoUpdateInterval"] = interval
        # 重新开启自动更新时清零失败计数
        if row["auto_update_interval"] is None and interval is not None:
            state = empty_auto_update_state()
    if not await runtime_state.repository.update_subscription(subscription_id, fields, row["version"], state=state):
        raise ClashError("订阅已被修改，请刷新后重试", 409)
    return await get_subscription(runtime_state, subscription_id, detail=False)


async def delete_subscription(runtime_state: ClashState, subscription_id: str) -> None:
    if not (await runtime_state.repository.delete_subscription(subscription_id)):
        raise ClashError("订阅不存在", 404)


async def reset_link(runtime_state: ClashState, subscription_id: str, expected_token: str) -> Json:
    token = await runtime_state.repository.reset_token(subscription_id, expected_token)
    if token is None:
        if (await runtime_state.repository.get_subscription(subscription_id)) is None:
            raise ClashError("订阅不存在", 404)
        raise ClashError("订阅链接已被修改，请刷新后重试", 409)
    return {"id": subscription_id, "token": token, "path": short_path(token)}


async def _snapshot(runtime_state: ClashState, row: Json) -> tuple[Json, Json]:
    data = decode_subscription_secrets(row)
    snapshot = await refresh_node_snapshot(
        data["config"],
        data["urls"],
        data["nodes"],
        partial(_fetch_source_nodes, runtime_state),
        partial(fetch_source_userinfo, runtime_state),
    )
    return data, snapshot


async def _refresh_and_prepare(runtime_state: ClashState, row: Json) -> tuple[Json, Json]:
    data, snapshot = await _snapshot(runtime_state, row)
    result = await asyncio.to_thread(prepare_refresh_result, data["config"], snapshot, MAX_NODES_PER_SUBSCRIPTION)
    return snapshot, result


async def refresh(runtime_state: ClashState, subscription_id: str) -> Json:
    lock = subscription_lock(runtime_state, subscription_id)
    if lock.locked():
        raise ClashError("订阅正在刷新，请稍后再试", 409)
    async with lock:
        row = await runtime_state.repository.get_subscription(subscription_id)
        if row is None:
            raise ClashError("订阅不存在", 404)
        snapshot, result = await _refresh_and_prepare(runtime_state, row)
        if not result["ok"]:
            status, message = manual_refresh_failure(result, MAX_NODES_PER_SUBSCRIPTION)
            raise ClashError(message, status)
        cached_at = datetime.now(UTC)
        persisted = await runtime_state.repository.update_subscription(
            subscription_id,
            _success_fields(snapshot, result, cached_at),
            row["version"],
            empty_auto_update_state(),
        )
        if not persisted:
            raise ClashError("刷新期间订阅被修改，已放弃本次结果", 409)
    return {
        "subscriptionId": subscription_id,
        "nodeCount": result["nodeCount"],
        "failedSources": [{k: v for k, v in source.items() if k != "content"} for source in snapshot["failedSources"]],
        **{
            key: snapshot[key]
            for key in (
                "attemptedUrlFetch",
                "usedUrlFetch",
                "refreshableSourceCount",
                "refreshedSourceCount",
                "refreshedUrlSourceCount",
                "refreshedStaticSourceCount",
                "failedSourceCount",
            )
        },
        "updatedAt": utc_timestamp(cached_at),
    }


def _success_fields(snapshot: Json, result: Json, cached_at: datetime) -> Json:
    return {
        "nodes": snapshot["nodes"],
        "config": result["refreshedConfig"],
        "subscriptionInfo": snapshot["subscriptionInfo"],
        **subscription_cache_fields(cached_at),
    }
