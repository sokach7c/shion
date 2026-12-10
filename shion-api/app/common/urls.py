"""共享 HTTP(S) 地址校验。"""

from urllib.parse import urlsplit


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
