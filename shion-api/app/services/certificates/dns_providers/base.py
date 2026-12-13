"""DNS-01 TXT backend protocol and shared helpers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable

from app.services.system.tasks import TaskFailure

PROVIDERS = ("cloudflare", "alidns", "tencentcloud", "dnspod")

FIELDS = {
    "cloudflare": ("token",),
    "alidns": ("access_key_id", "access_key_secret"),
    "tencentcloud": ("secret_id", "secret_key"),
    "dnspod": ("api_id", "api_token"),
}


class DnsBackend(ABC):
    remaining_time: Callable[[], float] | None = None
    _timeout: float

    @property
    def request_timeout(self) -> float:
        return min(self._timeout, self.remaining_time()) if self.remaining_time else self._timeout

    @abstractmethod
    def upsert_txt(self, fqdn: str, content: str) -> str | None: ...

    @abstractmethod
    def delete_txt(self, fqdn: str, record_id: str) -> None: ...


def require_fields(provider: str, credentials: dict) -> dict[str, str]:
    if provider not in FIELDS:
        raise TaskFailure("dns_provider_unsupported", f"不支持的 DNS 厂商：{provider}")
    if not isinstance(credentials, dict):
        raise TaskFailure("dns_credentials_invalid", "DNS 凭据格式无效")
    values: dict[str, str] = {}
    for key in FIELDS[provider]:
        value = credentials.get(key)
        if not isinstance(value, str) or not value.strip():
            raise TaskFailure("dns_credentials_invalid", "DNS 凭据不完整，请重新配置")
        values[key] = value.strip()
    return values


def candidate_zones(hostname: str) -> list[str]:
    """Return zone candidates from most specific to the registrable-ish root."""
    host = hostname.strip(".").lower()
    if host.startswith("*."):
        host = host[2:]
    labels = [part for part in host.split(".") if part]
    if len(labels) < 2:
        raise TaskFailure("dns_challenge_failed", "无法从域名推断 DNS 区域")
    return [".".join(labels[index:]) for index in range(0, len(labels) - 1)]


def relative_name(fqdn: str, zone: str) -> str:
    fqdn = fqdn.strip(".").lower()
    zone = zone.strip(".").lower()
    if fqdn == zone:
        return "@"
    suffix = "." + zone
    if not fqdn.endswith(suffix):
        raise TaskFailure("dns_challenge_failed", "DNS 记录名与区域不匹配")
    return fqdn[: -len(suffix)]


def dns_error(detail: str, *, code: str = "dns_challenge_failed") -> TaskFailure:
    return TaskFailure(code, detail)
