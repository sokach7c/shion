"""Bounded failure throttling with sanitized, actionable diagnostics."""

import time
import unicodedata

from loguru import logger

from app.common.errors import AgentResponseError, ServiceError
from app.core.logging import redact


def safe_detail(value: str, limit: int = 240) -> str:
    return " ".join("".join(c if not unicodedata.category(c).startswith("C") else " " for c in redact(value)).split())[
        :limit
    ]


class FailureThrottler:
    def __init__(self, limit=4096, interval=60, ttl=3600):
        self.limit, self.interval = limit, interval
        self.ttl = ttl
        self._entries = {}

    def expire(self, now):
        for key, record in tuple(self._entries.items()):
            if now - record.get("last_seen", record.get("since", now)) >= self.ttl:
                self._entries.pop(key, None)

    @property
    def entries(self):
        self.expire(time.monotonic())
        return self._entries

    def failed(self, key, stage, error):

        now = time.monotonic()
        self.expire(now)
        if key not in self._entries:
            if len(self._entries) >= self.limit:
                self._entries.pop(next(iter(self._entries)))
            self._entries[key] = {"since": now, "logged": -self.interval, "attempts": 0}
        record = self._entries[key]
        code = (
            error.code
            if isinstance(error, ServiceError)
            else "transport_error"
            if isinstance(error, (ConnectionError, TimeoutError))
            else "invalid_sync_data"
        )
        warn = now - record["logged"] >= self.interval or record.get("code") != code
        detail = safe_detail(error.detail) if isinstance(error, ServiceError) else ""
        status = error.status if isinstance(error, AgentResponseError) else None
        record.update(
            stage=stage, code=code, detail=detail, status=status, last_seen=now, attempts=record["attempts"] + 1
        )
        diagnostic_logger = (
            logger
            if isinstance(error, (ServiceError, ConnectionError, TimeoutError)) or not warn
            else logger.opt(exception=error)
        )
        diagnostic_logger.log(
            "WARNING" if warn else "DEBUG",
            "同步未确认 key={} stage={} code={} error_type={} attempts={} detail={} status={}",
            key,
            stage,
            code,
            type(error).__name__,
            record["attempts"],
            detail,
            status,
        )
        if warn:
            record["logged"] = now

    def recovered(self, key):
        self.expire(time.monotonic())
        if record := self._entries.pop(key, None):
            logger.info(
                "同步恢复 key={} attempts={} duration_ms={}",
                key,
                record["attempts"],
                int((time.monotonic() - record["since"]) * 1000),
            )
