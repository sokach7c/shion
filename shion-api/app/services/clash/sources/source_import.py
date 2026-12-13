"""URL 订阅导入：多 User-Agent 协商取最完整快照，并补充 userinfo 头。"""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Awaitable, Callable
from typing import Any

from app.parsers import parse_subscription
from app.parsers.canonical import CLIENT_UPDATE_PLACEHOLDER_ERROR, is_client_update_placeholder
from app.parsers.mihomo import is_supported_node, sanitize_node, stable_json
from app.parsers.nodes import is_subscription_info_node_name
from app.parsers.util import Json, is_record
from app.services.clash.builder.subscription_config import try_normalize_subscription_url
from app.services.clash.sources.fetcher import FetchResult
from app.services.clash.sources.import_error import create_error_info, error_info_from_text, sanitize_public_error_text

IMPORT_USER_AGENTS = (
    "v2rayN/7.20.4",
    "mihomo/1.19.24",
    "clash-verge/v2.5.2",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
)
MAX_PROFILE_REQUESTS = 4
NEGOTIATION_MAX_SECONDS = 60.0
CONTENT_TIMEOUT = 15.0
CONTENT_MAX_BYTES = 10 * 1024 * 1024
USERINFO_TIMEOUT = 8.0
USERINFO_MAX_BYTES = 256 * 1024
_COMPARE_BUDGET = 100_000

FetchText = Callable[..., Awaitable[FetchResult]]


# ---- 快照比较 ----


def _placeholder_only(nodes: list[Json]) -> bool:
    return len(nodes) == 1 and is_client_update_placeholder(nodes[0])


def _node_fields(node: Json) -> tuple[str, dict[str, str]] | None:
    if is_subscription_info_node_name(node.get("name") or ""):
        return None
    runtime = sanitize_node(node)
    if not is_supported_node(runtime):
        return None
    fields: dict[str, str] = {}

    def visit(value: Any, path: str) -> None:
        if value is None or value == "":
            return
        if isinstance(value, dict):
            for key, child in value.items():
                if not key.startswith("_") and (path != "" or key != "name"):
                    visit(child, f"{path}/{key}")
        elif isinstance(value, list):
            for index, child in enumerate(value):
                visit(child, f"{path}/{index}")
        else:
            fields[path] = stable_json(value)

    visit(runtime, "")
    peers = runtime.get("peers")
    anchor = stable_json(
        {
            "type": runtime.get("type"),
            "server": runtime.get("server"),
            "port": runtime.get("port"),
            "peers": [{"server": p.get("server"), "port": p.get("port")} for p in peers if is_record(p)]
            if isinstance(peers, list)
            else peers,
            "port-range": runtime.get("port-range"),
        }
    )
    return anchor, fields


def _summarize(parsed: Json) -> Json:
    unique: dict[str, tuple[str, dict[str, str]]] = {}
    protocols: set[str] = set()
    nodes = [] if _placeholder_only(parsed["nodes"]) else parsed["nodes"]
    for node in nodes:
        record = _node_fields(node)
        if not record:
            continue
        unique[stable_json(sorted(record[1].items()))] = record
        node_type = str(node.get("type"))
        protocols.add(node_type if re.fullmatch(r"[a-z][a-z0-9-]{0,31}", node_type) else "unknown")
    items = list(unique.values())
    return {
        "nodes": items,
        "protocols": sorted(protocols),
        "fieldCount": sum(len(fields) for _, fields in items),
        "errors": len(parsed.get("errors") or []),
    }


def _is_subset(left: dict[str, str], right: dict[str, str]) -> bool:
    return all(right.get(path) == value for path, value in left.items())


