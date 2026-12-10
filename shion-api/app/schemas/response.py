"""API 响应约定：成败由 HTTP 状态表达，信封只承载数据或错误说明。"""

from pydantic import BaseModel, Field


class ApiResponse[T](BaseModel):
    data: T


class ErrorResponse(BaseModel):
    msg: str
    # 稳定业务错误码（snake_case），供前端与 Agent 分支处理。
    error_code: str = Field(max_length=64, pattern=r"^[a-z][a-z0-9_]*$")
