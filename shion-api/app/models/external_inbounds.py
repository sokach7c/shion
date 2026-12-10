"""外部节点快照；不自动刷新或部署。"""

from sqlalchemy import CheckConstraint, Index, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, EntityMixin
from app.models.storage_types import EncryptedJSON, EncryptedText


class ExternalInbound(EntityMixin, Base):
    __tablename__ = "external_inbounds"
    __table_args__ = (
        CheckConstraint("port BETWEEN 1 AND 65535", name="ck_external_inbounds_port"),
        Index("ix_external_inbounds_source", "source"),
        {"comment": "外部节点快照"},
    )
    source: Mapped[str] = mapped_column(Text, comment="来源分组")
    name: Mapped[str] = mapped_column(Text, comment="节点名称")
    protocol: Mapped[str] = mapped_column(Text, comment="协议")
    server: Mapped[str] = mapped_column(Text, comment="服务器地址")
    port: Mapped[int] = mapped_column(Integer, comment="服务器端口")
    config_secret: Mapped[dict] = mapped_column(EncryptedJSON("external_inbounds.config"), comment="节点配置密文")
    original_link_secret: Mapped[str | None] = mapped_column(
        EncryptedText("external_inbounds.link"), comment="原始分享链接密文"
    )
