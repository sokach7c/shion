"""Tencent Cloud DNSPod API (TC3) for DNS-01 TXT."""

from __future__ import annotations

import hashlib
import hmac
import json
import time

import httpx
from loguru import logger

from app.services.certificates.dns_providers.base import (
    DnsBackend,
    candidate_zones,
    dns_error,
    relative_name,
    require_fields,
)

HOST = "dnspod.tencentcloudapi.com"
SERVICE = "dnspod"
VERSION = "2021-03-23"
ALGORITHM = "TC3-HMAC-SHA256"


class TencentCloudDns(DnsBackend):
    def __init__(self, credentials: dict, *, timeout: float = 30, proxy: str | None = None):
        fields = require_fields("tencentcloud", credentials)
        self._secret_id = fields["secret_id"]
        self._secret_key = fields["secret_key"]
        self._timeout = timeout
        self._proxy = proxy
        self._zones: set[str] = set()

    def _sign(self, action: str, payload: dict, timestamp: int) -> tuple[dict[str, str], str]:
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        date = time.strftime("%Y-%m-%d", time.gmtime(timestamp))
        canonical_headers = f"content-type:application/json; charset=utf-8\nhost:{HOST}\n"
        signed_headers = "content-type;host"
        canonical_request = "\n".join(
            [
                "POST",
                "/",
                "",
                canonical_headers,
                signed_headers,
                hashlib.sha256(body.encode()).hexdigest(),
            ]
        )
        credential_scope = f"{date}/{SERVICE}/tc3_request"
        string_to_sign = "\n".join(
            [ALGORITHM, str(timestamp), credential_scope, hashlib.sha256(canonical_request.encode()).hexdigest()]
        )

        def _hmac(key: bytes, message: str) -> bytes:
            return hmac.new(key, message.encode(), hashlib.sha256).digest()

        secret_date = _hmac(("TC3" + self._secret_key).encode(), date)
        secret_service = _hmac(secret_date, SERVICE)
        secret_signing = _hmac(secret_service, "tc3_request")
        signature = hmac.new(secret_signing, string_to_sign.encode(), hashlib.sha256).hexdigest()
        authorization = (
            f"{ALGORITHM} Credential={self._secret_id}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )
        return {
            "Authorization": authorization,
            "Content-Type": "application/json; charset=utf-8",
            "Host": HOST,
            "X-TC-Action": action,
            "X-TC-Timestamp": str(timestamp),
            "X-TC-Version": VERSION,
        }, body

    def _call(self, action: str, payload: dict, *, allow_error_codes: set[str] | None = None):
        timestamp = int(time.time())
        headers, body = self._sign(action, payload, timestamp)
        try:
            with httpx.Client(timeout=self.request_timeout, proxy=self._proxy, trust_env=False) as client:
                response = client.post(f"https://{HOST}", headers=headers, content=body)
                data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise dns_error("腾讯云 DNS API 请求失败，请检查网络与凭据") from exc
        response_payload = data.get("Response") or {}
        if "Error" in response_payload:
            code = str((response_payload.get("Error") or {}).get("Code") or "")
            if allow_error_codes and code in allow_error_codes:
                return response_payload
            raise dns_error("腾讯云 DNS API 拒绝请求，请检查 SecretId/SecretKey 与域名权限")
        return response_payload

    def _zone(self, hostname: str) -> str:
        for zone in candidate_zones(hostname):
            if zone in self._zones:
                return zone
            try:
                payload = self._call(
                    "DescribeRecordList",
                    {"Domain": zone, "Limit": 1, "Offset": 0},
                    allow_error_codes={"ResourceNotFound.NoDataOfRecord"},
                )
            except Exception as exc:
                logger.debug("DNS 区域探测失败，尝试上级区域：区域={}，异常={}", zone, type(exc).__name__)
                continue
            if (
                "RecordList" in payload
                or payload.get("RecordCountInfo") is not None
                or (payload.get("Error") or {}).get("Code") == "ResourceNotFound.NoDataOfRecord"
            ):
                self._zones.add(zone)
                return zone
        raise dns_error("未找到腾讯云 DNS 区域，请确认域名已托管且密钥有权限")

    def _list(self, zone: str, sub_domain: str):
        offset = 0
        while True:
            payload = self._call(
                "DescribeRecordList",
                {
                    "Domain": zone,
                    "Subdomain": "" if sub_domain == "@" else sub_domain,
                    "RecordType": "TXT",
                    "Limit": 100,
                    "Offset": offset,
                },
                allow_error_codes={"ResourceNotFound.NoDataOfRecord"},
            )
            rows = payload.get("RecordList") or []
            yield from rows
            offset += len(rows)
            if not rows or offset >= int(payload["RecordCountInfo"]["TotalCount"]):
                return

    def upsert_txt(self, fqdn: str, content: str) -> str | None:
        zone = self._zone(fqdn)
        sub = relative_name(fqdn, zone)
        # 同名可并存多条 TXT（根域+通配符），只追加不覆盖。
        for item in self._list(zone, sub):
            if item.get("Value") == content and item.get("Type") == "TXT":
                return None
        payload = self._call(
            "CreateRecord",
            {
                "Domain": zone,
                "RecordType": "TXT",
                "RecordLine": "默认",
                "Value": content,
                "SubDomain": sub,
                "TTL": 600,
            },
        )

        return str(payload["RecordId"])

    def delete_txt(self, fqdn: str, record_id: str) -> None:
        zone = self._zone(fqdn)
        self._call("DeleteRecord", {"Domain": zone, "RecordId": int(record_id)})
