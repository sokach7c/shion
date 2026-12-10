from sqlalchemy import Boolean, CheckConstraint, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID
from .storage_types import PlainJSON, UTCText


class ClientToolExecution(EntityMixin, Base):
    __tablename__ = "client_tool_executions"
    __table_args__ = (
        Index("ix_client_tool_executions_client_id", "client_id", "id"),
        Index("ix_client_tool_executions_client_tool", "client_id", "tool_id", "id"),
        CheckConstraint(
            "status IN ('running','succeeded','failed','timed_out','cancelled','unknown')",
            name="ck_client_tool_executions_status",
        ),
        {"comment": "客户端实用工具脚本执行记录"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    tool_id: Mapped[str] = mapped_column(String(64), comment="工具标识")
    action: Mapped[str] = mapped_column(String(64), comment="执行动作")
    status: Mapped[str] = mapped_column(String(24), default="running", comment="执行状态")
    actor: Mapped[str] = mapped_column(String(120), default="", comment="触发操作者")
    script_sha256: Mapped[str] = mapped_column(String(64), comment="下发脚本 SHA-256")
    params: Mapped[dict] = mapped_column(PlainJSON(), default=dict, comment="执行参数")
    exit_code: Mapped[int | None] = mapped_column(Integer, comment="进程退出码")
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, comment="执行耗时（毫秒）")
    output: Mapped[str] = mapped_column(Text, default="", comment="终端输出")
    truncated: Mapped[bool] = mapped_column(Boolean, default=False, comment="输出是否截断")
    result: Mapped[dict | None] = mapped_column(PlainJSON(), comment="结构化结果")
    error_message: Mapped[str] = mapped_column(Text, default="", comment="错误说明")
    finished_at: Mapped[str | None] = mapped_column(UTCText(), comment="结束时间")
