"""Cloudflare DNS-01 TXT via API Token."""

from __future__ import annotations

import httpx

from app.services.certificates.dns_providers.base import (
    DnsBackend,
    candidate_zones,
    dns_error,
    relative_name,
    require_fields,
)

API = "https://api.cloudflare.com/client/v4"


class CloudflareDns(DnsBackend):
    def __init__(self, credentials: dict, *, timeout: float = 30, proxy: str | None = None):
        fields = require_fields("cloudflare", credentials)
        self._token = fields["token"]
        self._timeout = timeout
        self._proxy = proxy
        self._zones: dict[str, str] = {}

    def _client(self) -> httpx.Client:
        return httpx.Client(
            base_url=API,
            headers={"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"},
            timeout=self.request_timeout,
            proxy=self._proxy,
            trust_env=False,
        )

    def _request(self, method: str, path: str, **kwargs):
        with self._client() as client:
            try:
                response = client.request(method, path, **kwargs)
            except httpx.HTTPError as exc:
                raise dns_error("Cloudflare API 请求失败，请检查网络与凭据") from exc
        try:
            payload = response.json()
        except ValueError as exc:
            raise dns_error(f"Cloudflare API 返回异常（HTTP {response.status_code}）") from exc
        if response.status_code >= 400 or not payload.get("success", False):
            raise dns_error("Cloudflare API 拒绝请求，请检查 Token 权限与区域")
        return payload

    def _zone_id(self, hostname: str) -> tuple[str, str]:
        for zone in candidate_zones(hostname):
            if zone in self._zones:
                return zone, self._zones[zone]
            payload = self._request("GET", "/zones", params={"name": zone, "per_page": 1})
            results = payload.get("result") or []
            if results:
                zone_id = results[0]["id"]
                self._zones[zone] = zone_id
                return zone, zone_id
        raise dns_error("未找到 Cloudflare 区域，请确认域名已托管且 Token 含 Zone 读权限")

    def _list_txt(self, zone_id: str, name: str):
        page = 1
        while True:
            payload = self._request(
                "GET",
                f"/zones/{zone_id}/dns_records",
                params={"type": "TXT", "name": name, "per_page": 100, "page": page},
            )
            yield from payload["result"]
            if page >= payload.get("result_info", {}).get("total_pages", 1):
                return
            page += 1

    def upsert_txt(self, fqdn: str, content: str) -> str | None:
        zone, zone_id = self._zone_id(fqdn)
        name = relative_name(fqdn, zone)
        record_name = zone if name == "@" else f"{name}.{zone}"
        # 同名可并存多条 TXT（如根域+通配符共用 _acme-challenge），只追加不覆盖。
        for item in self._list_txt(zone_id, record_name):
            if item.get("content", "").strip('"') == content:
                return None
        payload = self._request(
            "POST",
            f"/zones/{zone_id}/dns_records",
            json={"type": "TXT", "name": record_name, "content": content, "ttl": 60},
        )

        return str(payload["result"]["id"])

    def delete_txt(self, fqdn: str, record_id: str) -> None:
        _, zone_id = self._zone_id(fqdn)
        self._request("DELETE", f"/zones/{zone_id}/dns_records/{record_id}")
