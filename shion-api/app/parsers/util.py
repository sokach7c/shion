"""解析器共用工具：与 JS 语义一致的 URL / Base64 / 数字处理。"""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
from datetime import UTC, datetime
from typing import Any, TypeGuard
from urllib.parse import parse_qsl, quote, unquote

Json = dict[str, Any]
_DATE_ONLY_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def is_record(value: Any) -> TypeGuard[Json]:
    return isinstance(value, dict)


def is_int(value: Any) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool)


def is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def as_dict(value: Any) -> Json:
    return value if isinstance(value, dict) else {}


def trimmed(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def unique_strings(values: Any) -> list[str]:
    """去空白、去重并保持顺序。"""
    if not isinstance(values, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        if not isinstance(item, str):
            continue
        value = item.strip()
        if value and value not in seen:
            seen.add(value)
            out.append(value)
    return out


def parse_date_like_seconds(value: str) -> int | None:
    text = value.strip()
    match = _DATE_ONLY_RE.match(text)
    if match:
        year, month, day = (int(part) for part in match.groups())
        if not (1 <= month <= 12 and 1 <= day <= 31):
            return None
        try:
            # UTC 中午避免跨时区格式化时日期漂移
            return int(datetime(year, month, day, 12, tzinfo=UTC).timestamp())
        except ValueError:
            return None
    candidate = text.replace("Z", "+00:00").replace("/", "-")
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp())


class ParseError(ValueError):
    pass


class UnsupportedTransport(ParseError):
    pass


MAX_OUTPUT_BYTES = 8 * 1024 * 1024
MAX_FIELD_LENGTH = 65536
MAX_ENTRIES = 10000


def validate_tree(root: Any, *, finite: bool = True) -> None:
    count = size = 0
    active: set[int] = set()

    def visit(value: Any, depth: int) -> None:
        nonlocal count, size
        count += 1
        if depth > 64 or count > 200000 or id(value) in active:
            raise ParseError("配置嵌套、循环引用或节点数量超出限制")
        if isinstance(value, str):
            if len(value) > MAX_FIELD_LENGTH:
                raise ParseError("字段过长")
            size += len(value.encode())
            if size > MAX_OUTPUT_BYTES:
                raise ParseError("配置展开后超出限制")
        elif isinstance(value, (list, dict)):
            active.add(id(value))
            if isinstance(value, dict):
                for key, child in value.items():
                    if not isinstance(key, str):
                        raise ParseError("配置键必须是字符串")
                    visit(key, depth + 1)
                    visit(child, depth + 1)
            else:
                for child in value:
                    visit(child, depth + 1)
            active.remove(id(value))
        elif finite and isinstance(value, float) and not math.isfinite(value):
            raise ParseError("数值必须有限")
        elif isinstance(value, int) and value.bit_length() > 256:
            raise ParseError("整数超出限制")
        elif value is not None and not isinstance(value, (int, float)):
            raise ParseError("不支持的配置值类型")

    visit(root, 0)


# ---- URI 编解码 ----

_PERCENT_RE = re.compile(r"%(?![0-9A-Fa-f]{2})")


def decode_uri_component(value: str) -> str:
    """严格解码：遇到非法转义或非 UTF-8 序列时抛出 ValueError（同 JS decodeURIComponent）。"""
    if "%" not in value:
        return value
    if _PERCENT_RE.search(value):
        raise ValueError("URI malformed")
    return unquote(value, errors="strict")


def safe_decode_uri_component(value: str) -> str:
    try:
        return decode_uri_component(value)
    except (ValueError, UnicodeDecodeError):
        return value


def safe_decode_form(value: str) -> str:
    """表单编码语义：+ 视为空格。"""
    if not value:
        return value
    try:
        return decode_uri_component(value.replace("+", "%20"))
    except (ValueError, UnicodeDecodeError):
        return safe_decode_uri_component(value)


def encode_uri_component(value: str) -> str:
    return quote(value, safe="-_.!~*'()")


class SearchParams:
    """URLSearchParams 的最小实现。"""

    def __init__(self, query: str = ""):
        text = query[1:] if query.startswith("?") else query
        self.items: list[tuple[str, str]] = parse_qsl(text, keep_blank_values=True, errors="replace")

    def get(self, key: str) -> str | None:
        return next((v for k, v in self.items if k == key), None)

    def has(self, key: str) -> bool:
        return any(k == key for k, _ in self.items)

    def keys(self) -> list[str]:
        return [k for k, _ in self.items]

    def __iter__(self):
        return iter(self.items)


# ---- Base64 ----


def decode_base64(text: str) -> str:
    try:
        raw = re.sub(r"\s", "", safe_decode_uri_component(text)).replace("-", "+").replace("_", "/")
        raw += "=" * ((4 - len(raw) % 4) % 4)
        return base64.b64decode(raw, validate=False).decode("utf-8", errors="replace")
    except (binascii.Error, ValueError) as error:
        raise ParseError("无效的 Base64 编码") from error


def safe_decode_base64(text: str) -> str | None:
    try:
        return decode_base64(text)
    except ParseError:
        return None


def encode_base64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


_BINARY_RE = re.compile(r"[\x00-\x08\x0E-\x1F]")


def has_binary_chars(text: str) -> bool:
    return bool(_BINARY_RE.search(text))


# ---- JSON ----


def parse_json_object(text: str) -> Json | None:
    try:
        value = json.loads(text)
    except (ValueError, TypeError):
        return None
    return value if is_record(value) else None


def parse_json_string_map(text: str) -> dict[str, str] | None:
    parsed = parse_json_object(text)
    if not parsed:
        return None
    out: dict[str, str] = {}
    for key, value in parsed.items():
        if not key.strip():
            continue
        if isinstance(value, str):
            out[key.strip()] = value
        elif isinstance(value, bool):
            out[key.strip()] = "true" if value else "false"
        elif isinstance(value, (int, float)):
            out[key.strip()] = js_number_text(value)
    return out or None


# ---- 数字 ----


def js_parse_int(value: Any) -> int | None:
    if is_int(value):
        return value
    text = str(value).strip()
    return int(text) if re.fullmatch(r"[0-9]{1,16}", text) else None


def js_number(value: Any) -> float | None:
    """Number(x)：非法时返回 None。"""
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    if value is None:
        return None
    text = str(value).strip()
    if text == "":
        return 0.0
    try:
        if re.fullmatch(r"[+-]?0[xX][0-9a-fA-F]+", text):
            return float(int(text, 16))
        if re.fullmatch(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", text):
            return float(text)
    except ValueError:
        return None
    return None


def js_number_text(value: float | int) -> str:
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    return str(value)


def parse_boolish(value: Any, empty_true: bool = False) -> bool | None:
    if isinstance(value, bool):
        return value
    if is_int(value):
        return True if value == 1 else False if value == 0 else None
    if not isinstance(value, str):
        return None
    text = value.strip().lower()
    if not text:
        return True if empty_true else None
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return None


# ---- 端口 ----


def normalize_ports_spec(value: str) -> str:
    return ",".join(part.strip() for part in re.split(r"[;/,]", value))


def normalize_ports_spec_value(value: Any) -> str | None:
    if is_int(value):
        return normalize_ports_spec(str(value)) or None
    if not isinstance(value, str):
        return None
    return normalize_ports_spec(value) or None


def parse_port_number(value: Any) -> int | None:
    if is_int(value):
        port = value
    elif isinstance(value, str) and re.fullmatch(r"[0-9]{1,5}", value.strip()):
        port = int(value.strip())
    else:
        return None
    return port if 1 <= port <= 65535 else None


def pick_stable_port_from_ports(ports: str) -> int:
    segments: list[tuple[int, int]] = []
    for part in normalize_ports_spec(ports).split(","):
        start, separator, end = part.partition("-")
        low = parse_port_number(start)
        high = parse_port_number(end) if separator else low
        if not low or not high or low > high:
            raise ParseError("端口跳跃范围无效")
        segments.append((low, high))
    if any(low <= 443 <= high for low, high in segments):
        return 443
    return segments[0][0]


# ---- 中立 URL 拆分 ----

_URL_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*)://")


class NeutralUrl:
    """不依赖 WHATWG 解析，手动拆分 authority / path / query / hash。"""

    def __init__(self, value: str):
        match = _URL_SCHEME_RE.match(value)
        if not match:
            raise ParseError("Invalid URL")
        self.protocol = f"{match[1].lower()}:"
        rest = value[match.end() :]
        self.hash = ""
        if "#" in rest:
            index = rest.index("#")
            self.hash, rest = rest[index:], rest[:index]
        self.search = ""
        if "?" in rest:
            index = rest.index("?")
            self.search, rest = rest[index:], rest[:index]
        self.pathname = ""
        authority = rest
        if "/" in rest:
            index = rest.index("/")
            authority, self.pathname = rest[:index], rest[index:]
        user_info, host_port = "", authority
        if "@" in authority:
            index = authority.rindex("@")
            user_info, host_port = authority[:index], authority[index + 1 :]
        self.username, self.password = "", ""
        if user_info:
            if ":" in user_info:
                self.username, self.password = user_info.split(":", 1)
            else:
                self.username = user_info
        self.hostname, self.port = "", ""
        if host_port.endswith(":"):
            raise ParseError("无效的端口号")
        if host_port.startswith("["):
            end = host_port.find("]")
            if end == -1:
                raise ParseError("Invalid URL")
            self.hostname = host_port[1:end]
            after = host_port[end + 1 :]
            if after.startswith(":"):
                self.port = after[1:]
            elif after:
                raise ParseError("Invalid URL")
        elif host_port.count(":") == 1:
            self.hostname, self.port = host_port.split(":")
        else:
            self.hostname = host_port
        self.search_params = SearchParams(self.search)
