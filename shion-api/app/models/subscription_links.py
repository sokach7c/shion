"""订阅分发短链；访问凭据加密保存，摘要用于查找。"""

from sqlalchemy import CheckConstraint, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID
from .storage_types import EncryptedText, UTCText


class SubscriptionLink(EntityMixin, Base):
    __tablename__ = "subscription_links"
    __table_args__ = (
        CheckConstraint("kind IN ('personal', 'clash')", name="ck_subscription_links_kind"),
        UniqueConstraint("kind", "target_id", name="uq_subscription_links_kind_target"),
        {"comment": "订阅分发短链"},
    )
    kind: Mapped[str] = mapped_column(String(16), comment="订阅类型")
    target_id: Mapped[str] = mapped_column(SnowflakeID(), comment="用户或 Clash 订阅 ID")
    token_digest: Mapped[str] = mapped_column(String(64), unique=True, comment="访问凭据摘要")
    token_secret: Mapped[str] = mapped_column(EncryptedText("subscription_links.token"), comment="访问凭据密文")
    expires_at: Mapped[str | None] = mapped_column(UTCText(), comment="到期时间")
    last_accessed_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近访问时间")
