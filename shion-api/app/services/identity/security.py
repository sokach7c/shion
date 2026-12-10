"""单主控登录限流；仅保存设置，不持久化 IP 或账号访问计数。"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.core.database import Database

import asyncio
import hashlib
import math
import time
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from ipaddress import ip_address

import app.services.system.settings as _system_settings
from app.common.errors import RateLimited
from app.schemas.system_settings import SecuritySettings

PUBLIC_HEADERS = {"Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"}


def source_key(client: str) -> str:
    try:
        address = ip_address(client)
        return str(getattr(address, "ipv4_mapped", None) or address)
    except ValueError:
        return "unknown"


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def reject(seconds: float, *, public: bool = False):
    raise RateLimited(
        "外链访问过于频繁，请稍后重试" if public else "登录尝试过于频繁，请稍后重试",
        headers={**PUBLIC_HEADERS, "Retry-After": str(max(1, math.ceil(seconds)))},
    )


@dataclass
class LoginBucket:
    failures: deque = field(default_factory=deque)
    pending: int = 0
    blocked_until: float = 0
    last_started: float = 0


class SecurityState:
    def __init__(self, settings: Database):
        self.settings = settings
        self.config = SecuritySettings()
        self.save_lock = asyncio.Lock()
        self.login_buckets: OrderedDict[str, LoginBucket] = OrderedDict()
        self.login_entries = 0
        self.login_pending = 0
        self.last_cleanup = 0
        self.hits: OrderedDict[str, deque] = OrderedDict()
        self.hit_entries = 0

    async def initialize(self):
        self.config = await _system_settings.read_setting(self.settings, "security.access", SecuritySettings)

    async def update(self, config: SecuritySettings):
        async with self.save_lock:
            await _system_settings.write_setting(self.settings, "security.access", config)
            self.config = config
        return config.model_dump()

    def _prune(self, bucket, now):
        while bucket.failures and bucket.failures[0] <= now - 900:
            bucket.failures.popleft()
            self.login_entries -= 1

    def begin_login(self, client, username):
        config = self.config
        if not config.login_enabled:
            return None
        now = time.monotonic()
        if now - self.last_cleanup >= 30 or self.login_entries >= 30000:
            for key, bucket in list(self.login_buckets.items()):
                self._prune(bucket, now)
                if not bucket.failures and not bucket.pending and bucket.blocked_until <= now:
                    del self.login_buckets[key]
            self.last_cleanup = now
        ip = source_key(client)
        account = digest(username.lower())
        keys = ("ip:" + ip, "pair:" + digest(ip + ":" + account), "account:" + account)
        buckets = tuple(self.login_buckets.get(key) or LoginBucket() for key in keys)
        for bucket in buckets:
            self._prune(bucket, now)
        for bucket, maximum in zip(buckets[:2], (config.login_ip_failures, config.login_pair_failures)):
            if bucket.blocked_until > now:
                reject(bucket.blocked_until - now)
            if len(bucket.failures) + bucket.pending >= maximum:
                # In-flight checks reserve capacity but do not create failed attempts.
                reject(1 if bucket.pending else bucket.failures[0] + 900 - now)
        account_bucket = buckets[2]
        if len(account_bucket.failures) + account_bucket.pending >= config.login_account_failures:
            if account_bucket.last_started + 60 > now:
                reject(account_bucket.last_started + 60 - now)
        if self.login_pending >= 32:
            reject(1)

        def full():
            return (
                self.login_entries + 3 > 30000
                or len(self.login_buckets) + sum(key not in self.login_buckets for key in keys) > 10000
            )

        if full():
            # Reclaim every expired entry before sacrificing a live LRU entry.
            for key, bucket in list(self.login_buckets.items()):
                self._prune(bucket, now)
                if key not in keys and not bucket.failures and not bucket.pending and bucket.blocked_until <= now:
                    del self.login_buckets[key]
            for key, bucket in list(self.login_buckets.items()):
                if not full():
                    break
                throttled_account = key.startswith("account:") and (
                    len(bucket.failures) >= config.login_account_failures and bucket.last_started + 60 > now
                )
                if key not in keys and not bucket.pending and bucket.blocked_until <= now and not throttled_account:
                    self.login_entries -= len(bucket.failures)
                    del self.login_buckets[key]
            if full():
                reject(60)
        for key, bucket in zip(keys, buckets):
            self.login_buckets[key] = bucket
            self.login_buckets.move_to_end(key)
            bucket.pending += 1
            bucket.last_started = now
        self.login_entries += 3
        self.login_pending += 1
        return buckets, config

    def finish_login(self, attempt, outcome):
        if attempt is None:
            return
        buckets, config = attempt
        now = time.monotonic()
        self.login_pending -= 1
        for index, bucket in enumerate(buckets):
            bucket.pending -= 1
            self.login_entries -= 1
            self._prune(bucket, now)
            if outcome == "failed":
                bucket.failures.append(now)
                self.login_entries += 1
                if index < 2:
                    maximum = config.login_ip_failures if index == 0 else config.login_pair_failures
                    if len(bucket.failures) >= maximum and bucket.blocked_until <= now:
                        bucket.blocked_until = now + 900
            elif outcome == "success" and index == 1:
                # A successful password clears this pair only, never other IP/account failures.
                self.login_entries -= len(bucket.failures)
                bucket.failures.clear()
                bucket.blocked_until = 0

    def _hit(self, key: str, maximum: int, now: float) -> None:
        while self.hits:
            first = next(iter(self.hits))
            if self.hits[first][-1] > now - 60:
                break
            self.hit_entries -= len(self.hits.popitem(last=False)[1])
        hits = self.hits.get(key)
        if hits is not None:
            while hits and hits[0] <= now - 60:
                hits.popleft()
                self.hit_entries -= 1
            if len(hits) >= maximum:
                reject(hits[-maximum] + 60 - now, public=True)
            if not hits:
                del self.hits[key]
                hits = None

        def full():
            return self.hit_entries >= 50000 or (hits is None and len(self.hits) >= 10000)

        if full():
            for oldest, values in list(self.hits.items()):
                while values and values[0] <= now - 60:
                    values.popleft()
                    self.hit_entries -= 1
                if not values:
                    del self.hits[oldest]
                    if oldest == key:
                        hits = None
            for oldest, values in list(self.hits.items()):
                if not full():
                    break
                threshold = (
                    self.config.external_ip_requests if oldest.startswith("ip:") else self.config.external_link_requests
                )
                if oldest != key and len(values) < threshold:
                    self.hit_entries -= len(self.hits.pop(oldest))
            if full():
                reject(60, public=True)
        if hits is None:
            hits = self.hits[key] = deque()
        hits.append(now)
        self.hits.move_to_end(key)
        self.hit_entries += 1

    def external(self, client: str, kind: str, token: str) -> None:
        config = self.config
        if not config.external_enabled:
            return
        now = time.monotonic()
        self._hit("ip:" + source_key(client), config.external_ip_requests, now)
        self._hit(kind + ":" + digest(token), config.external_link_requests, now)
