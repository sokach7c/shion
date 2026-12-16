"""Business time ranges and exact numeric representation."""

import time
from datetime import UTC, datetime
from decimal import Decimal

from app.common.errors import Invalid
from app.models.storage_types import parse_utc, utc_timestamp

DAY = 86400000
HOUR = 3600000
MAX_RANGE_MS = 365 * DAY
STORAGE_STEPS = (60000, 300000, HOUR, DAY)
QUERY_STEPS = (60000, 300000, 900000, 1800000, HOUR, 2 * HOUR, 4 * HOUR, DAY)
RANGES = {
    "1h": (HOUR, 60000),
    "6h": (6 * HOUR, 300000),
    "24h": (DAY, 900000),
    "3d": (3 * DAY, HOUR),
    "7d": (7 * DAY, 2 * HOUR),
    "30d": (30 * DAY, 4 * HOUR),
}


def storage_resolution(step: int) -> int:
    """Largest materialized rollup step that divides the requested chart window."""
    return max(candidate for candidate in STORAGE_STEPS if candidate <= step and step % candidate == 0)


def choose_step(span_ms: int) -> int:
    """Pick a chart resolution before applying storage retention limits."""
    if span_ms <= 90 * 60000:
        return 60000
    if span_ms <= 8 * HOUR:
        return 300000
    if span_ms <= 28 * HOUR:
        return 900000
    if span_ms <= 48 * HOUR:
        return 1800000
    if span_ms <= 4 * DAY:
        return HOUR
    if span_ms <= 7 * DAY:
        return 2 * HOUR
    if span_ms <= 30 * DAY:
        return 4 * HOUR
    return DAY


def ms(value):
    if isinstance(value, str):
        value = parse_utc(value)
    return int(value.timestamp() * 1000)


def stamp(value):
    return utc_timestamp(datetime.fromtimestamp(value / 1000, UTC))


def resolve_window(range_name, start=None, end=None, *, now_ms=None, storage=None, min_step=0):
    """Resolve preset or custom [start, end) window capped at 365 days.

    Returns `(start_ms, end_ms, step_ms, range_label)`.
    """
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    if (start is None) != (end is None):
        raise Invalid("自定义时间范围需要同时提供开始和结束时间")
    if start is not None and end is not None:
        start_ms, end_ms = ms(start), ms(end)
        if start_ms >= end_ms:
            raise Invalid("开始时间必须早于结束时间")
        if end_ms > now + 30000:
            raise Invalid("查询结束时间不能位于未来")
        span = end_ms - start_ms
        if span > MAX_RANGE_MS:
            raise Invalid("时间范围最多 365 天")
        step = choose_step(span)
        range_name = "custom"
    else:
        span, step = RANGES[range_name]
        start_ms, end_ms = now - span, now
    if min_step > step:
        promoted = next((candidate for candidate in QUERY_STEPS if candidate >= min_step), DAY)
        if range_name != "custom" or promoted <= span:
            step = promoted
    if storage is not None:
        age = now - start_ms
        if age > storage.minute_retention_minutes * 60000:
            step = max(step, 300000)
        if age > storage.five_minute_retention_minutes * 60000:
            step = max(step, HOUR)
        if age > storage.hour_retention_hours * HOUR:
            step = DAY
    if range_name != "custom":
        return now // step * step - max(0, span - step), now, step, range_name
    start_ms = start_ms // step * step
    end_ms = aligned_end(end_ms, now, storage_resolution(step))
    if end_ms <= start_ms:
        raise Invalid("所选范围未覆盖完整的历史桶，请扩大时间范围")
    return start_ms, end_ms, step, range_name


def aligned_end(end, now, resolution):
    return end if end >= now - 30000 else end // resolution * resolution


def numeric(value):
    return format(value, "f") if isinstance(value, Decimal) else str(value) if value is not None else None


def split_interval(start, end, step, up, down, offset=0):
    """Exact integer conservation, even across bucket/day boundaries."""
    duration = end - start
    remaining_up, remaining_down = up, down
    cursor = start
    while cursor < end:
        bucket = (cursor + offset) // step * step - offset
        stop = min(end, bucket + step)
        span = stop - cursor
        u = remaining_up if stop == end else up * span // duration
        d = remaining_down if stop == end else down * span // duration
        remaining_up -= u
        remaining_down -= d
        yield bucket, span, u, d
        cursor = stop


def sample_seconds(settings, group, multiplier=1):
    if group == "probe":
        return settings["probe_interval_seconds"]
    if group == "system" or (group == "network" and multiplier == 2):
        period = settings["system_interval_seconds"]
        return max(60, period) if multiplier == 4 else period
    return settings["speed_interval_seconds"]


def observation_seconds(settings, group, multiplier=1):
    return max(settings["report_interval_seconds"], sample_seconds(settings, group, multiplier))