def _covers(left: Json, right: Json) -> bool:
    if len(left["nodes"]) > len(right["nodes"]):
        return False
    groups: dict[str, list[dict[str, str]]] = {}
    for anchor, fields in right["nodes"]:
        groups.setdefault(anchor, []).append(fields)
    for group in groups.values():
        group.sort(key=len)
    comparisons = 0
    # 需要一一对应的超集节点；匹配成本过高时保守判定为不覆盖
    for anchor, fields in sorted(left["nodes"], key=lambda item: -len(item[1])):
        group = groups.get(anchor) or []
        found = -1
        for index, other in enumerate(group):
            comparisons += 1
            if comparisons > _COMPARE_BUDGET:
                return False
            if _is_subset(fields, other):
                found = index
                break
        if found < 0:
            return False
        group.pop(found)
    return True


def has_usable_snapshot(parsed: Json) -> bool:
    return not _placeholder_only(parsed["nodes"]) and any(_node_fields(node) for node in parsed["nodes"])


def compare_snapshots(current: Json, nxt: Json) -> Json:
    a, b = _summarize(current), _summarize(nxt)
    a_covered, b_covered = _covers(a, b), _covers(b, a)
    by_anchor: dict[str, list[dict[str, str]]] = {}
    for anchor, fields in b["nodes"]:
        by_anchor.setdefault(anchor, []).append(fields)
    budget = [0]

    def conflicts(anchor: str, fields: dict[str, str]) -> bool:
        peers = by_anchor.get(anchor)
        if not peers:
            return False
        for other in peers:
            budget[0] += 1
            if budget[0] > _COMPARE_BUDGET or _is_subset(fields, other) or _is_subset(other, fields):
                return False
        return True

    conflicting = sum(1 for anchor, fields in a["nodes"] if conflicts(anchor, fields))
    if a_covered and b_covered:
        relation = "equivalent"
    elif a_covered:
        relation = "next-superset"
    elif b_covered:
        relation = "current-superset"
    else:
        relation = "field-conflict" if conflicting else "divergent"
    selected = "current"
    if relation == "next-superset":
        selected = "next"
    elif relation == "equivalent":
        selected = "next" if b["errors"] < a["errors"] else "current"
    elif relation in ("divergent", "field-conflict"):
        rank_a = [len(a["nodes"]), len(a["protocols"]), a["fieldCount"], -a["errors"]]
        rank_b = [len(b["nodes"]), len(b["protocols"]), b["fieldCount"], -b["errors"]]
        if rank_b > rank_a:
            selected = "next"
    return {
        "relation": relation,
        "selected": selected,
        "currentNodeCount": len(a["nodes"]),
        "nextNodeCount": len(b["nodes"]),
        "currentProtocols": a["protocols"],
        "nextProtocols": b["protocols"],
        "conflictingNodeCount": conflicting,
    }


# ---- 导入 ----


def _failure(error: str, error_info: Json, status: int | None = None, public_reason: str | None = None) -> Json:
    return {
        "ok": False,
        "error": error,
        "errorInfo": error_info,
        "responseStatus": status,
        "publicReason": public_reason,
    }


def _attempt_failure(attempt: Json | None, fallback: str = "获取 url 失败") -> Json:
    if attempt is None:
        return _failure(fallback, error_info_from_text(fallback))
    if not attempt["ok"]:
        message = sanitize_public_error_text(attempt["error"]) or fallback
        return _failure(
            message,
            attempt.get("errorInfo") or error_info_from_text(message, attempt.get("status")),
            attempt.get("status"),
            attempt.get("publicReason"),
        )
    parsed = attempt["parsed"]
    parse_error = "订阅内容解析失败" if parsed["errors"] else "未解析到有效节点"
    placeholder = CLIENT_UPDATE_PLACEHOLDER_ERROR in parsed["errors"] or _placeholder_only(parsed["nodes"])
    message = "订阅服务返回了客户端更新提示占位内容，未导入该结果" if placeholder else parse_error
    return _failure(message, create_error_info("parse", message, parse_error))


def _usable(attempt: Json) -> bool:
    return attempt["ok"] and has_usable_snapshot(attempt["parsed"])


