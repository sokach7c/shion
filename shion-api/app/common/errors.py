"""业务错误与 Agent 应答错误：核心逻辑只抛出这些异常，不依赖 Web 框架。

每类错误携带对外状态码（`status_code`）、可直接展示的中文消息（`detail`），以及可选的稳定业务
错误码（`code`）。API 层的异常处理器统一转换为响应；审计按 `status_code` 记录失败结果。需要额外
响应头（如 `WWW-Authenticate`、`Retry-After`）时通过 `headers` 传入。
"""


class ServiceError(Exception):
    status_code = 400

    def __init__(
        self,
        detail: str = "请求失败",
        *,
        code: str | None = None,
        status_code: int | None = None,
        headers: dict[str, str] | None = None,
    ):
        super().__init__(detail)
        self.detail = detail
        self.code = code or type(self).__name__.lower()
        if status_code is not None:
            self.status_code = status_code
        self.headers = headers


class Unauthorized(ServiceError):
    status_code = 401


class Forbidden(ServiceError):
    status_code = 403


class NotFound(ServiceError):
    status_code = 404


class Conflict(ServiceError):
    status_code = 409


class PreconditionFailed(ServiceError):
    status_code = 412


class TooLarge(ServiceError):
    status_code = 413


class Invalid(ServiceError):
    status_code = 422


class RateLimited(ServiceError):
    status_code = 429


class UpstreamError(ServiceError):
    status_code = 502


class Unavailable(ServiceError):
    status_code = 503


class AgentResponseError(ConnectionError):
    """已收到明确 RPC 响应，与断连/响应丢失区分；异常文本不暴露远端正文；detail 仅供明确允许展示远端消息的接口使用。"""

    def __init__(self, status, body=None):
        detail = body.get("error") if isinstance(body, dict) else None
        self.detail = detail[:500] if isinstance(detail, str) else ""
        self.status = status if type(status) is int else None
        self.retryable = self.status in {408, 429, 502, 503, 504}
        safe_status = self.status if self.status is not None else "无效状态码"
        super().__init__(f"Agent 操作失败（HTTP {safe_status}），请核对远端状态")
