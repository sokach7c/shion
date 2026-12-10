"""Legacy DNSPod (dnsapi.cn) id+token API for DNS-01 TXT."""

from __future__ import annotations

import httpx

from app.services.certificates.dns_providers.base import candidate_zones, dns_error, relative_name, require_fields

API = "https://dnsapi.cn"


class DnspodDns:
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
            with httpx.Client(timeout=self._timeout, proxy=self._proxy, trust_env=False) as client:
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
            payload = self._call("/Domain.List", allow_codes={"9"}, keyword=zone)
            for item in payload.get("domains") or []:
                if item.get("name") == zone:
                    domain_id = str(item["id"])
                    self._zones[zone] = domain_id
                    return zone, domain_id
        raise dns_error("未找到 DNSPod 区域，请确认域名已托管且凭据有权限")

    def _list(self, domain_id: str, sub: str) -> list[dict]:
        payload = self._call(
            "/Record.List",
            allow_codes={"10"},
            domain_id=domain_id,
            sub_domain="" if sub == "@" else sub,
            record_type="TXT",
        )
        return list(payload.get("records") or [])

    def upsert_txt(self, fqdn: str, content: str) -> None:
        zone, domain_id = self._zone(fqdn)
        sub = relative_name(fqdn, zone)
        # 同名可并存多条 TXT（根域+通配符），只追加不覆盖。
        for item in self._list(domain_id, sub):
            if item.get("value") == content and item.get("type") == "TXT":
                return
        self._call(
            "/Record.Create",
            domain_id=domain_id,
            sub_domain=sub,
            record_type="TXT",
            record_line="默认",
            value=content,
            ttl="600",
        )

    def delete_txt(self, fqdn: str, content: str | None = None) -> None:
        zone, domain_id = self._zone(fqdn)
        sub = relative_name(fqdn, zone)
        for item in self._list(domain_id, sub):
            if item.get("type") != "TXT":
                continue
            if content is not None and item.get("value") != content:
                continue
            self._call("/Record.Remove", domain_id=domain_id, record_id=str(item["id"]))
