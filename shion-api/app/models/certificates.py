"""Certificate material, immutable versions and deployment receipts; no physical foreign keys."""

from sqlalchemy import JSON, Boolean, CheckConstraint, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, EntityMixin, SnowflakeID, new_id
from .enums import CertificateSource, DnsProvider, ExecutionStatus, ReloadMode, check_in
from .storage_types import EncryptedJSON, EncryptedText, UTCText


class CertificateDnsCredential(EntityMixin, Base):
    __tablename__ = "certificate_dns_credentials"
    __table_args__ = (
        CheckConstraint(check_in("provider", DnsProvider), name="ck_certificate_dns_credentials_provider"),
        Index("uq_certificate_dns_credentials_name_lower", text("lower(name)"), unique=True),
        {"comment": "证书 DNS 凭据"},
    )
    name: Mapped[str] = mapped_column(Text, comment="名称")
    provider: Mapped[str] = mapped_column(Text, default="cloudflare", comment="DNS 厂商")
    secret: Mapped[dict] = mapped_column(EncryptedJSON("certificates.dns"), comment="加密 DNS 凭据")


class Certificate(EntityMixin, Base):
    __tablename__ = "certificates"
    __table_args__ = (
        CheckConstraint(
            "(source = 'self_signed' AND validity_days IS NOT NULL AND validity_days BETWEEN 7 AND 3650 "
            "AND renew_before_days < validity_days AND dns_provider_id IS NULL) "
            "OR (source <> 'self_signed' AND validity_days IS NULL)",
            name="ck_certificates_local_validity",
        ),
        CheckConstraint(check_in("source", CertificateSource), name="ck_certificates_source"),
        CheckConstraint("propagation_seconds BETWEEN 30 AND 600", name="ck_certificates_propagation"),
        CheckConstraint("renew_before_days BETWEEN 1 AND 60", name="ck_certificates_renewal"),
        Index("uq_certificates_name_lower", text("lower(name)"), unique=True),
        {"comment": "证书"},
    )
    name: Mapped[str] = mapped_column(Text, comment="名称")
    source: Mapped[str] = mapped_column(Text, comment="来源")
    domains: Mapped[list] = mapped_column(JSON, default=list, comment="证书域名 SAN")
    ip_addresses: Mapped[list] = mapped_column(JSON, default=list, comment="IP SAN")
    validity_days: Mapped[int | None] = mapped_column(Integer, comment="本地证书有效天数")
    email: Mapped[str] = mapped_column(String(254), default="", comment="联系邮箱")
    dns_provider_id: Mapped[str | None] = mapped_column(SnowflakeID(), index=True, comment="DNS 凭据 ID")
    staging: Mapped[bool] = mapped_column(Boolean, default=False, comment="使用 ACME 测试环境")
    auto_renew: Mapped[bool] = mapped_column(Boolean, default=False, comment="自动续签标记")
    auto_deploy: Mapped[bool] = mapped_column(Boolean, default=False, comment="自动部署标记")
    propagation_seconds: Mapped[int] = mapped_column(Integer, default=60, comment="DNS 传播等待（秒）")
    renew_before_days: Mapped[int] = mapped_column(Integer, default=30, comment="到期前续签天数")
    current_version_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="当前证书版本 ID")
    revision: Mapped[str] = mapped_column(SnowflakeID(), default=new_id, comment="配置修订 ID")
    next_attempt_at: Mapped[str | None] = mapped_column(UTCText(), comment="下次签发尝试时间")
    last_error: Mapped[str | None] = mapped_column(Text, comment="最近签发错误摘要")


