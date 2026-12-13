"""subscription-userinfo / 订阅响应信息：解析、校验、节点名提示回填与多订阅聚合。"""

from __future__ import annotations

import math
import re
from typing import Any
from urllib.parse import unquote

from app.common.urls import http_url
from app.parsers.util import Json, parse_date_like_seconds

MIN_EXPIRE_SECONDS = 946684800  # 2000-01-01
MAX_EXPIRE_SECONDS = 253402300799  # 9999-12-31T23:59:59Z

MIN_AUTO_UPDATE_INTERVAL_SECONDS_DEFAULT = 12 * 3600
MIN_AUTO_UPDATE_INTERVAL_SECONDS_ADMIN = 3600
AUTO_UPDATE_NODE_QUOTA_FAILURE_THRESHOLD = 3
AUTO_UPDATE_NODE_QUOTA_DISABLED_REASON = "节点数连续超过配额"

MAX_TRAFFIC = 2**63 - 1
_NUMERIC_RE = re.compile(r"^[0-9]{1,19}(?:\.[0-9]{1,9})?(?:e[+-]?[0-9]{1,3})?$", re.IGNORECASE)
_BYTES_RE = re.compile(r"(?<![\d.])([0-9]{1,19}(?:\.[0-9]{1,9})?)[ \t]{0,16}(B|KB|MB|GB|TB|PB)\b", re.IGNORECASE)
_BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"]
_TRAFFIC_KEYS = ("upload", "download", "total")


def min_auto_update_interval_seconds(is_admin: bool) -> int:
    return MIN_AUTO_UPDATE_INTERVAL_SECONDS_ADMIN if is_admin else MIN_AUTO_UPDATE_INTERVAL_SECONDS_DEFAULT


def _non_negative(value: Any) -> bool:
    return type(value) in (int, float) and 0 <= value <= MAX_TRAFFIC


def _decode(value: str) -> str:
    try:
        return unquote(value, errors="strict")
    except UnicodeDecodeError:
        return value


def normalize_expire_seconds(value: Any) -> int | None:
    if not _non_negative(value):
        return None
    integer = math.floor(value)
    if MIN_EXPIRE_SECONDS < integer <= MAX_EXPIRE_SECONDS:
        return integer
    if MIN_EXPIRE_SECONDS * 1000 < integer <= MAX_EXPIRE_SECONDS * 1000:
        return integer // 1000
    return None


def _valid_expire(value: Any) -> bool:
    return _non_negative(value) and normalize_expire_seconds(value) == value


def parse_subscription_user_info(header: str) -> Json:
    info: dict[str, int] = {}
    for part in header.split(";"):
        pieces = [piece.strip() for piece in part.strip().split("=")]
        key = pieces[0]
        value = _decode(pieces[1]) if len(pieces) > 1 else ""
        if not key or not value:
            continue
        if _NUMERIC_RE.match(value):
            numeric = int(value) if value.isdecimal() else float(value)
            if _non_negative(numeric):
                normalized = normalize_expire_seconds(numeric) if key == "expire" else math.floor(numeric)
                if normalized is not None:
                    info[key] = normalized
                continue
        if key == "expire":
            ts = parse_date_like_seconds(value)
            if ts is not None:
                info[key] = ts
    return {key: info[key] for key in (*_TRAFFIC_KEYS, "expire") if key in info}


def normalize_user_info(info: Any) -> Json:
    if not isinstance(info, dict):
        return {}
    out: Json = {key: int(info[key]) for key in _TRAFFIC_KEYS if _non_negative(info.get(key))}
    expire = normalize_expire_seconds(info.get("expire"))
    if expire is not None:
        out["expire"] = expire
    return out


def has_user_info(info: Any) -> bool:
    return isinstance(info, dict) and any(_non_negative(info.get(key)) for key in (*_TRAFFIC_KEYS, "expire"))


def _meaningful_snapshot(info: Json) -> bool:
    return info.get("total", 0) > 1024 or info.get("upload", 0) + info.get("download", 0) > 1024


def _invalid_snapshot(info: Json) -> bool:
    total = info.get("total")
    used = info.get("upload", 0) + info.get("download", 0)
    if isinstance(total, (int, float)) and total > 0:
        return (total <= 1024 and used <= 1024) or used > total
    return False


def _labeled_value(text: str, labels: tuple[str, ...]) -> str | None:
    normalized = text.strip()
    for label in labels:
        index = normalized.find(label)
        if index < 0:
            continue
        match = re.match(r"^\s*[:：]\s*(.+)$", normalized[index + len(label) :])
        if match and match.group(1).strip():
            return match.group(1).strip()
    return None


