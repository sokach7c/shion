from sqlalchemy import BigInteger, CheckConstraint, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, EntityMixin, SnowflakeID

from .storage_types import SessionDigest


class AuthSession(EntityMixin, Base):
    __tablename__ = "sessions"
    __table_args__ = (
        Index("ix_auth_session_user", "user_id"),
        Index("ix_sessions_expires_at", "expires_at"),
        CheckConstraint("expires_at > 0", name="ck_sessions_expiry"),
        {"comment": "登录会话"},
    )
    token: Mapped[str] = mapped_column(SessionDigest(), unique=True, comment="会话标识")
    user_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户 ID")
    expires_at: Mapped[int] = mapped_column(BigInteger, comment="到期时间（Unix 秒）")

    scope: Mapped[str] = mapped_column(String(16), default="console", comment="会话访问范围")