class CertificateVersion(EntityMixin, Base):
    __tablename__ = "certificate_versions"
    __table_args__ = (
        CheckConstraint("expires_at > issued_at", name="ck_certificate_versions_period"),
        CheckConstraint("length(fingerprint) = 64", name="ck_certificate_versions_fingerprint"),
        {"comment": "证书版本"},
    )
    certificate_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="证书 ID")
    material: Mapped[dict] = mapped_column(EncryptedJSON("certificates.material"), comment="加密证书及私钥")
    staging: Mapped[bool] = mapped_column(Boolean, default=False, comment="签发时使用 ACME 测试环境")
    fingerprint: Mapped[str] = mapped_column(Text, comment="证书 SHA256 指纹")
    domains: Mapped[list] = mapped_column(JSON, comment="证书域名 SAN")
    ip_addresses: Mapped[list] = mapped_column(JSON, default=list, comment="IP SAN")
    issuer: Mapped[str] = mapped_column(Text, comment="证书签发者")
    issued_at: Mapped[str] = mapped_column(UTCText(), comment="证书生效时间")
    expires_at: Mapped[str] = mapped_column(UTCText(), comment="到期时间")


class CertificateTarget(EntityMixin, Base):
    __tablename__ = "certificate_targets"
    __table_args__ = (
        CheckConstraint(check_in("reload", ReloadMode), name="ck_certificate_targets_reload"),
        CheckConstraint("command_timeout BETWEEN 1 AND 300", name="ck_certificate_targets_timeout"),
        CheckConstraint(
            "cert_path <> private_key_path AND substr(cert_path,1,1) = '/' AND substr(private_key_path,1,1) = '/'",
            name="ck_certificate_targets_paths",
        ),
        {"comment": "证书部署目标"},
    )
    certificate_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="证书 ID")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="客户端 ID")
    managed_site_id: Mapped[str | None] = mapped_column(SnowflakeID(), index=True, comment="受管网站实例 ID")
    cert_path: Mapped[str] = mapped_column(Text, comment="证书绝对路径")
    private_key_path: Mapped[str] = mapped_column(Text, comment="私钥绝对路径")
    reload: Mapped[str] = mapped_column(Text, default="none", comment="部署后重载方式")
    command: Mapped[str] = mapped_column(EncryptedText("certificates.command"), default="", comment="加密部署后命令")
    command_timeout: Mapped[int] = mapped_column(Integer, default=60, comment="命令超时秒数")
    revision: Mapped[str] = mapped_column(SnowflakeID(), default=new_id, comment="配置修订 ID")


class CertificateExecution(EntityMixin, Base):
    __tablename__ = "certificate_executions"
    __table_args__ = (
        CheckConstraint("duration_ms IS NULL OR duration_ms >= 0", name="ck_certificate_executions_duration"),
        CheckConstraint("exit_code IS NULL OR exit_code BETWEEN -1 AND 255", name="ck_certificate_executions_exit"),
        CheckConstraint(check_in("status", ExecutionStatus), name="ck_certificate_executions_status"),
        CheckConstraint(check_in("file_status", ExecutionStatus), name="ck_certificate_executions_file_status"),
        CheckConstraint(check_in("reload_status", ExecutionStatus), name="ck_certificate_executions_reload_status"),
        CheckConstraint(check_in("command_status", ExecutionStatus), name="ck_certificate_executions_command_status"),
        Index("ix_certificate_executions_version_id", "version_id", "id"),
        {"comment": "证书部署回执"},
    )
    target_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="部署目标 ID")
    client_id: Mapped[str] = mapped_column(SnowflakeID(), index=True, comment="客户端 ID")
    version_id: Mapped[str] = mapped_column(SnowflakeID(), comment="证书版本 ID")
    target_revision: Mapped[str] = mapped_column(SnowflakeID(), default=new_id, comment="部署目标修订 ID")
    task_id: Mapped[str | None] = mapped_column(SnowflakeID(), comment="后台任务 ID")
    snapshot: Mapped[dict] = mapped_column(EncryptedJSON("certificates.snapshot"), comment="加密部署参数快照")
    status: Mapped[str] = mapped_column(Text, default="pending", comment="状态")
    file_status: Mapped[str] = mapped_column(Text, default="pending", comment="证书文件安装状态")
    reload_status: Mapped[str] = mapped_column(Text, default="pending", comment="服务重载状态")
    command_status: Mapped[str] = mapped_column(Text, default="pending", comment="命令结果")
    exit_code: Mapped[int | None] = mapped_column(Integer, comment="命令退出码")
    duration_ms: Mapped[int | None] = mapped_column(Integer, comment="命令耗时毫秒")
    error_code: Mapped[str | None] = mapped_column(Text, comment="错误码")
