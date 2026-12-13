"""共享 HTTP(S) 与主机地址校验。"""

import ipaddress
import re
from urllib.parse import urlsplit


def valid_host(value: str) -> str:
    value = value.strip()
    if not value:
        return value
    try:
        ipaddress.ip_address(value)
        if "%" in value:
            raise ValueError("不支持带作用域的 IP")
        return value
    except ValueError:
        pass
    if (
        len(value) > 253
        or re.fullmatch(r"[0-9.]+", value)
        or not all(
            re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
            for label in value.rstrip(".").split(".")
        )
    ):
        raise ValueError("请填写纯 IP 或域名，不含协议、端口、路径或空白")
    return value


def http_url(value: str, *, base=False, allow_fragment=False, allow_empty=True) -> str:
    value = value.strip()
    if not value:
        if allow_empty:
            return ""
        raise ValueError("HTTP(S) 地址不能为空")
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ValueError("HTTP(S) 地址或端口无效") from None
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or (parsed.fragment and not allow_fragment)
        or any(ord(c) < 33 or ord(c) == 127 for c in value)
        or port is not None
        and not 1 <= port <= 65535
        or base
        and parsed.query
    ):
        raise ValueError("请填写不含账号密码和片段的 HTTP(S) 地址")
    return value.rstrip("/") if base else value
