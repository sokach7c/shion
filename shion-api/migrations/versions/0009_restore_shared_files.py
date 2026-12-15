"""Restore encrypted shared configuration files."""

import sqlalchemy as sa
from alembic import op

revision = "0009_restore_shared_files"
down_revision = "0008_plan_defaults"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "shared_files",
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False, comment="主键"),
        sa.Column("path", sa.String(length=255), nullable=False, comment="规范化相对路径"),
        sa.Column("path_key", sa.String(length=255), nullable=False, comment="小写路径唯一键"),
        sa.Column("name", sa.String(length=120), nullable=False, comment="展示名称"),
        sa.Column("format", sa.String(length=16), nullable=False, comment="正文格式"),
        sa.Column("description", sa.String(length=255), nullable=False, comment="备注说明"),
        sa.Column("content_secret", sa.Text(), nullable=False, comment="加密文件正文"),
        sa.Column("size_bytes", sa.Integer(), nullable=False, comment="正文 UTF-8 字节数"),
        sa.Column("content_sha256", sa.String(length=64), nullable=False, comment="正文 SHA256 摘要"),
        sa.Column("enabled", sa.Boolean(), nullable=False, comment="公开访问标记"),
        sa.Column("last_accessed_at", sa.Text(), nullable=True, comment="最近公开访问时间"),
        sa.Column("created_at", sa.Text(), nullable=False, comment="创建时间"),
        sa.Column("updated_at", sa.Text(), nullable=False, comment="更新时间"),
        sa.CheckConstraint("format IN ('yaml', 'json', 'plaintext')", name="ck_shared_files_format"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_shared_files")),
        sa.UniqueConstraint("path_key", name=op.f("uq_shared_files_path_key")),
        comment="共享配置文件",
    )


def downgrade():
    op.drop_table("shared_files")
