"""Origin routing before either redirects or application route dispatch."""

from typing import Any
from urllib.parse import urlsplit

_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}

PORTAL_API = {
    "/api/v1/auth/logout",
    "/api/v1/auth/session",
    "/api/v1/my/subscription",
    "/api/v1/my/subscription/reset-link",
    "/api/v1/my/subscription/renew-link",
    "/api/v1/my/subscription/export",
}


async def classify(listener, secure_port, scope, send):
    if scope["type"] not in {"http", "websocket"}:
        return True
    hosts = [v.decode("latin1") for k, v in scope.get("headers", []) if k == b"host"]
    port = None
    try:
        authority = urlsplit("//" + hosts[0]) if len(hosts) == 1 else None
        port = authority.port if authority else None
        host = (
            authority.hostname
            if authority
            and not (authority.username is not None or authority.path or authority.query or authority.fragment)
            else None
        )
    except ValueError:
        host = None
    if host:
        try:
            host = host.encode("idna").decode().lower()
        except UnicodeError:
            host = None
    try:
        master = urlsplit(listener.public_url)
        master_host = master.hostname.encode("idna").decode().lower() if master.hostname else None
        sub = urlsplit(listener.subscription_url or listener.public_url)
        sub_host = sub.hostname.encode("idna").decode().lower() if sub.hostname else None
        _ = master.port, sub.port
    except ValueError:
        await send_not_found(scope, send)
        return False
    distinct_sub = bool(sub_host and sub_host != master_host)
    path = scope["path"]
    local = host in _LOOPBACK_HOSTS and (scope.get("client") or ("",))[0] in {"127.0.0.1", "::1"}
    default_loopback_master = not secure_port and not distinct_sub and master_host in _LOOPBACK_HOSTS
    tls_host = scope.get("state", {}).get("tls_hostname")
    portal_header = (b"x-shion-portal", b"1") in scope.get("headers", [])
    portal_page = path in {"/portal", "/portal/"}
    portal_assets = path.startswith("/portal/assets/") or path == "/portal/favicon.svg"
    download = path.startswith("/f/") or (path.startswith("/s/") and len(path.split("/")) == 3)
    portal = portal_page or portal_assets or portal_header or download or path.startswith("/portal/")
    on_sub = distinct_sub and host == sub_host
    scope["shion.on_sub"] = on_sub
    scope["shion.portal"] = portal or on_sub
    origin = sub if on_sub else master
    scope["shion.origin"] = origin.geturl()
    if on_sub or portal:
        default_port = 443 if secure_port else 80
        expected_port = origin.port or (443 if origin.scheme == "https" else 80)
        allowed = (
            scope["type"] == "http"
            and bool(sub_host)
            and host == sub_host
            and (not secure_port or tls_host == host)
            and (port or default_port) == expected_port
            and (portal_page or portal_assets or download or (portal_header and path in PORTAL_API))
        )
    else:
        allowed = (
            (local or bool(host) and (not master_host or default_loopback_master or host == master_host))
            and (not tls_host or tls_host == host)
            and path.rstrip("/") != "/portal-login"
        )
    if allowed:
        return True
    await send_not_found(scope, send)
    return False


_NOT_FOUND_BODY = b"Not Found"
_NOT_FOUND_HEADERS = (
    (b"content-type", b"text/plain; charset=utf-8"),
    (b"content-length", str(len(_NOT_FOUND_BODY)).encode("ascii")),
    (b"cache-control", b"no-store"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
)


async def send_not_found(scope: dict[str, Any], send) -> None:
    """The single anti-probe rejection: byte-identical wherever a request is refused or masked."""
    if scope["type"] == "websocket":
        await send({"type": "websocket.close", "code": 1008})
        return
    await send({"type": "http.response.start", "status": 404, "headers": list(_NOT_FOUND_HEADERS)})
    await send({"type": "http.response.body", "body": b"" if scope.get("method") == "HEAD" else _NOT_FOUND_BODY})
