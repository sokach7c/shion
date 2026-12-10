"""Cloudflare WARP 账户、配置快照与操作记录。"""

from sqlalchemy import JSON, Boolean, CheckConstraint, Text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID, new_id
from .enums import WarpAction, WarpOperationStatus, WarpStatus, check_in
from .storage_types import EncryptedJSON, UTCText


class WarpAccount(EntityMixin, Base):
    __tablename__ = "warp_accounts"
    __table_args__ = (
        CheckConstraint(check_in("status", WarpStatus), name="ck_warp_accounts_status"),
        {"comment": "WARP 账户"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), unique=True, comment="客户端 ID")
    status: Mapped[str] = mapped_column(Text, default="unregistered", comment="状态")
    device_id: Mapped[str | None] = mapped_column(Text, comment="WARP 设备标识")
    addr_v4: Mapped[str | None] = mapped_column(Text, comment="WARP IPv4 地址")
    addr_v6: Mapped[str | None] = mapped_column(Text, comment="WARP IPv6 地址")
    license_active: Mapped[bool] = mapped_column(Boolean, default=False, comment="WARP 许可证有效标记")
    current_profile_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="当前配置快照")
    revision: Mapped[str] = mapped_column(SnowflakeID(), default=new_id, comment="配置修订 ID")
    reported_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近回执时间")


class WarpProfile(EntityMixin, Base):
    __tablename__ = "warp_profiles"
    __table_args__ = (
        CheckConstraint("digest IS NULL OR length(digest) = 64", name="ck_warp_profiles_digest"),
        {"comment": "WARP 配置快照"},
    )
    device_id: Mapped[str] = mapped_column(Text, comment="设备身份")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="客户端")
    material: Mapped[list] = mapped_column(EncryptedJSON("warp.material"), comment="加密 WireGuard 配置")
    digest: Mapped[str | None] = mapped_column(Text, comment="配置摘要")


class WarpOperation(EntityMixin, Base):
    __tablename__ = "warp_operations"
    __table_args__ = (
        CheckConstraint(check_in("status", WarpOperationStatus), name="ck_warp_operations_status"),
        CheckConstraint(check_in("action", WarpAction), name="ck_warp_operations_action"),
        {"comment": "WARP 操作记录"},
    )
    client_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="客户端")
    task_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="执行任务")
    action: Mapped[str] = mapped_column(Text, comment="操作")
    payload: Mapped[dict] = mapped_column(EncryptedJSON("warp.payload"), comment="加密参数快照")
    status: Mapped[str] = mapped_column(Text, default="pending", comment="结果状态")
    result: Mapped[dict] = mapped_column(JSON, default=dict, comment="脱敏结果")
