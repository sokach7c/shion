"""统一成功响应 ``{data}`` 和错误响应 ``{msg, error_code}``；HTTP 状态与认证、限流响应头保持原语义。"""

from __future__ import annotations

from collections.abc import Mapping

from fastapi.responses import JSONResponse

from app.schemas.response import ApiResponse, ErrorResponse


def ok[T](data: T) -> ApiResponse[T]:
    return ApiResponse(data=data)


def error_response(
    message: str,
    *,
    status_code: int,
    headers: Mapping[str, str] | None = None,
    error_code: str | None = None,
) -> JSONResponse:
    body = ErrorResponse(msg=message, error_code=error_code or f"http_{status_code}")
    return JSONResponse(
        body.model_dump(mode="json", exclude_none=True),
        status_code=status_code,
        headers=headers,
    )
