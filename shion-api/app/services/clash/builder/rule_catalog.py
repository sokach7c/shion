"""规则库：MetaCubeX meta-rules-dat 远程索引（GitHub tree，内存缓存 24h）、规则搜索与规则文件格式识别。"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import time
from math import ceil
from typing import Any

import yaml

from app.core.safe_fetch import fetch
from app.parsers.util import Json
from app.parsers.yaml_io import MihomoLoader
from app.services.clash.builder.defaults import DEFAULT_RULE_PROVIDER_BASE_URL
from app.services.clash.builder.rules import CUSTOM_RULE_TYPES
from app.services.clash.common import load_data

_CATALOG = load_data("rule_catalog.json")
RULE_CATEGORIES: Json = _CATALOG["categories"]
CURATED_RULES: list[Json] = _CATALOG["rules"]
CACHE_TTL_SECONDS = 24 * 3600
GITHUB_REPO = ("MetaCubeX", "meta-rules-dat", "meta")
TREE_PATH = "geo"
RULE_TYPES = ("geosite", "geoip")
RULE_CONTENT_MAX_BYTES = 10 * 1024 * 1024
_MAX_ENTRIES = 100_000
_MAX_LINE_LENGTH = 8192
_INVALID_CONTENT = "无法识别规则文件，请使用有效的 text 或 YAML 规则集"
_FEATURED = {rule["path"]: rule for rule in CURATED_RULES}


class RuleIndexUnavailable(RuntimeError):
    pass


def _rule_url(key: str) -> str:
    return f"{DEFAULT_RULE_PROVIDER_BASE_URL}/{key}"


def _verified_rule(rule_type: str, name: str) -> Json:
    key = f"{rule_type}/{name}.mrs"
    featured = _FEATURED.get(key)
    base = (
        {k: featured[k] for k in ("id", "name", "nameZh", "category", "behavior")}
        if featured
        else {
            "id": f"{name}-ip" if rule_type == "geoip" else name,
            "name": name,
            "nameZh": name,
            "category": "other",
            "behavior": "ipcidr" if rule_type == "geoip" else "domain",
        }
    )
    return {**base, "format": "mrs", "url": _rule_url(key), "availabilityStatus": "available"}


def extract_remote_rule_names(tree: list[Json], rule_type: str) -> list[str]:
    names: set[str] = set()
    for entry in tree:
        if entry.get("type") != "blob":
            continue
        path = entry.get("path") or ""
        for prefix in (f"{TREE_PATH}/{rule_type}/", f"{rule_type}/"):
            if not path.startswith(prefix):
                continue
            file = path[len(prefix) :]
            if file and "/" not in file and file.lower().endswith(".mrs"):
                name = file[:-4].strip()
                if name:
                    names.add(name)
    return sorted(names)


class RuleCatalog:
    """远程规则索引的进程内缓存；刷新失败时返回过期索引并标记 stale。"""

    def __init__(self, timeout: float) -> None:
        self.timeout = timeout
        self._index: Json | None = None
        self._index_lock = asyncio.Lock()

    async def _tree(self, sha: str, recursive: bool) -> Json:
        owner, repo, _ = GITHUB_REPO
        url = f"https://api.github.com/repos/{owner}/{repo}/git/trees/{sha}{'?recursive=1' if recursive else ''}"
        data, _ = await fetch(url, limit=8 * 1024 * 1024, timeout=ceil(self.timeout))
        tree = json.loads(data)
        if not isinstance(tree, dict):
            raise ValueError("规则索引必须是 JSON 对象")
        return tree

    async def _fetch_index(self) -> Json:
        async with asyncio.timeout(self.timeout * 2):
            root = await self._tree(GITHUB_REPO[2], False)
            geo = next(
                (e for e in root.get("tree", []) if e.get("type") == "tree" and e.get("path") == TREE_PATH), None
            )
            tree = await self._tree(geo["sha"] if geo else GITHUB_REPO[2], True)
        if tree.get("truncated"):
            raise RuntimeError("GitHub tree 响应被截断，无法可靠构建规则索引")
        now = time.time()
        return {
            "geosite": extract_remote_rule_names(tree.get("tree", []), "geosite"),
            "geoip": extract_remote_rule_names(tree.get("tree", []), "geoip"),
            "fetchedAt": int(now * 1000),
            "expiresAt": int((now + CACHE_TTL_SECONDS) * 1000),
        }

    async def index(self, force: bool = False) -> Json:
        fresh = self._index and time.time() * 1000 < self._index["expiresAt"]
        if fresh and not force and self._index is not None:
            return {**self._index, "source": "remote"}
        async with self._index_lock:
            if not force and self._index and time.time() * 1000 < self._index["expiresAt"]:
                return {**self._index, "source": "remote"}
            try:
                self._index = await self._fetch_index()
            except (RuntimeError, TimeoutError, ValueError, KeyError) as error:
                if self._index:
                    return {**self._index, "source": "stale"}
                raise RuleIndexUnavailable(str(error)) from error
            return {**self._index, "source": "remote"}

    async def search(self, keyword: str, rule_type: str, page: int, size: int) -> Json:
        index = await self.index()
        needle = keyword.strip().lower()
        base = {
            "keyword": keyword,
            "type": rule_type,
            "page": page,
            "size": size,
            "totalRules": len(index["geosite"]) + len(index["geoip"]),
            "fetchedAt": index["fetchedAt"],
            "expiresAt": index["expiresAt"],
            "source": index["source"],
        }
        if not needle and rule_type == "all":
            return {**base, "items": [], "totalMatched": 0}
        if not needle and rule_type in RULE_TYPES:
            names = index[rule_type]
            start = (page - 1) * size
            items = [_verified_rule(rule_type, name) for name in names[start : start + size]]
            return {**base, "items": items, "totalMatched": len(names)}
        matched = []
        for kind in RULE_TYPES:
            if rule_type not in ("all", kind):
                continue
            for name in index[kind]:
                rule = _verified_rule(kind, name)
                if needle in f"{rule['id']} {rule['name']} {rule['nameZh']}".lower():
                    matched.append(rule)
        start = (page - 1) * size
        return {**base, "items": matched[start : start + size], "totalMatched": len(matched)}


# ---- 规则文件格式识别 ----


def _ip_version(value: str) -> int:
    if re.fullmatch(r"(?:\d{1,3}\.){3}\d{1,3}", value):
        return (
            4 if all(int(part) <= 255 and (part == "0" or not part.startswith("0")) for part in value.split(".")) else 0
        )
    if ":" not in value or re.search(r"[\[\]%/\s]", value):
        return 0
    try:
        ipaddress.IPv6Address(value)
    except ValueError:
        return 0
    return 6


def _valid_cidr(value: str, version: int | None = None) -> bool:
    parts = value.split("/")
    if len(parts) != 2:
        return False
    detected = _ip_version(parts[0])
    return (
        bool(detected)
        and (version is None or version == detected)
        and bool(re.fullmatch(r"\d{1,3}", parts[1]))
        and int(parts[1]) <= (32 if detected == 4 else 128)
    )


def _valid_domain(value: str, patterns: bool = True) -> bool:
    if not value or len(value) > 253 or _ip_version(value) or re.fullmatch(r"[\d.]+", value):
        return False
    domain = re.sub(r"^(?:\+\.|\.)", "", value) if patterns else value
    return all(
        label
        and len(label) <= 63
        and ((patterns and label == "*") or re.fullmatch(r"[a-z\d_](?:[a-z\d_-]*[a-z\d_])?", label, re.IGNORECASE))
        for label in domain.split(".")
    )


def _valid_port(value: str) -> bool:
    for part in value.split("/"):
        bounds = part.split("-")
        if len(bounds) > 2 or not all(re.fullmatch(r"\d{1,5}", b) and int(b) <= 65535 for b in bounds):
            return False
        if len(bounds) == 2 and int(bounds[0]) > int(bounds[1]):
            return False
    return True


def _valid_classical(value: str) -> bool:
    parts = [part.strip() for part in value.split(",")]
    rule_type, pattern = parts[0], parts[1] if len(parts) > 1 else ""
    option = parts[2] if len(parts) > 2 else None
    if rule_type not in CUSTOM_RULE_TYPES or not pattern or len(parts) > 3:
        return False
    if option is not None and not (option == "no-resolve" and rule_type in ("IP-CIDR", "IP-CIDR6", "GEOIP")):
        return False
    checks = {
        "DOMAIN": lambda p: _valid_domain(p, False),
        "DOMAIN-SUFFIX": lambda p: _valid_domain(p, False),
        "IP-CIDR": lambda p: _valid_cidr(p, 4),
        "IP-CIDR6": lambda p: _valid_cidr(p, 6),
        "GEOIP": lambda p: bool(re.fullmatch(r"[a-z\d_@!-]+", p, re.IGNORECASE)),
        "GEOSITE": lambda p: bool(re.fullmatch(r"[a-z\d_@!-]+", p, re.IGNORECASE)),
        "DST-PORT": _valid_port,
        "SRC-PORT": _valid_port,
        "DOMAIN-KEYWORD": lambda p: not re.search(r"[\s/:<>\[\]{}]", p),
        "PROCESS-NAME": lambda p: not re.search(r"[\r\n\0]", p),
    }
    check = checks.get(rule_type)
    return bool(check and check(pattern))


def _detect_behavior(values: list[str]) -> str | None:
    if all(_valid_cidr(v) for v in values):
        return "ipcidr"
    if all(_valid_domain(v) for v in values):
        return "domain"
    if all(_valid_classical(v) for v in values):
        return "classical"
    return None


def detect_rule_content(content: str) -> Json:
    if len(content.encode()) > RULE_CONTENT_MAX_BYTES:
        raise ValueError("规则文件超过 10 MiB 限制")
    text = content.removeprefix("﻿").replace("\r\n", "\n").replace("\r", "\n")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f�]", text):
        raise ValueError(_INVALID_CONTENT)
    lines = text.split("\n")
    if any(len(line) > _MAX_LINE_LENGTH for line in lines):
        raise ValueError("规则文件包含过长的行")
    meaningful = [line.strip() for line in lines if line.strip() and not line.strip().startswith("#")]
    fmt = "text"
    entries = meaningful
    if not _detect_behavior(meaningful):
        fmt = "yaml"
        try:
            # 构造前拒绝锚点/别名，避免展开型 YAML 占用内存
            events = list(yaml.parse(text, Loader=MihomoLoader))
            if len(events) > _MAX_ENTRIES * 2 + 16 or any(
                isinstance(e, yaml.AliasEvent) or getattr(e, "anchor", None) for e in events
            ):
                raise ValueError
            docs = list(yaml.load_all(text, Loader=MihomoLoader))
        except (yaml.YAMLError, ValueError) as error:
            raise ValueError(_INVALID_CONTENT) from error
        doc = docs[0] if len(docs) == 1 else None
        payload = doc.get("payload") if isinstance(doc, dict) and list(doc) == ["payload"] else None
        if not isinstance(payload, list) or not all(isinstance(entry, str) for entry in payload):
            raise ValueError(_INVALID_CONTENT)
        entries = [entry.strip() for entry in payload]
    if not entries or len(entries) > _MAX_ENTRIES or any(not e or len(e) > _MAX_LINE_LENGTH for e in entries):
        raise ValueError(_INVALID_CONTENT)
    behavior = _detect_behavior(entries)
    if not behavior:
        raise ValueError(_INVALID_CONTENT)
    return {"format": fmt, "behavior": behavior}


def is_known_rule_type(value: Any) -> bool:
    return value in ("all", "geosite", "geoip")
