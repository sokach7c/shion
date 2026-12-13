"""Legacy DNSPod (dnsapi.cn) id+token API for DNS-01 TXT."""

from __future__ import annotations

import httpx

from app.services.certificates.dns_providers.base import (
    DnsBackend,
    candidate_zones,
    dns_error,
    relative_name,
    require_fields,
)

API = "https://dnsapi.cn"


class DnspodDns(DnsBackend):
    def __init__(self, credentials: dict, *, timeout: float = 30, proxy: str | None = None):
        fields = require_fields("dnspod", credentials)
        self._login_token = f"{fields['api_id']},{fields['api_token']}"
        self._timeout = timeout
        self._proxy = proxy
        self._zones: dict[str, str] = {}

    def _call(self, path: str, *, allow_codes: set[str] | None = None, **extra: str):
        data = {
            "login_token": self._login_token,
            "format": "json",
            "lang": "cn",
            **extra,
        }
        try:
            with httpx.Client(timeout=self.request_timeout, proxy=self._proxy, trust_env=False) as client:
                response = client.post(f"{API}{path}", data=data)
                payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise dns_error("DNSPod API 请求失败，请检查网络与凭据") from exc
        status = str((payload.get("status") or {}).get("code") or "")
        if status != "1":
            if allow_codes and status in allow_codes:
                return payload
            raise dns_error("DNSPod API 拒绝请求，请检查 API ID/Token 与域名权限")
        return payload

    def _zone(self, hostname: str) -> tuple[str, str]:
        for zone in candidate_zones(hostname):
            if zone in self._zones:
                return zone, self._zones[zone]
            offset = 0
            while True:
                payload = self._call("/Domain.List", allow_codes={"9"}, keyword=zone, offset=str(offset), length="100")
                domains = payload.get("domains") or []
                for item in domains:
                    if item.get("name") == zone:
                        domain_id = str(item["id"])
                        self._zones[zone] = domain_id
                        return zone, domain_id
                if len(domains) < 100:
                    break
                offset += len(domains)
        raise dns_error("未找到 DNSPod 区域，请确认域名已托管且凭据有权限")

    def _list(self, domain_id: str, sub: str):
        offset = 0
        while True:
            payload = self._call(
                "/Record.List",
                allow_codes={"10"},
                domain_id=domain_id,
                sub_domain="" if sub == "@" else sub,
                record_type="TXT",
                length="100",
                offset=str(offset),
            )
            rows = payload.get("records") or []
            yield from rows
            offset += len(rows)
            if not rows or offset >= int(payload["info"]["record_total"]):
                return

    def upsert_txt(self, fqdn: str, content: str) -> str | None:
        zone, domain_id = self._zone(fqdn)
        sub = relative_name(fqdn, zone)
        # 同名可并存多条 TXT（根域+通配符），只追加不覆盖。
        for item in self._list(domain_id, sub):
            if item.get("value") == content and item.get("type") == "TXT":
                return None
        payload = self._call(
            "/Record.Create",
            domain_id=domain_id,
            sub_domain=sub,
            record_type="TXT",
            record_line="默认",
            value=content,
            ttl="600",
        )

        return str(payload["record"]["id"])

    def delete_txt(self, fqdn: str, record_id: str) -> None:
        _, domain_id = self._zone(fqdn)
        self._call("/Record.Remove", domain_id=domain_id, record_id=record_id)
