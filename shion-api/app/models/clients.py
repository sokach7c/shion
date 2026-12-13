from datetime import date
from decimal import Decimal

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base, EntityMixin, SnowflakeID, TimestampMixin
from .enums import BillingCycle, ClientColor, ConnectionMode, Currency, check_in
from .storage_types import BusinessDecimal, CoordinateDecimal, EncryptedText, PlainJSON, UTCText


class ClientRuntime(TimestampMixin, Base):
    """Agent 上报的机器信息、GEO 与在线时间；与客户端一对一，心跳只写本表。"""

    __tablename__ = "client_runtime"
    __table_args__ = (
        CheckConstraint("latitude IS NULL OR latitude BETWEEN -90 AND 90", name="ck_client_runtime_latitude"),
        CheckConstraint("longitude IS NULL OR longitude BETWEEN -180 AND 180", name="ck_client_runtime_longitude"),
        CheckConstraint("(latitude IS NULL) = (longitude IS NULL)", name="ck_client_runtime_coordinates_pair"),
        {"comment": "客户端运行状态（Agent 上报）"},
    )
    id: Mapped[str] = mapped_column(
        SnowflakeID(), primary_key=True, autoincrement=False, sort_order=-100, comment="主键（与客户端 ID 相同）"
    )
    authorization_receipt: Mapped[dict] = mapped_column(PlainJSON(), default=dict, comment="授权与账本回执")
    hostname: Mapped[str | None] = mapped_column(String(255), comment="主机名")
    os_name: Mapped[str | None] = mapped_column(String(255), comment="操作系统")
    kernel_version: Mapped[str | None] = mapped_column(String(255), comment="内核版本")
    arch: Mapped[str | None] = mapped_column(String(64), comment="架构")
    cpu_model: Mapped[str | None] = mapped_column(String(255), comment="CPU型号")
    cpu_cores: Mapped[int | None] = mapped_column(Integer, comment="CPU核心数")
    memory_total_bytes: Mapped[int | None] = mapped_column(BigInteger, comment="内存容量（字节）")
    disk_total_bytes: Mapped[int | None] = mapped_column(BigInteger, comment="磁盘容量（字节）")
    ipv4: Mapped[str | None] = mapped_column(String(45), comment="IPv4地址")
    ipv6: Mapped[str | None] = mapped_column(String(45), comment="IPv6地址")
    country: Mapped[str | None] = mapped_column(String(120), comment="GEO国家或地区")
    city: Mapped[str | None] = mapped_column(String(120), comment="GEO城市")
    latitude: Mapped[float | None] = mapped_column(CoordinateDecimal(), comment="GEO纬度")
    longitude: Mapped[float | None] = mapped_column(CoordinateDecimal(), comment="GEO经度")
    agent_version: Mapped[str | None] = mapped_column(String(64), comment="Agent版本")
    bound_machine_id: Mapped[str | None] = mapped_column(String(64), comment="绑定的服务器唯一标识")
    first_seen_at: Mapped[str | None] = mapped_column(UTCText(), comment="首次接入时间")
    last_seen_at: Mapped[str | None] = mapped_column(UTCText(), comment="最近在线时间")
    info_updated_at: Mapped[str | None] = mapped_column(UTCText(), comment="机器信息更新时间")


class Client(EntityMixin, Base):
    __tablename__ = "clients"
    __table_args__ = (
        CheckConstraint("domain IS NULL OR length(domain) BETWEEN 1 AND 253", name="ck_clients_domain_length"),
        Index("uq_clients_name_ci", text("lower(name)"), unique=True),
        Index("ix_clients_group_name", "group_name"),
        Index("ix_clients_expires_at", "expires_at"),
        Index("ix_clients_order", "sort_order", "created_at", "id"),
        CheckConstraint(check_in("color", ClientColor), name="ck_clients_color"),
        CheckConstraint(check_in("price_currency", Currency), name="ck_clients_price_currency"),
        CheckConstraint(check_in("billing_cycle", BillingCycle), name="ck_clients_billing_cycle"),
        CheckConstraint(check_in("connection_mode", ConnectionMode), name="ck_clients_connection_mode"),
        CheckConstraint(
            "connection_mode NOT IN ('http','pull') OR (agent_address IS NOT NULL AND length(agent_address) > 0)",
            name="ck_clients_agent_address_required",
        ),
        CheckConstraint("length(token_hash) = 64", name="ck_clients_token_digest"),
        {"comment": "客户端"},
    )
    name: Mapped[str] = mapped_column(String(120), comment="名称")
    domain: Mapped[str | None] = mapped_column(String(253), comment="分享链接与订阅域名")
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, comment="收藏标记")
    color: Mapped[str] = mapped_column(String(16), default="sky", comment="图表颜色")
    group_name: Mapped[str] = mapped_column(String(120), default="", comment="分组")
    notes: Mapped[str] = mapped_column(Text, default="", comment="备注")
    tags: Mapped[list[str]] = mapped_column(JSON, default=list, comment="标签")
    provider: Mapped[str] = mapped_column(String(120), default="", comment="服务商")
    route_info: Mapped[str] = mapped_column(Text, default="", comment="线路说明")
    bandwidth_mbps: Mapped[int | None] = mapped_column(BigInteger, comment="带宽（整数 Mbps）")
    sort_order: Mapped[int] = mapped_column(Integer, default=0, comment="排序")
    price_amount: Mapped[Decimal] = mapped_column(BusinessDecimal(18), default=Decimal(0), comment="费用")
    price_currency: Mapped[str] = mapped_column(String(3), default="USD", comment="币种")
    billing_cycle: Mapped[str] = mapped_column(String(16), default="month", comment="计费周期")
    purchased_on: Mapped[date | None] = mapped_column(Date, comment="购买日期")
    expires_at: Mapped[str | None] = mapped_column(UTCText(), comment="到期时间")
    auto_renew: Mapped[bool] = mapped_column(Boolean, default=False, comment="自动续费标记")
    traffic_limit_bytes: Mapped[int | None] = mapped_column(BigInteger, comment="流量额度（字节）")
    traffic_block_percent: Mapped[int] = mapped_column(
        Integer, default=0, comment="新入站阻断阈值（额度百分比，可超过 100）"
    )
    traffic_reset_day: Mapped[int] = mapped_column(SmallInteger, default=1, comment="流量重置日")
    traffic_count_mode: Mapped[str] = mapped_column(
        String(16), default="two_way", comment="网卡流量统计方式：one_way 单向取上下行较大者，two_way 双向相加"
    )
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, comment="接入开关")
    maintenance: Mapped[bool] = mapped_column(Boolean, default=False, comment="维护标记")
    connection_mode: Mapped[str] = mapped_column(String(16), default="auto", comment="连接方式")
    agent_address: Mapped[str | None] = mapped_column(String(2048), comment="Agent地址")
    show_ipv6: Mapped[bool] = mapped_column(Boolean, default=True, comment="显示IPv6")
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, comment="接入凭据哈希")
    token_ciphertext: Mapped[str] = mapped_column(EncryptedText("clients.token"), comment="接入凭据密文")

    # 无物理外键：关联由业务维护，随客户端一并创建和删除；查询客户端时同时载入运行状态。
    runtime: Mapped[ClientRuntime] = relationship(
        primaryjoin="Client.id == foreign(ClientRuntime.id)",
        uselist=False,
        lazy="joined",
        cascade="all, delete-orphan",
    )