def _pick_better(current: Json | None, nxt: Json, diagnostics: list[Json]) -> Json:
    if current is None:
        return nxt
    comparison = compare_snapshots(current["parsed"], nxt["parsed"]) if current["ok"] and nxt["ok"] else None
    if comparison:
        diagnostics.append(comparison)
    if _usable(current) != _usable(nxt):
        return nxt if _usable(nxt) else current
    if current["ok"] != nxt["ok"]:
        return nxt if nxt["ok"] else current
    if not current["ok"]:
        return current
    return nxt if comparison and comparison["selected"] == "next" else current


async def import_from_url(
    url: str,
    fetch_text: FetchText,
    *,
    userinfo_url: str | None = None,
    userinfo_user_agent: str | None = None,
    user_agents: tuple[str, ...] | None = None,
) -> Json:
    """返回 {ok, content, headers, parsedNodes, parseErrors, diagnostics} 或失败结构。

    user_agents 默认按 IMPORT_USER_AGENTS 依次协商；经节点拉取时固定为单个 mihomo UA。
    """
    normalized = try_normalize_subscription_url(url)
    if not normalized:
        return _failure("无效的 url 格式", create_error_info("format", "无效的 url 格式"))
    if not normalized.lower().startswith(("http://", "https://")):
        return _failure("只支持 HTTP/HTTPS url", create_error_info("format", "只支持 HTTP/HTTPS url"))

    deadline = time.monotonic() + min(CONTENT_TIMEOUT * MAX_PROFILE_REQUESTS, NEGOTIATION_MAX_SECONDS)

    def remaining() -> float:
        return max(0.0, min(CONTENT_TIMEOUT, deadline - time.monotonic()))

    diagnostics: list[Json] = []
    best: Json | None = None
    for user_agent in (user_agents or IMPORT_USER_AGENTS)[:MAX_PROFILE_REQUESTS]:
        timeout = remaining()
        if timeout <= 0:
            break
        response = await fetch_text(
            normalized, user_agent=user_agent, purpose="content", timeout=timeout, max_bytes=CONTENT_MAX_BYTES
        )
        if response.ok:
            attempt = {
                "ok": True,
                "content": response.content,
                "headers": response.headers,
                "parsed": await asyncio.to_thread(parse_subscription, response.content),
            }
        else:
            attempt = {
                "ok": False,
                "error": sanitize_public_error_text(response.error) or "获取 url 失败",
                "errorInfo": response.error_info,
                "status": response.status,
                "publicReason": response.public_reason,
            }
        best = await asyncio.to_thread(_pick_better, best, attempt, diagnostics)

    if best is None or not _usable(best):
        return _attempt_failure(best)

    headers = dict(best["headers"])
    if (userinfo_url or userinfo_user_agent) and remaining() > 0:
        target = try_normalize_subscription_url(userinfo_url or normalized)
        if target:
            extra = await fetch_text(
                target,
                user_agent=(userinfo_user_agent or "").strip() or IMPORT_USER_AGENTS[0],
                purpose="userinfo",
                timeout=min(remaining(), USERINFO_TIMEOUT),
                max_bytes=USERINFO_MAX_BYTES,
            )
            if extra.ok:
                headers.update(extra.headers)
    return {
        "ok": True,
        "content": best["content"],
        "headers": headers,
        "parsedNodes": best["parsed"]["nodes"],
        "parseErrors": best["parsed"]["errors"],
        "diagnostics": diagnostics,
    }


async def fetch_userinfo_headers(source: Json, fetch_text: FetchText) -> dict[str, str] | None:
    if not source.get("userinfoUrl") and not source.get("userinfoUserAgent"):
        return None
    response = await fetch_text(
        source.get("userinfoUrl") or source["content"],
        user_agent=(source.get("userinfoUserAgent") or "").strip() or IMPORT_USER_AGENTS[0],
        purpose="userinfo",
        timeout=USERINFO_TIMEOUT,
        max_bytes=USERINFO_MAX_BYTES,
    )
    return response.headers if response.ok else None
