"""One runtime timezone for the backend and PostgreSQL connections."""

import os
import re
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DEFAULT_TIMEZONE = "Asia/Shanghai"


def runtime_timezone(timezone_name: str | None = None) -> ZoneInfo:
    name = timezone_name or os.environ.get("TZ") or DEFAULT_TIMEZONE
    # Also safe to pass as one libpq startup option without whitespace/option injection.
    if not re.fullmatch(r"[A-Za-z0-9_+/-]+", name):
        raise ValueError("TZ 必须为有效的 IANA 时区名称，例如 Asia/Shanghai")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("TZ 时区无效或系统缺少时区数据；默认使用 Asia/Shanghai，请检查 TZ 与 tzdata") from None


def configure_timezone(timezone_name: str | None = None) -> None:
    zone = runtime_timezone(timezone_name)
    os.environ["TZ"] = zone.key
    if hasattr(time, "tzset"):
        time.tzset()
