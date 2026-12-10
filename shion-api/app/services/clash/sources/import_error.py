"""订阅导入错误：结构化分类、公开文本脱敏、默认建议。"""

from __future__ import annotations

import re
import time
from typing import Any

from app.parsers.util import Json

_SENSITIVE_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"token=[^&\s]*", re.IGNORECASE), "token=***"),
    (re.compile(r"key=[^&\s]*", re.IGNORECASE), "key=***"),
    (re.compile(r"password=[^&\s]*", re.IGNORECASE), "password=***"),
    (re.compile(r"secret=[^&\s]*", re.IGNORECASE), "secret=***"),
    (re.compile(r"auth=[^&\s]*", re.IGNORECASE), "auth=***"),
    (re.compile(r"(\d{1,3}\.){3}\d{1,3}(:\d+)?"), "[IP]"),
    (re.compile(r"\[[0-9a-fA-F:]+\](:\d+)?"), "[IPv6]"),
    (re.compile(r"[a-f0-9]{32,}", re.IGNORECASE), "[hash]"),
    (re.compile(r"(^|[^A-Za-z0-9])([A-Za-z]:[\\/][^\s\"]*)"), r"\1[path]"),
    (re.compile(r"/(?:Users|home|var|tmp|etc)/[^\s\"]*", re.IGNORECASE), "[path]"),
]


def sanitize_public_error_text(text: Any) -> str:
    if not text or not isinstance(text, str):
        return ""
    for pattern, replacement in _SENSITIVE_PATTERNS:
        text = pattern.sub(replacement, text)
    return text.strip()


def infer_category(text: str) -> str:
    lower = text.lower()
    if re.search(r"yaml|json|parse|syntax|格式|解析失败|base64", lower):
        return "parse"
    if re.search(r"无效.*url|只支持.*http|url.*格式", lower):
        return "format"
    if re.search(r"禁止访问|内网|安全|拦截|URL 验证失败", text):
        return "security"
    return "network"


def _default_suggestions(category: str, http_status: int | None, message: str) -> list[str]:
    if http_status in (401, 403):
        return ["检查订阅链接中的 Token/Key 是否正确", "确认订阅是否已过期"]
    if http_status == 404:
        return ["确认订阅链接是否正确", "联系订阅提供方确认链接有效性"]
    if http_status == 429:
        return ["请求过于频繁，请稍后再试", "降低客户端订阅更新频率"]
    if message.strip() == "服务暂时不可用，请稍后再试":
        return ["稍后再试", "如持续出现，请联系管理员"]
    return {
        "network": ["检查网络连接", "确认目标服务器是否在线"],
        "parse": ["检查配置文件格式是否正确", "尝试使用在线工具验证配置语法"],
        "format": ["检查输入内容格式", "确认使用正确的导入方式"],
        "security": ["仅支持公网 HTTP/HTTPS 订阅链接", "请勿使用本地/内网地址或受限端口"],
    }[category]


def create_error_info(
    category: str,
    message: str,
    detail: str | None = None,
    http_status: int | None = None,
    network_code: str | None = None,
    user_facing: bool = False,
) -> Json:
    info: Json = {
        "category": category,
        "message": sanitize_public_error_text(message),
        "suggestedActions": _default_suggestions(category, http_status, message),
        "at": int(time.time() * 1000),
    }
    if detail:
        info["detail"] = sanitize_public_error_text(detail)
    if user_facing:
        info["isUserFacingReason"] = True
    if http_status is not None:
        info["httpStatus"] = http_status
    if network_code:
        info["networkCode"] = network_code
    return info


def error_info_from_text(message: str, http_status: int | None = None) -> Json:
    return create_error_info(infer_category(message), message, message, http_status)


_HTTP_PREFIX_RE = re.compile(
    r"\b(?:HTTP(?:/\d(?:\.\d)?)?|status(?:\s+code)?|returned|responded(?:\s+with)?)", re.IGNORECASE
)


def extract_http_status(text: str) -> int | None:
    prefix = _HTTP_PREFIX_RE.search(text)
    if not prefix:
        return None
    remainder = text[prefix.end() :].lstrip()
    if remainder[:1] in (":", "="):
        remainder = remainder[1:].lstrip()
    match = re.match(r"^(\d{3})\b", remainder)
    code = int(match.group(1)) if match else 0
    return code if 400 <= code < 600 else None
