from __future__ import annotations

import re
import secrets

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from loguru import logger
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.response import error_response
from app.common.errors import ServiceError
from app.core.logging import redact


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(_: Request, error: StarletteHTTPException) -> JSONResponse:
        message = error.detail if isinstance(error.detail, str) else "请求失败"
        return error_response(message, status_code=error.status_code, headers=error.headers)

    @app.exception_handler(ServiceError)
    async def handle_service_error(_: Request, error: ServiceError) -> JSONResponse:
        # 核心业务错误：消息为面向用户的中文说明，状态码与响应头沿用原 HTTP 语义。
        return error_response(
            error.detail,
            status_code=error.status_code,
            headers=error.headers,
            error_code=error.code,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
        # Only expose intentional validator messages, never request values or credentials.
        first = next(iter(error.errors()), {})
        message = "请求参数无效"
        if first.get("type") == "value_error":
            message = str(first.get("msg", "")).removeprefix("Value error, ") or message
        else:
            fields = [
                str(part)
                for part in first.get("loc", ())
                if isinstance(part, int) or isinstance(part, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", part)
            ]
            if fields:
                message += f"（字段：{'.'.join(fields)}）"
        return error_response(message, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, error: Exception) -> JSONResponse:
        request_id = secrets.token_hex(4)
        logger.opt(exception=error).error(
            "未处理异常 request_id={} method={} path={} error_type={}",
            request_id,
            request.method,
            redact(request.url.path),
            type(error).__name__,
        )
        return error_response(
            f"服务器内部错误，请稍后重试（请求 ID：{request_id}）", status_code=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
