"""DNS-01 provider registry."""

from __future__ import annotations

from app.services.certificates.dns_providers.alidns import AliDns
from app.services.certificates.dns_providers.base import PROVIDERS, DnsBackend, require_fields
from app.services.certificates.dns_providers.cloudflare import CloudflareDns
from app.services.certificates.dns_providers.dnspod import DnspodDns
from app.services.certificates.dns_providers.tencentcloud import TencentCloudDns
from app.services.system.tasks import TaskFailure

_BUILDERS = {
    "cloudflare": CloudflareDns,
    "alidns": AliDns,
    "tencentcloud": TencentCloudDns,
    "dnspod": DnspodDns,
}


def build(provider: str, credentials: dict, *, proxy: str | None = None) -> DnsBackend:
    if provider not in _BUILDERS:
        raise TaskFailure("dns_provider_unsupported", f"不支持的 DNS 厂商：{provider}")
    return _BUILDERS[provider](credentials, proxy=proxy)


__all__ = ["PROVIDERS", "DnsBackend", "build", "require_fields"]
