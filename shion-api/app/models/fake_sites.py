from sqlalchemy import JSON, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID


class ClientFakeSite(EntityMixin, Base):
    """Desired and confirmed bindings remain separate until a matching receipt."""

    __tablename__ = "client_fake_sites"
    __table_args__ = ({"comment": "客户端伪装站绑定及操作回执"},)
    client_id: Mapped[str] = mapped_column(SnowflakeID(), unique=True, comment="客户端 ID")
    site_id: Mapped[str | None] = mapped_column(Text, index=True, comment="已确认网站 ID")
    pending_site_id: Mapped[str | None] = mapped_column(Text, index=True, comment="待部署网站 ID")
    address: Mapped[str] = mapped_column(Text, default="127.0.0.1", comment="已确认监听地址")
    port: Mapped[int] = mapped_column(Integer, default=20667, comment="已确认监听端口")
    operation_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="操作幂等 ID")
    status: Mapped[str] = mapped_column(Text, default="none", comment="操作确认状态")
    result: Mapped[dict] = mapped_column(JSON, default=dict, comment="脱敏操作回执")
    desired_access: Mapped[dict] = mapped_column(JSON, default=dict, comment="期望监听及证书版本")
    applied_access: Mapped[dict] = mapped_column(JSON, default=dict, comment="已确认监听及证书版本")
