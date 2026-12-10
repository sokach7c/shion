"""订阅刷新：保存的导入源规范化、逐源刷新节点快照、刷新结果校验与自动更新失败策略。"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from app.parsers import parse_subscription
from app.parsers.util import Json, is_record
from app.services.clash.builder.generator import generate_clash_yaml
from app.services.clash.builder.names import keep_only_valid_node_source_ids
from app.services.clash.builder.subscription_config import (
    IMPORTED_NODE_CONTROL_FIELDS,
    build_generate_options,
    build_proxy_providers,
    effective_test_options,
    resolve_node_name_filter,
    try_normalize_subscription_url,
)
from app.services.clash.sources.import_error import extract_http_status
from app.services.clash.sources.source_refresh import (
    compose_rename_maps,
    detach_source_nodes,
    merge_source_nodes,
    normalize_origin,
    prepare_source_nodes,
    reconcile_node_name_references,
)
from app.services.clash.sources.userinfo import (
    AUTO_UPDATE_NODE_QUOTA_DISABLED_REASON,
    AUTO_UPDATE_NODE_QUOTA_FAILURE_THRESHOLD,
    has_user_info,
    merge_subscription_user_info,
    normalize_user_info,
    parse_subscription_user_info,
    pick_response_info_from_headers,
    resolve_subscription_user_info,
)

SOURCE_TYPES = ("url", "yaml", "nodes")
AUTO_UPDATE_EXTERNAL_FAILURE_THRESHOLD = 3
AUTO_UPDATE_DISABLED_REASON = "订阅源连续拉取失败"

FetchNodes = Callable[[Json], Awaitable[Json]]
FetchUserInfo = Callable[[Json], Awaitable[dict[str, str] | None]]


_CLIENT_ID = re.compile(r"[1-9][0-9]{0,18}")


def _text(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def _url(value: str) -> str:
    return try_normalize_subscription_url(value) or value


# ---- 保存的导入源 ----


def normalize_saved_sources(
    raw: Any,
    fallback_urls: list[Any] | None = None,
    id_factory: Callable[[], str] | None = None,
    split_url_lines: bool = False,
) -> list[Json]:
    out: list[Json] = []
    used: set[str] = set()
    counter = [0]

    def next_id(preferred: str | None) -> str:
        if not preferred:
            preferred = _text(id_factory()) if id_factory else None
        if not preferred:
            counter[0] += 1
            preferred = f"source_{counter[0]}"
        candidate, index = preferred, 2
        while candidate in used:
            candidate = f"{preferred}-{index}"
            index += 1
        used.add(candidate)
        return candidate

    def build(record: Json, source_type: str, content: str, preferred: str | None) -> Json:
        source: Json = {
            "id": next_id(preferred),
            "type": source_type,
            "content": _url(content) if source_type == "url" else content,
        }
        if source_type == "url":
            if record.get("useProxyProviders") is True:
                source["useProxyProviders"] = True
            source["providerFileName"] = (
                _text(record.get("providerFileName")) or hashlib.sha256(source["id"].encode()).hexdigest()[:32]
            )
            source["providerUseProxy"] = record.get("providerUseProxy") is True
            # 经节点拉取只对主控拉取的订阅链接有效；proxy-providers 由 Clash 客户端自行拉取。
            client_id = _text(record.get("fetchClientId"))
            if client_id and _CLIENT_ID.fullmatch(client_id) and not source.get("useProxyProviders"):
                source["fetchClientId"] = client_id
            if _text(record.get("userinfoUrl")):
                source["userinfoUrl"] = _url(record["userinfoUrl"].strip())
            if _text(record.get("userinfoUserAgent")):
                source["userinfoUserAgent"] = _text(record["userinfoUserAgent"])
        info = (
            normalize_user_info(record.get("subscriptionUserInfo"))
            if is_record(record.get("subscriptionUserInfo"))
            else {}
        )
        if has_user_info(info):
            source["subscriptionUserInfo"] = info
        for key in ("tag", "nameTemplate"):
            if _text(record.get(key)):
                source[key] = _text(record[key])
        last = _text(record.get("lastParsedContent"))
        if last:
            source["lastParsedContent"] = _url(last) if source_type == "url" else last
        for key in ("lastParsedTag", "lastParsedNameTemplate"):
            if _text(record.get(key)):
                source[key] = _text(record[key])
        return source

    for item in raw if isinstance(raw, list) else []:
        if not is_record(item):
            continue
        source_type, content = item.get("type"), _text(item.get("content"))
        if source_type not in SOURCE_TYPES or not content:
            continue
        preferred = _text(item.get("id"))
        if source_type == "url" and split_url_lines:
            for index, line in enumerate(line.strip() for line in re.split(r"\r?\n", content) if line.strip()):
                record = item if index == 0 else {k: v for k, v in item.items() if k != "providerFileName"}
                out.append(build(record, source_type, line, preferred))
            continue
        out.append(build(item, source_type, content, preferred))
    if out:
        return out
    for raw_url in fallback_urls or []:
        content = _text(raw_url)
        if content:
            normalized = _url(content)
            out.append({"id": next_id(None), "type": "url", "content": normalized, "lastParsedContent": normalized})
    return out


# ---- 刷新节点快照 ----


def smart_matching_enabled(config: Json) -> bool:
    return config.get("smartNodeMatchingEnabled") is not False


async def refresh_node_snapshot(
    config: Json,
    urls: list[str],
    stored_nodes: list[Json],
    fetch_nodes: FetchNodes,
    fetch_userinfo: FetchUserInfo | None = None,
    only: set[str] | None = None,
) -> Json:
    """逐源刷新并合并节点；only 给出时只刷新这些源（编辑器单源导入），其余源节点保持不变。"""
    saved = normalize_saved_sources(config.get("sources"), fallback_urls=urls)
    refreshed_sources = [dict(source) for source in saved]
    valid_ids = {source["id"] for source in saved}
    deleted_names = [
        name.strip() for name in config.get("deletedNodeNames") or [] if isinstance(name, str) and name.strip()
    ]
    deleted_nodes = [item for item in config.get("deletedNodes") or [] if is_record(item)]
    smart = smart_matching_enabled(config)

    current: list[Json] = []
    for node in stored_nodes:
        clean = normalize_origin({k: v for k, v in node.items() if k not in IMPORTED_NODE_CONTROL_FIELDS})
        kept = keep_only_valid_node_source_ids(clean, valid_ids)
        if kept:
            current.append(kept)

    info: Json = {}
    metadata: dict[str, Json] = {
        "profileWebPageUrl": {"value": None, "conflict": False},
        "planName": {"value": None, "conflict": False},
    }
    stats = {
        "attemptedUrlFetch": any(s["type"] == "url" and not s.get("useProxyProviders") for s in saved),
        "usedUrlFetch": False,
        "refreshableSourceCount": 0,
        "refreshedSourceCount": 0,
        "refreshedUrlSourceCount": 0,
        "refreshedStaticSourceCount": 0,
        "detachedSourceCount": 0,
        "failedSourceCount": 0,
    }
    failed: list[Json] = []
    rename_map: dict[str, str] = {}

    def record_failure(source: Json, message: str, **extra: Any) -> None:
        stats["failedSourceCount"] += 1
        failed.append(
            {
                "id": source["id"],
                "type": source["type"],
                "content": source["content"],
                "errorMessage": message,
                **{k: v for k, v in extra.items() if v is not None},
            }
        )

    def merge_metadata(headers: dict[str, str] | None) -> None:
        picked = pick_response_info_from_headers(headers)
        for key, state in metadata.items():
            value = picked.get(key)
            if not value or state["conflict"]:
                continue
            if not state["value"]:
                state["value"] = value
            elif state["value"] != value:
                state["value"], state["conflict"] = None, True

    def update_source_info(source_id: str, value: Any) -> None:
        normalized = normalize_user_info(value)
        for source in refreshed_sources:
            if source["id"] == source_id:
                if has_user_info(normalized):
                    source["subscriptionUserInfo"] = normalized
                else:
                    source.pop("subscriptionUserInfo", None)

    def merge_source_info(source_id: str, value: Any) -> None:
        update_source_info(source_id, value)
        normalized = normalize_user_info(value)
        if has_user_info(normalized):
            merge_subscription_user_info(info, normalized)

    def wants_supplemental(source: Json) -> bool:
        return bool(source.get("userinfoUrl") or source.get("userinfoUserAgent"))

    async def supplemental(source: Json) -> None:
        headers = await fetch_userinfo(source) if fetch_userinfo else None
        if headers:
            merge_metadata(headers)
            header = headers.get("subscription-userinfo")
            merge_source_info(
                source["id"], resolve_subscription_user_info(parse_subscription_user_info(header)) if header else None
            )

    def merge(source: Json, nodes: list[Json], treat_as_new: bool) -> None:
        nonlocal current, rename_map
        prepared = prepare_source_nodes(nodes, source.get("tag"), source.get("nameTemplate"))
        current, renamed = merge_source_nodes(
            current,
            prepared,
            deleted_names,
            source_id=source["id"],
            last_tag=source.get("lastParsedTag"),
            last_template=source.get("lastParsedNameTemplate"),
            treat_as_new_source=treat_as_new,
            smart_matching=smart,
            deleted_nodes=deleted_nodes,
        )
        rename_map = compose_rename_maps(rename_map, renamed)

    for source in saved:
        if only is not None and source["id"] not in only:
            continue
        if source["type"] == "url" and source.get("useProxyProviders"):
            detached = detach_source_nodes(current, source["id"])
            if len(detached) != len(current):
                stats["detachedSourceCount"] += 1
                stats["refreshedSourceCount"] += 1
            current = detached
            if wants_supplemental(source):
                await supplemental(source)
            continue

        stats["refreshableSourceCount"] += 1
        if source["type"] == "url":
            fetched = await fetch_nodes(source)
            merge_metadata(fetched.get("headers"))
            header = (fetched.get("headers") or {}).get("subscription-userinfo")
            resolved = resolve_subscription_user_info(
                parse_subscription_user_info(header) if header else None, fetched["nodes"] if fetched["ok"] else []
            )
            if has_user_info(resolved):
                merge_subscription_user_info(info, resolved)
            if not fetched["ok"] or not fetched["nodes"]:
                error_info = fetched.get("errorInfo") or {}
                errors = fetched.get("errors") or []
                first_parse = errors[0] if errors and isinstance(errors[0], str) else None
                message = (
                    error_info.get("detail")
                    or error_info.get("message")
                    or fetched.get("error")
                    or first_parse
                    or "未解析到可用节点"
                )
                record_failure(
                    source,
                    message,
                    errorCategory=error_info.get("category") or ("parse" if first_parse else None),
                    httpStatus=error_info.get("httpStatus") or fetched.get("responseStatus"),
                    publicReason=fetched.get("publicReason"),
                )
                continue
            update_source_info(source["id"], resolved)
            last = (source.get("lastParsedContent") or "").strip()
            merge(source, fetched["nodes"], bool(last and last != source["content"].strip()))
            stats["usedUrlFetch"] = True
            stats["refreshedSourceCount"] += 1
            stats["refreshedUrlSourceCount"] += 1
            continue

        try:
            parsed = parse_subscription(source["content"])
        except (ValueError, TypeError) as error:
            record_failure(source, str(error) or "解析失败", errorCategory="parse")
            continue
        resolved = resolve_subscription_user_info(None, parsed["nodes"])
        if has_user_info(resolved):
            merge_subscription_user_info(info, resolved)
        if not parsed["nodes"]:
            record_failure(source, "未解析到可用节点", errorCategory="parse")
            continue
        update_source_info(source["id"], resolved)
        merge(source, parsed["nodes"], False)
        stats["refreshedSourceCount"] += 1
        stats["refreshedStaticSourceCount"] += 1

    if (
        fetch_userinfo
        and stats["usedUrlFetch"]
        and (not has_user_info(info) or any(s["type"] == "url" and wants_supplemental(s) for s in saved))
    ):
        for source in saved:
            if (
                source["type"] != "url"
                or source.get("useProxyProviders")
                or (only is not None and source["id"] not in only)
            ):
                continue
            if not wants_supplemental(source) and has_user_info(info):
                continue
            await supplemental(source)

    for key, state in metadata.items():
        if not state["conflict"] and state["value"]:
            info[key] = state["value"]
    return {
        "nodes": current,
        "renameMap": rename_map,
        "subscriptionInfo": info,
        "savedSources": refreshed_sources,
        "failedSources": failed,
        **stats,
    }


def prepare_refresh_result(config: Json, snapshot: Json, max_nodes: int) -> Json:
    test_url, test_interval = effective_test_options(config)
    providers = build_proxy_providers(config, test_url, test_interval)
    common = {"proxyProviders": providers, "nodeCount": len(snapshot["nodes"])}
    if snapshot["refreshableSourceCount"] > 0 and snapshot["refreshedSourceCount"] == 0:
        return {"ok": False, "reason": "all_sources_failed", **common}
    if len(snapshot["nodes"]) > max_nodes:
        return {"ok": False, "reason": "node_quota_exceeded", "maxNodes": max_nodes, **common}
    if (
        resolve_node_name_filter(snapshot["nodes"], config.get("nodeNameFilter"))["effectiveCount"] == 0
        and not providers
    ):
        return {"ok": False, "reason": "empty_result", **common}
    refreshed = reconcile_node_name_references(
        {**config, "sources": snapshot["savedSources"]}, snapshot["nodes"], snapshot["renameMap"]
    )
    yaml_text = generate_clash_yaml(build_generate_options(refreshed, snapshot["nodes"], providers))
    return {"ok": True, "refreshedConfig": refreshed, "generatedYaml": yaml_text, **common}


def manual_refresh_failure(result: Json, max_nodes: int) -> tuple[int, str]:
    if result["reason"] == "all_sources_failed":
        return 502, "刷新失败：所有导入源均不可用，已保留旧快照。"
    if result["reason"] == "empty_result":
        return 404, "无可用节点：导入源不可用或解析失败。"
    return 403, f"已超过节点数量上限 ({result.get('maxNodes', max_nodes)})"


# ---- 自动更新失败策略 ----


def empty_auto_update_state() -> Json:
    return {
        "externalFailureCount": 0,
        "failureSourceState": None,
        "lastFailedAt": None,
        "lastAttemptedAt": None,
        "nodeQuotaFailureCount": 0,
        "lastNodeQuotaExceededAt": None,
        "lastNodeQuotaActual": None,
        "lastNodeQuotaLimit": None,
        "disabledAt": None,
        "disabledReason": None,
        "disabledPreviousInterval": None,
    }


def classify_failure(source: Json) -> tuple[bool, str]:
    """返回 (是否稳定的外部失败, 原因)；只有稳定失败会累计并最终停用自动更新。"""
    message = (source.get("errorMessage") or "").strip()
    public_reason = (source.get("publicReason") or "").strip()
    category = (source.get("errorCategory") or "").strip()
    text = f"{message}\n{public_reason}"
    lower = text.lower()
    status = source.get("httpStatus") or source.get("responseStatus") or extract_http_status(text)
    if "当前解析任务较多" in text or "服务暂时不可用，请稍后再试" in text:
        return False, "服务暂时不可用"
    if any(word in text for word in ("请求超时", "连接被重置", "连接被拒绝", "网络不可达")) or re.search(
        r"timeout|etimedout|econnreset|econnrefused|socket hang up", text, re.IGNORECASE
    ):
        return True, "订阅源网络链路失败"
    if isinstance(status, int):
        if 500 <= status < 600:
            return False, f"目标服务临时错误 HTTP {status}"
        if status == 408:
            return True, "订阅源请求超时 HTTP 408"
        if 400 <= status < 500:
            return True, f"目标订阅服务返回 HTTP {status}"
    if category in ("format", "parse") or re.search(
        r"yaml|json|parse|syntax|base64|格式|解析失败|未解析到可用节点|未导入该结果|客户端更新提示占位内容", lower
    ):
        return True, "订阅内容格式或解析失败"
    if category == "security" or any(
        word in text for word in ("URL 验证失败", "无效的 URL", "只支持 HTTP", "禁止访问", "内网")
    ):
        return True, "订阅 URL 不符合公网拉取要求"
    if (
        "域名解析失败" in text
        or re.search(r"enotfound|eai_again|dns", lower)
        or re.search(r"cert|certificate|altnames|tls_cert|has_expired", lower)
    ):
        return True, "订阅域名或证书异常"
    return False, "失败原因不满足稳定外部失败口径"


def _fingerprint(source: Json) -> str:
    raw = f"{(source.get('type') or '').strip()}\n{(source.get('content') or '').strip()}"
    return hashlib.sha256(raw.encode()).hexdigest()[:32]


def _parse_failure_state(raw: Any) -> Json:
    try:
        parsed = raw if is_record(raw) else json.loads(raw) if isinstance(raw, str) and raw.strip() else {}
    except ValueError:
        return {}
    out: Json = {}
    for source_id, streak in parsed.items() if is_record(parsed) else []:
        if not is_record(streak):
            continue
        count = streak.get("count")
        if (
            isinstance(count, int)
            and count > 0
            and all(
                isinstance(streak.get(k), str) and streak[k].strip() for k in ("fingerprint", "reason", "lastFailedAt")
            )
        ):
            out[source_id] = {k: streak[k] for k in ("count", "fingerprint", "reason", "lastFailedAt")}
    return out


def update_failure_state(previous_raw: Any, sources: list[Json], failed_sources: list[Json], failed_at: str) -> Json:
    previous = _parse_failure_state(previous_raw)
    failed_by_id = {(s.get("id") or "").strip() or _fingerprint(s): s for s in failed_sources}
    state: Json = {}
    updates: list[Json] = []
    for source in sources:
        source_id = (source.get("id") or "").strip() or _fingerprint(source)
        failed = failed_by_id.get(source_id)
        if not failed:
            continue
        stable, reason = classify_failure(failed)
        if not stable:
            updates.append({"sourceId": source_id, "count": 0, "stable": False, "reason": reason})
            continue
        fingerprint = _fingerprint(source)
        prior = previous.get(source_id)
        count = (prior["count"] if prior and prior["fingerprint"] == fingerprint else 0) + 1
        state[source_id] = {"count": count, "fingerprint": fingerprint, "reason": reason, "lastFailedAt": failed_at}
        updates.append({"sourceId": source_id, "count": count, "stable": True, "reason": reason})
    stable_updates = [u for u in updates if u["stable"]]
    disable = max(
        (u for u in stable_updates if u["count"] >= AUTO_UPDATE_EXTERNAL_FAILURE_THRESHOLD),
        key=lambda u: u["count"],
        default=None,
    )
    return {
        "serialized": json.dumps(state, ensure_ascii=False) if state else None,
        "maxFailureCount": max((s["count"] for s in state.values()), default=0),
        "stableFailedSources": stable_updates,
        "failedSources": updates,
        "disableSource": disable,
        "shouldDisable": disable is not None,
    }


def failure_analysis(current_state: Json, snapshot: Json, failed_at: str) -> tuple[Json | None, str]:
    refreshable = [s for s in snapshot["savedSources"] if not (s["type"] == "url" and s.get("useProxyProviders"))]
    failure = (
        update_failure_state(current_state.get("failureSourceState"), refreshable, snapshot["failedSources"], failed_at)
        if snapshot["failedSourceCount"] > 0
        else None
    )
    reason = "缺少失败源明细"
    if failure:
        first = (
            failure["disableSource"]
            or next(iter(failure["stableFailedSources"]), None)
            or next(iter(failure["failedSources"]), None)
        )
        reason = first["reason"] if first else reason
    return failure, reason


def next_auto_update_state(
    failure: Json | None,
    attempted_at: str,
    previous_interval: int | None,
    current: Json | None = None,
    preserve_quota: bool = False,
    failed_at: str | None = None,
) -> Json:
    count = failure["maxFailureCount"] if failure else 0
    disable = bool(failure and failure["shouldDisable"])
    marked = failed_at or attempted_at
    quota_keys = ("nodeQuotaFailureCount", "lastNodeQuotaExceededAt", "lastNodeQuotaActual", "lastNodeQuotaLimit")
    base = empty_auto_update_state()
    quota = {k: (current or base)[k] for k in quota_keys} if preserve_quota else {k: base[k] for k in quota_keys}
    return {
        **base,
        **quota,
        "externalFailureCount": count,
        "failureSourceState": failure["serialized"] if failure else None,
        "lastFailedAt": marked if count > 0 else None,
        "lastAttemptedAt": attempted_at,
        "disabledAt": marked if disable else None,
        "disabledReason": AUTO_UPDATE_DISABLED_REASON if disable else None,
        "disabledPreviousInterval": previous_interval if disable else None,
    }


def quota_exceeded_state(
    current: Json, attempted_at: str, actual: int, limit: int, previous_interval: int | None
) -> Json:
    count = max(0, current["nodeQuotaFailureCount"]) + 1
    disable = count >= AUTO_UPDATE_NODE_QUOTA_FAILURE_THRESHOLD
    return {
        **current,
        "lastAttemptedAt": attempted_at,
        "nodeQuotaFailureCount": count,
        "lastNodeQuotaExceededAt": attempted_at,
        "lastNodeQuotaActual": actual,
        "lastNodeQuotaLimit": limit,
        "disabledAt": attempted_at if disable else None,
        "disabledReason": AUTO_UPDATE_NODE_QUOTA_DISABLED_REASON if disable else None,
        "disabledPreviousInterval": previous_interval if disable else None,
    }


def is_auto_update_due(
    created_at: datetime,
    last_updated_at: datetime | None,
    last_attempted_at: datetime | None,
    now: datetime,
    interval_seconds: int,
) -> bool:
    """按创建时间对齐的时间桶判断：当前桶晚于最后一次更新/尝试所在的桶即到期。"""
    interval = max(1, math.floor(interval_seconds))
    last_mark = max(t for t in (created_at, last_updated_at, last_attempted_at) if t is not None)
    current_bucket = math.floor((now - created_at).total_seconds() / interval)
    last_bucket = math.floor((last_mark - created_at).total_seconds() / interval)
    return current_bucket > last_bucket