def _human_bytes(text: str) -> int | None:
    if len(text) > 512:
        return None
    match = _BYTES_RE.search(text)
    if not match:
        return None
    amount = round(float(match.group(1)) * 1024 ** _BYTE_UNITS.index(match.group(2).upper()))
    return amount if amount <= MAX_TRAFFIC else None


def _node_hints(nodes: list[Json]) -> Json:
    hints: Json = {}
    specs = (
        ("remainingBytes", ("剩余流量", "剩余订阅流量"), _human_bytes),
        ("usedBytes", ("已用流量", "已使用流量", "累计已用", "累计使用"), _human_bytes),
        ("totalBytes", ("总流量", "套餐流量", "流量上限", "总量"), _human_bytes),
        ("expire", ("套餐到期", "订阅到期", "到期时间", "过期时间"), parse_date_like_seconds),
    )
    for node in nodes:
        name = node["name"].strip() if isinstance(node, dict) and isinstance(node.get("name"), str) else ""
        if not name or len(name) > 512:
            continue
        for key, labels, convert in specs:
            if key in hints:
                continue
            raw = _labeled_value(name, labels)
            value = convert(raw) if raw else None
            if value is not None:
                hints[key] = value
    return hints


def _traffic_from_hints(base: Json, hints: Json) -> Json:
    total = hints.get("totalBytes")
    if total is None and base.get("total", 0) > 1024:
        total = base["total"]
    used = hints.get("usedBytes")
    if total is not None:
        if used is not None:
            return {"upload": used, "download": 0, "total": total}
        if hints.get("remainingBytes") is not None:
            return {"upload": max(total - hints["remainingBytes"], 0), "download": 0, "total": total}
    if used is not None:
        return {"upload": used, "download": 0}
    return {}


def resolve_subscription_user_info(info: Any, nodes: list[Json] | None = None) -> Json:
    """用节点名中的“剩余流量/套餐到期”等提示修正缺失或明显无效的 userinfo。"""
    normalized = normalize_user_info(info)
    hints = _node_hints(nodes or [])
    out = dict(normalized)
    usable_hints = any(hints.get(key, 0) > 1024 for key in ("totalBytes", "usedBytes", "remainingBytes"))
    if usable_hints:
        if not _meaningful_snapshot(normalized) or _invalid_snapshot(normalized):
            for key in _TRAFFIC_KEYS:
                out.pop(key, None)
            out.update(normalize_user_info(_traffic_from_hints(normalized, hints)))
    elif _invalid_snapshot(normalized):
        for key in _TRAFFIC_KEYS:
            out.pop(key, None)
    if not _valid_expire(out.get("expire")) and _valid_expire(hints.get("expire")):
        out["expire"] = hints["expire"]
    return out


def merge_subscription_user_info(target: Json, patch: Any) -> Json:
    """多订阅聚合：流量求和，到期取最早。"""
    normalized = normalize_user_info(patch)
    for key in _TRAFFIC_KEYS:
        if key in normalized:
            target[key] = min(MAX_TRAFFIC, target.get(key, 0) + normalized[key])
    if _valid_expire(normalized.get("expire")):
        current = target.get("expire")
        target["expire"] = min(current, normalized["expire"]) if _non_negative(current) else normalized["expire"]
    return target


def format_user_info_header(info: Json) -> str:
    return "; ".join(f"{key}={int(info[key])}" for key in (*_TRAFFIC_KEYS, "expire") if _non_negative(info.get(key)))


# ---- 响应信息（profile-web-page-url / plan-name） ----


def _header_text(value: Any, max_length: int) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"[\r\n]+", " ", value).strip()
    return normalized[:max_length] or None


def _profile_url(value: Any) -> str | None:
    text = _header_text(value, 1024)
    if not text:
        return None
    try:
        return http_url(text, allow_fragment=True) or None
    except ValueError:
        return None


def normalize_response_info(raw: Any) -> Json | None:
    if not isinstance(raw, dict):
        return None
    out = normalize_user_info(raw)
    url = _profile_url(raw.get("profileWebPageUrl", raw.get("profile-web-page-url")))
    if url:
        out["profileWebPageUrl"] = url
    plan = _header_text(raw.get("planName", raw.get("plan-name")), 200)
    if plan:
        out["planName"] = plan
    return out or None


def pick_response_info_from_headers(headers: dict[str, str] | None) -> Json:
    headers = headers or {}
    return (
        normalize_response_info(
            {"profile-web-page-url": headers.get("profile-web-page-url"), "plan-name": headers.get("plan-name")}
        )
        or {}
    )


def resolve_client_update_interval_seconds(cache_expiry: Any, auto_update_interval: Any, is_admin: bool) -> int:
    values = [min_auto_update_interval_seconds(is_admin)]
    for value in (cache_expiry, auto_update_interval):
        if _non_negative(value) and value > 0:
            values.append(math.floor(value))
    return max(values)
