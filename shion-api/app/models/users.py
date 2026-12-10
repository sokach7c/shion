from sqlalchemy import Boolean, CheckConstraint, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, EntityMixin, new_uuid
from app.models.enums import UserRole, check_in

from .storage_types import UTCText


class User(EntityMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(check_in("role", UserRole), name="ck_users_role"),
        Index("uq_users_username_ci", text("lower(username)"), unique=True),
        CheckConstraint("NOT builtin OR (role = 'admin' AND enabled)", name="ck_users_builtin"),
        Index(
            "uq_users_builtin", "builtin", unique=True, postgresql_where=text("builtin"), sqlite_where=text("builtin")
        ),
        {"comment": "用户"},
    )
    username: Mapped[str] = mapped_column(String(64), comment="用户名")
    password_hash: Mapped[str] = mapped_column(Text, comment="密码哈希")
    role: Mapped[str] = mapped_column(String(16), default="user", comment="角色")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, comment="启用状态")
    login_enabled: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false"), comment="允许账密登录"
    )
    builtin: Mapped[bool] = mapped_column(Boolean, default=False, comment="内置管理员")
    nickname: Mapped[str] = mapped_column(String(128), default="", comment="昵称")
    avatar: Mapped[str | None] = mapped_column(Text, comment="头像")
    email: Mapped[str] = mapped_column(String(254), default="", comment="邮箱")
    phone: Mapped[str] = mapped_column(String(32), default="", comment="电话")
    last_login_at: Mapped[str | None] = mapped_column(UTCText(), comment="最后登录时间")
    uuid: Mapped[str] = mapped_column(String(36), unique=True, default=new_uuid, comment="用户 UUID")
