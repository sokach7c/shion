"""Cookie transport and same-origin checks for browser sessions only."""

from datetime import datetime
from urllib.parse import urlsplit

from fastapi import Response
from starlette.requests import HTTPConnection

from app.common.errors import Forbidden

SESSION_COOKIE = "shion_session"


def secure_transport(connection: HTTPConnection) -> bool:
    return bool(connection.scope.get("state", {}).get("tls_hostname")) or connection.url.scheme == "https"


def session_cookie(connection: HTTPConnection) -> str:
    if connection.scope.get("shion.portal"):
        return "shion_portal_session" if secure_transport(connection) else "shion_portal_http_session"
    return SESSION_COOKIE


def cookie_path(connection: HTTPConnection) -> str:
    if connection.scope.get("shion.portal"):
        return "/"
    base_path = connection.scope.get("shion.base_path") or ""
    return f"{base_path}/api/v1"


def set_session_cookie(connection: HTTPConnection, response: Response, token: str, expires_at: str) -> None:
    response.set_cookie(
        session_cookie(connection),
        token,
        expires=datetime.fromisoformat(expires_at),
        path=cookie_path(connection),
        secure=secure_transport(connection),
        httponly=True,
        samesite="strict",
    )
    response.headers["Cache-Control"] = "no-store"


def clear_session_cookie(connection: HTTPConnection, response: Response) -> None:
    response.delete_cookie(
        session_cookie(connection),
        path=cookie_path(connection),
        secure=secure_transport(connection),
        httponly=True,
        samesite="strict",
    )
    response.headers["Cache-Control"] = "no-store"


def _origin(value: str):
    try:
        url = urlsplit(value)
        if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
            return None
        return url.scheme, url.hostname.lower(), url.port or (443 if url.scheme == "https" else 80)
    except ValueError:
        return None


def require_same_origin(connection: HTTPConnection) -> None:
    # Custom headers cannot be sent by HTML forms; cross-origin fetch needs a CORS
    # preflight, which this same-origin API does not authorize. Also protects login.
    if connection.headers.get("x-shion-request") != "1":
        raise Forbidden("请求缺少会话安全校验")
    fetch_site = connection.headers.get("sec-fetch-site")
    if fetch_site and fetch_site not in {"same-origin", "none"}:
        raise Forbidden("不允许跨站会话请求")
    source = connection.headers.get("origin")
    if source is None:
        source = connection.headers.get("referer")
    if source is not None and (_origin(source) is None or _origin(source) != _origin(str(connection.url))):
        raise Forbidden("不允许跨站会话请求")
