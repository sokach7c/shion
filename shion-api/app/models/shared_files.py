"""Encrypted shared configuration files; directories are implicit in paths."""

from sqlalchemy import Boolean, CheckConstraint, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin
from .storage_types import EncryptedText, UTCText


class SharedFile(EntityMixin, Base):
    __tablename__ = "shared_files"
    __table_args__ = (
        CheckConstraint("format IN ('yaml', 'json', 'plaintext')", name="ck_shared_files_format"),
        {"comment": "共享配置文件"},
    )

    path: Mapped[str] = mapped_column(String(255), nullable=False, comment="规范化相对路径")
    path_key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, comment="小写路径唯一键")
    name: Mapped[str] = mapped_column(String(120), nullable=False, comment="展示名称")
    format: Mapped[str] = mapped_column(String(16), nullable=False, default="plaintext", comment="正文格式")
    description: Mapped[str] = mapped_column(String(255), nullable=False, default="", comment="备注说明")
    content_secret: Mapped[str] = mapped_column(
        EncryptedText("shared_files.content"), nullable=False, default="", comment="加密文件正文"
    )
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0, comment="正文 UTF-8 字节数")
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False, default="", comment="正文 SHA256 摘要")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, comment="公开访问标记")
    last_accessed_at: Mapped[str | None] = mapped_column(UTCText(), nullable=True, comment="最近公开访问时间")
