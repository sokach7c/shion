"""Serve the unified Console/Portal SPA and locate the standalone camouflage page."""

import html
import json
import os
import re
from pathlib import Path

from fastapi import Request
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, RedirectResponse, Response

from app.api.session import session_cookie, set_session_cookie
from app.api.v1.deps import get_auth_state
from app.common.errors import NotFound, Unauthorized
from app.core.config import ConfigError
from app.services.subscription.portal import enter
from app.services.subscription.portal import verify as verify_portal

HASHED_ASSET = re.compile(r"^assets/.+-[A-Za-z0-9_-]{8,}\.[^/]+$")

_PORTAL_HEADERS = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}


def frontend_index() -> Path:
    return (Path(__file__).resolve().parents[3] / "shion-ui" / "dist" / "index.html").resolve()


def camouflage_page() -> Path:
    return (Path(__file__).resolve().parents[1] / "resources" / "camouflage.html").resolve()


def _render_spa_html(index: Path, asset_prefix: str, *, base_meta: str | None = None) -> str:
    content = index.read_text(encoding="utf-8")
    content = content.replace('href="./', f'href="{asset_prefix}').replace('src="./', f'src="{asset_prefix}')
    content = content.replace('href="/favicon.svg"', f'href="{asset_prefix}favicon.svg"')
    if base_meta is not None and "<head>" in content:
        meta = f'<meta name="shion-base" content="{html.escape(base_meta, quote=True)}" />'
        content = content.replace("<head>", f"<head>\n    {meta}", 1)
    return content


def mount_portal(app):
    root = frontend_index().parent / "portal"
    index = root / "index.html"
    manifest = root / "manifest.json"
    allowed = set()
    if manifest.is_file():
        chunks = json.loads(manifest.read_text(encoding="utf-8"))
        pending = ["index.html"]
        visited = set()
        while pending:
            key = pending.pop()
            if key in visited:
                continue
            visited.add(key)
            chunk = chunks[key]
            allowed.update([chunk["file"], *chunk.get("css", []), *chunk.get("assets", [])])
            pending.extend(chunk.get("imports", []))
            pending.extend(chunk.get("dynamicImports", []))
    portal_html: list[str] = []

    async def _require_portal_session(request: Request) -> bool:
        request.scope["shion.portal"] = True
        token_cookie = request.cookies.get(session_cookie(request), "")
        if not token_cookie:
            return False
        auth = get_auth_state(request)
        try:
            await verify_portal(auth, token_cookie)
        except Unauthorized:
            return False
        return True

    @app.api_route("/portal", methods=["GET", "HEAD"], include_in_schema=False)
    @app.api_route("/portal/", methods=["GET", "HEAD"], include_in_schema=False)
    async def portal(request: Request):
        request.scope["shion.portal"] = True
        tokens = request.query_params.getlist("token")
        if tokens:
            token = tokens[0] if len(tokens) == 1 else ""
            auth = get_auth_state(request)
            auth.security.external(request.client.host if request.client else "unknown", "portal", token)
            try:
                credential = await enter(auth, token, issue=request.method == "GET")
            except NotFound:
                return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
            if credential:
                response = RedirectResponse("/portal/", status_code=303, headers=_PORTAL_HEADERS)
                set_session_cookie(request, response, *credential)
                return response
            return Response(status_code=200, headers=_PORTAL_HEADERS)
        if not await _require_portal_session(request):
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        if not index.is_file():
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        if not portal_html:
            portal_html.append(_render_spa_html(index, "/portal/"))
        return HTMLResponse(portal_html[0], headers=_PORTAL_HEADERS)

    @app.api_route("/portal/favicon.svg", methods=["GET", "HEAD"], include_in_schema=False)
    async def portal_favicon(request: Request):
        if not await _require_portal_session(request):
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        candidate = (root / "favicon.svg").resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file():
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        request.scope["shion.static"] = True
        return FileResponse(
            candidate,
            headers={
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
            },
        )

    @app.api_route("/portal/assets/{asset_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def portal_assets(request: Request, asset_path: str):
        if not await _require_portal_session(request):
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        rel = f"assets/{asset_path}"
        parts = rel.split("/")
        if rel not in allowed or "\\" in asset_path or any(not part or part.startswith(".") for part in parts):
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        candidate = (root / rel).resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file():
            return PlainTextResponse("Not Found", status_code=404, headers=_PORTAL_HEADERS)
        request.scope["shion.static"] = True
        cache = "private, max-age=31536000, immutable" if HASHED_ASSET.fullmatch(rel) else "no-cache"
        return FileResponse(
            candidate,
            headers={
                "Cache-Control": cache,
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
            },
        )


def mount_frontend(app):
    index = frontend_index()
    root = index.parent
    if not index.is_file():
        if os.environ.get("SHION_REQUIRE_UI") == "1":
            raise ConfigError("前端构建产物缺失，请先构建 shion-ui")
        return

    html_cache: dict[str, str] = {}

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def frontend(request: Request, path: str):
        directory = root
        parts = path.split("/")
        if parts[0] in {
            "api",
            "v1",
            "sub-source",
            "s",
            "f",
            "r",
            "portal",
            "_shion_health",
            "docs",
            "redoc",
            "openapi.json",
        }:
            raise NotFound("页面不存在", code="page_not_found")
        if "\\" in path or any(part.startswith(".") for part in parts if part):
            raise NotFound("页面不存在", code="page_not_found")
        candidate = (directory / path).resolve()
        if not candidate.is_relative_to(directory):
            raise NotFound("页面不存在", code="page_not_found")
        if candidate.is_file() and candidate != index:
            request.scope["shion.static"] = True
            cache = "public, max-age=31536000, immutable" if HASHED_ASSET.fullmatch(path) else "no-cache"
            return FileResponse(
                candidate,
                headers={
                    "Cache-Control": cache,
                    "X-Content-Type-Options": "nosniff",
                    "Referrer-Policy": "no-referrer",
                },
            )
        if parts[0] == "assets" or any("." in part for part in parts):
            raise NotFound("页面不存在", code="page_not_found")
        base_path = request.scope.get("shion.base_path") or ""
        rendered = html_cache.get(base_path)
        if rendered is None:
            rendered = _render_spa_html(index, f"{base_path}/" if base_path else "/", base_meta=base_path)
            html_cache[base_path] = rendered
        request.scope["shion.static"] = True
        return HTMLResponse(
            rendered,
            headers={
                "Cache-Control": "no-cache",
                "Content-Security-Policy": "frame-ancestors 'none'",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
            },
        )
