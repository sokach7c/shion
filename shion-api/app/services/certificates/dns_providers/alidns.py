"""Aliyun DNS (alidns) TXT via RPC Signature."""

from __future__ import annotations

import base64
import hashlib
import hmac
import time
import uuid
from urllib.parse import quote

import httpx
from loguru import logger

from app.services.certificates.dns_providers.base import candidate_zones, dns_error, relative_name, require_fields

API = "https://alidns.aliyuncs.com/"


def _percent(value: str) -> str:
    return quote(str(value), safe="~")


def _sign(secret: str, method: str, params: dict[str, str]) -> str:
    canonical = "&".join(f"{_percent(k)}={_percent(params[k])}" for k in sorted(params))
    string_to_sign = f"{method}&{_percent('/')}&{_percent(canonical)}"
    digest = hmac.new((secret + "&").encode(), string_to_sign.encode(), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


class AliDns:
    def __init__(self, credentials: dict, *, timeout: float = 30, proxy: str | None = None):
        fields = require_fields("alidns", credentials)
        self._key = fields["access_key_id"]
        self._secret = fields["access_key_secret"]
        self._timeout = timeout
        self._proxy = proxy
        self._zones: set[str] = set()

    def _call(self, action: str, **extra: str):
        params = {
            "Format": "JSON",
            "Version": "2015-01-09",
            "AccessKeyId": self._key,
            "SignatureMethod": "HMAC-SHA1",
            "Timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "SignatureVersion": "1.0",
            "SignatureNonce": uuid.uuid4().hex,
            "Action": action,
            **extra,
        }
        params["Signature"] = _sign(self._secret, "GET", params)
        try:
            with httpx.Client(timeout=self._timeout, proxy=self._proxy, trust_env=False) as client:
                response = client.get(API, params=params)
                payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise dns_error("阿里云 DNS API 请求失败，请检查网络与凭据") from exc
        if "RecordId" in payload or "DomainRecords" in payload or "DomainName" in payload:
            return payload
        if payload.get("Code") in (None, "OK") and response.status_code < 400:
            return payload
        raise dns_error("阿里云 DNS API 拒绝请求，请检查 AccessKey 与域名解析权限")

    def _zone(self, hostname: str) -> str:
        for zone in candidate_zones(hostname):
            if zone in self._zones:
                return zone
            try:
                payload = self._call("DescribeDomainRecords", DomainName=zone, PageNumber="1", PageSize="1")
            except Exception as exc:
                logger.debug("DNS 区域探测失败，尝试上级区域：区域={}，异常={}", zone, type(exc).__name__)
                continue
            if "DomainRecords" in payload or payload.get("TotalCount") is not None:
                self._zones.add(zone)
                return zone
        raise dns_error("未找到阿里云 DNS 区域，请确认域名已托管且 AccessKey 有权限")

    def _find_records(self, zone: str, rr: str, content: str | None = None) -> list[dict]:
        payload = self._call(
            "DescribeDomainRecords",
            DomainName=zone,
            RRKeyWord="" if rr == "@" else rr,
            Type="TXT",
            PageNumber="1",
            PageSize="50",
        )
        records = ((payload.get("DomainRecords") or {}).get("Record")) or []
        matched = []
        for item in records:
            if item.get("RR") != rr or item.get("Type") != "TXT":
                continue
            if content is not None and item.get("Value") != content:
                continue
            matched.append(item)
        return matched

    def upsert_txt(self, fqdn: str, content: str) -> None:
        zone = self._zone(fqdn)
        rr = relative_name(fqdn, zone)
        # 同名可并存多条 TXT（根域+通配符），只追加不覆盖。
        if self._find_records(zone, rr, content):
            return
        self._call("AddDomainRecord", DomainName=zone, RR=rr, Type="TXT", Value=content, TTL="600")

    def delete_txt(self, fqdn: str, content: str | None = None) -> None:
        zone = self._zone(fqdn)
        rr = relative_name(fqdn, zone)
        for item in self._find_records(zone, rr, content):
            self._call("DeleteDomainRecord", RecordId=str(item["RecordId"]))
