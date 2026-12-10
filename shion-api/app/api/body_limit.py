"""Global request body limits: maximum size and read deadline for every HTTP route.

Pure ASGI so the limit applies while the body streams in, before any route parses it. When a
limit is hit the middleware answers itself and the application sees a client disconnect.
"""

from __future__ import annotations

import asyncio

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.response import error_response

# Covers the largest legitimate JSON body (Clash content up to 10M characters, JSON-escaped UTF-8).
BODY_LIMIT = 32 * 1024 * 1024
BODY_TIMEOUT = 15.0
PATH_LIMITS: dict[tuple[str, str], tuple[int, float]] = {
    ("POST", "/api/v1/setup/restore"): (512 * 1024 * 1024, 300.0),
}


class BodyLimitMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        limit: int = BODY_LIMIT,
        timeout: float = BODY_TIMEOUT,
        path_limits: dict[tuple[str, str], tuple[int, float]] | None = None,
    ) -> None:
        self.app = app
        self.limit = limit
        self.timeout = timeout
        self.path_limits = PATH_LIMITS if path_limits is None else path_limits

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit, timeout = self.path_limits.get(
            (scope.get("method", ""), scope.get("path", "")), (self.limit, self.timeout)
        )
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await self._reject(send, 413, limit)
            return

        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        received = 0
        body_done = False
        started = False
        rejected = False

        async def limited_receive() -> Message:
            nonlocal received, body_done, rejected
            if rejected:
                return {"type": "http.disconnect"}
            if body_done:
                return await receive()  # Only disconnect notifications remain; no deadline.
            try:
                async with asyncio.timeout_at(deadline):
                    message = await receive()
            except TimeoutError:
                return await reject(408)
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    return await reject(413)
                body_done = not message.get("more_body", False)
            return message

        async def reject(status: int) -> Message:
            nonlocal rejected
            rejected = True
            if not started:
                await self._reject(send, status, limit)
            return {"type": "http.disconnect"}

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if rejected:
                return
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except Exception:
            if not rejected:
                raise  # After a rejection the app only sees ClientDisconnect; the client already has its answer.

    async def _reject(self, send: Send, status: int, limit: int) -> None:
        if status == 413:
            response = error_response(
                f"请求体不能超过 {limit // (1024 * 1024)} MiB", status_code=413, error_code="payload_too_large"
            )
        else:
            response = error_response("读取请求体超时", status_code=408, error_code="payload_timeout")
        await response({"type": "http"}, _no_receive, send)


async def _no_receive() -> Message:
    return {"type": "http.disconnect"}
