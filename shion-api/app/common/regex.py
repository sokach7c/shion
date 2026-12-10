"""受限用户正则，强制使用支持超时的 regex 引擎。"""

import re
from typing import Any

import regex

USER_REGEX_TIMEOUT = 0.05


def compile_user_regex(pattern: Any, flags: int = re.IGNORECASE, *, strip: bool = True) -> Any:
    """编译受限用户表达式。"""
    raw = (pattern.strip() if strip else pattern) if isinstance(pattern, str) else ""
    if not raw or not is_safe_regex(raw):
        return None
    try:
        return regex.compile(raw, flags | regex.V0)
    except (regex.error, ValueError):
        return None


def regex_test(pattern: Any, text: str, *, timeout: float = USER_REGEX_TIMEOUT, raise_timeout: bool = False) -> bool:
    """匹配时强制使用执行超时。"""
    try:
        return pattern.search(text, timeout=timeout) is not None
    except TimeoutError:
        if raise_timeout:
            raise
        return False


_BRACE_QUANTIFIER_RE = re.compile(r"\{\d+(,\d*)?\}")


def is_safe_regex(pattern: str) -> bool:
    """拒绝嵌套量词（星高 > 1），与 safe-regex 的判定方式一致。"""
    if len(pattern) > 1024:
        return False
    stack: list[bool] = [False]
    index = 0
    in_class = False
    while index < len(pattern):
        char = pattern[index]
        if char == "\\":
            index += 2
            continue
        if in_class:
            in_class = char != "]"
        elif char == "[":
            in_class = True
        elif char == "(":
            stack.append(False)
        elif char == ")" and len(stack) > 1:
            inner_quantified = stack.pop()
            following = pattern[index + 1 : index + 2]
            if following in ("*", "+") or (following == "{" and _BRACE_QUANTIFIER_RE.match(pattern, index + 1)):
                if inner_quantified:
                    return False
                stack[-1] = True
            elif inner_quantified:
                stack[-1] = True
        elif char == "|" and len(stack) > 1:
            # 拒绝 (a|aa)+ 这类歧义重复。
            stack[-1] = True
        elif (
            char in "*+"
            or (char == "?" and index > 0 and pattern[index - 1] != "(")
            or (char == "{" and _BRACE_QUANTIFIER_RE.match(pattern, index))
        ):
            stack[-1] = True
        index += 1
    return True
