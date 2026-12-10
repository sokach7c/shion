from sqlalchemy import CheckConstraint, Index, Integer, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID
from .enums import PublicationStatus, check_in
from .storage_types import EncryptedJSON, EncryptedText, PlainJSON


class InboundIdentity(EntityMixin, Base):
    __tablename__ = "inbound_identities"
    __table_args__ = (
        UniqueConstraint("client_id", "editor_id"),
        {"comment": "稳定入站身份"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    editor_id: Mapped[str] = mapped_column(Text, comment="编辑器内稳定入站标识")


class XrayVersion(EntityMixin, Base):
    __tablename__ = "xray_versions"
    __table_args__ = (
        UniqueConstraint("client_id", "version"),
        CheckConstraint("version > 0", name="ck_xray_versions_version"),
        CheckConstraint(
            "restored_from IS NULL OR (restored_from > 0 AND restored_from < version)",
            name="ck_xray_versions_restore",
        ),
        CheckConstraint("length(digest) = 64", name="ck_xray_versions_digest"),
        {"comment": "Xray 配置版本"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    version: Mapped[int] = mapped_column(Integer, comment="客户端内配置版本号")
    editor: Mapped[dict] = mapped_column(EncryptedJSON("xray_versions.editor"), comment="加密编辑配置快照")
    config: Mapped[str] = mapped_column(EncryptedText("xray_versions.config"), comment="加密内核配置")
    digest: Mapped[str] = mapped_column(Text, comment="配置 SHA256 摘要")
    actor: Mapped[str] = mapped_column(Text, comment="操作者名称快照")
    description: Mapped[str] = mapped_column(Text, comment="说明")
    restored_from: Mapped[int | None] = mapped_column(Integer, comment="恢复来源版本号")


class XrayPublication(EntityMixin, Base):
    __tablename__ = "xray_publications"
    __table_args__ = (
        Index("ix_xray_publications_client_id", "client_id", "id"),
        CheckConstraint("version > 0", name="ck_xray_publications_version"),
        CheckConstraint(check_in("status", PublicationStatus), name="ck_xray_publications_status"),
        {"comment": "Xray 发布记录"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), comment="客户端 ID")
    version: Mapped[int] = mapped_column(Integer, comment="客户端内配置版本号")
    status: Mapped[str] = mapped_column(Text, comment="状态")
    log_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="审计记录 ID")
    report: Mapped[dict] = mapped_column(PlainJSON(), default=dict, comment="执行回执")
