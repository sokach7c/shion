"""与服务器配置编辑器一致的持久化模型；拒绝未知和不完整配置。"""

import ipaddress
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.common.urls import valid_host
from app.schemas.ids import ID, canonical_id
from app.schemas.plans import IPFilter


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Transport(Model):
    network: Literal["tcp", "ws", "grpc", "httpupgrade", "xhttp", "kcp"]
    path: str
    host: str
    service_name: str = Field(serialization_alias="serviceName")
    mode: Literal["auto", "packet-up", "stream-up", "stream-one"]


class TLS(Model):
    server_name: str = Field(serialization_alias="serverName")
    alpn: list[Literal["h3", "h2", "http/1.1"]]
    cert_file: str = Field(serialization_alias="certFile")
    key_file: str = Field(serialization_alias="keyFile")
    fingerprint: str
    allow_insecure: bool = Field(serialization_alias="allowInsecure")


class RealityServer(Model):
    require_mlkem: bool = Field(serialization_alias="requireMlkem", default=False, strict=True)
    target: str
    server_names: list[str] = Field(serialization_alias="serverNames")
    private_key: str = Field(serialization_alias="privateKey")
    public_key: str = Field(serialization_alias="publicKey")
    short_ids: list[str] = Field(serialization_alias="shortIds")
    fingerprint: str
    spider_x: str = Field(serialization_alias="spiderX")


class RealityClient(Model):
    server_name: str = Field(serialization_alias="serverName")
    public_key: str = Field(serialization_alias="publicKey")
    short_id: str = Field(serialization_alias="shortId")
    fingerprint: str
    spider_x: str = Field(serialization_alias="spiderX")


class Client(Model):
    key: str
    secret: str
    email: str
    flow: Literal["", "xtls-rprx-vision"]
    enable: bool


class Account(Model):
    key: str
    user: str
    password: str = Field(alias="pass")


class Shadowsocks(Model):
    method: Literal[
        "2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm", "aes-128-gcm", "aes-256-gcm", "chacha20-ietf-poly1305"
    ]
    password: str
    network: Literal["tcp", "udp", "tcp,udp"]


class Sniffing(Model):
    enabled: bool
    dest_override: list[Literal["http", "tls", "quic", "fakedns"]] = Field(serialization_alias="destOverride")
    route_only: bool = Field(serialization_alias="routeOnly")


class Inbound(Model):
    id: str = Field(min_length=1, max_length=120)
    forbid_direct_use: bool = Field(default=False, serialization_alias="forbidDirectUse")
    route_generation: int = Field(default=1, ge=1, le=2**31 - 1, serialization_alias="routeGeneration")
    tag: str = Field(pattern=r"^[\w.@-]+$", max_length=120)
    remark: str
    enable: bool
    listen: str
    port: int = Field(ge=1, le=65535)
    protocol: Literal["vless", "vmess", "trojan", "shadowsocks", "hysteria", "mixed", "http"]
    clients: list[Client]
    flow: Literal["", "xtls-rprx-vision", "xtls-rprx-vision-udp443"] = ""
    ss: Shadowsocks
    accounts: list[Account]
    udp: bool
    transport: Transport
    security: Literal["none", "tls", "reality"]
    tls: TLS
    reality: RealityServer
    sniffing: Sniffing
    ip_filter: IPFilter = Field(default_factory=IPFilter, serialization_alias="ipFilter")

    @model_validator(mode="after")
    def supported_security(self):
        if self.protocol in {"http", "mixed", "shadowsocks"} and self.security != "none":
            raise ValueError("此入站协议不支持 TLS/REALITY")
        return self


class Mux(Model):
    enabled: bool
    concurrency: int = Field(ge=1, le=1024)


class ResourceTarget(Model):
    kind: Literal["inbound", "external"]
    client_id: ID | None = Field(default=None, serialization_alias="clientId")
    resource_id: str = Field(serialization_alias="resourceId", min_length=1, max_length=120)

    @model_validator(mode="after")
    def scope(self):
        if (self.kind == "inbound") != bool(self.client_id):
            raise ValueError("系统入站需要客户端 ID，外部节点不能指定客户端")
        if self.kind == "external":
            self.resource_id = canonical_id(self.resource_id)
        return self


class PortForward(Model):
    id: str = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9_.-]+$")
    remark: str = Field(default="", max_length=200)
    enable: bool = True
    listen: str = ""
    port: int = Field(ge=1, le=65535)
    network: Literal["tcp", "udp", "tcp,udp"] = "tcp,udp"
    target_type: Literal["inbound", "custom"] = Field(serialization_alias="targetType")
    target_inbound: ResourceTarget | None = Field(default=None, serialization_alias="targetInbound")
    target_address: str = Field(default="", max_length=255, serialization_alias="targetAddress")
    target_port: int | None = Field(default=None, ge=1, le=65535, serialization_alias="targetPort")

    @model_validator(mode="after")
    def validate_forward(self):
        if self.listen and self.listen.lower() != "localhost":
            try:
                ipaddress.ip_address(self.listen)
                if "%" in self.listen:
                    raise ValueError
            except ValueError:
                raise ValueError("端口转发监听地址须为 IP、localhost 或空字符串") from None
        if self.target_type == "inbound":
            if not self.target_inbound or self.target_inbound.kind != "inbound":
                raise ValueError("请选择目标客户端的入站")
            if self.target_address or self.target_port is not None:
                raise ValueError("入站转发不能同时指定自定义地址或端口")
        else:
            self.target_address = valid_host(self.target_address)
            if self.target_inbound or not self.target_address or self.target_port is None:
                raise ValueError("自定义转发须指定目标地址和端口，不能同时选择入站")
        return self


class Outbound(Model):
    target: ResourceTarget | None = None
    warp: ID | None = None
    id: str = Field(min_length=1, max_length=120)
    tag: str = Field(pattern=r"^[\w.@-]+$", max_length=120)
    remark: str
    enabled: bool
    protocol: Literal[
        "freedom", "blackhole", "vless", "vmess", "trojan", "shadowsocks", "hysteria", "socks", "http", "wireguard"
    ]
    address: str
    port: int = Field(ge=1, le=65535)
    secret: str
    username: str
    method: str
    flow: Literal["", "xtls-rprx-vision", "xtls-rprx-vision-udp443"]
    transport: Transport
    security: Literal["none", "tls", "reality"]
    tls: TLS
    reality: RealityClient
    mux: Mux
    domain_strategy: Literal["AsIs", "UseIP", "UseIPv4", "UseIPv6", "UseIPv4v6", "UseIPv6v4"] = Field(
        serialization_alias="domainStrategy"
    )
    send_through: str = Field(serialization_alias="sendThrough")


class Rule(Model):
    id: str = Field(min_length=1, max_length=120)
    name: str
    enabled: bool
    domains: list[str]
    ips: list[str]
    ports: str
    source_ips: list[str] = Field(serialization_alias="sourceIps")
    networks: list[Literal["tcp", "udp"]]
    protocols: list[Literal["http", "tls", "quic", "bittorrent"]]
    inbound_tags: list[str] = Field(serialization_alias="inboundTags")
    outbound_tag: str = Field(serialization_alias="outboundTag")
    outbound_target: ResourceTarget | None = Field(default=None, serialization_alias="outboundTarget")
    user_ids: list[ID] = Field(serialization_alias="userIds", default_factory=list, max_length=256)


class Observatory(Model):
    enabled: bool
    selector: list[str]
    probe_url: str = Field(serialization_alias="probeUrl")
    probe_interval: str = Field(serialization_alias="probeInterval")
    concurrency: bool


class Settings(Model):
    routing_strategy: Literal["AsIs", "IPIfNonMatch", "IPOnDemand"] = Field(serialization_alias="routingStrategy")
    freedom_strategy: Literal[
        "",
        "AsIs",
        "UseIP",
        "UseIPv4",
        "UseIPv6",
        "UseIPv4v6",
        "UseIPv6v4",
        "ForceIP",
        "ForceIPv4",
        "ForceIPv6",
        "ForceIPv4v6",
        "ForceIPv6v4",
    ] = Field(serialization_alias="freedomStrategy")
    log_level: Literal["debug", "info", "warning", "error", "none"] = Field(serialization_alias="logLevel")
    access_log: bool = Field(serialization_alias="accessLog")
    mask_address: Literal["", "quarter", "half", "full"] = Field(serialization_alias="maskAddress")
    dns_log: bool = Field(serialization_alias="dnsLog")
    dns_strategy: Literal["UseIP", "UseIPv4", "UseIPv6", "UseSystem"] = Field(serialization_alias="dnsStrategy")
    dns_servers: str = Field(serialization_alias="dnsServers")
    dns_hosts: str = Field(serialization_alias="dnsHosts")
    dns_disable_cache: bool = Field(serialization_alias="dnsDisableCache")
    dns_disable_fallback: bool = Field(serialization_alias="dnsDisableFallback")
    stats_inbound: bool = Field(serialization_alias="statsInbound")
    stats_outbound: bool = Field(default=False, serialization_alias="statsOutbound")
    stats_user: bool = Field(serialization_alias="statsUser")
    conn_idle: int = Field(serialization_alias="connIdle", ge=0, le=2**32 - 1)
    buffer_size: int = Field(serialization_alias="bufferSize", ge=0, le=2**31 - 1)
    sniffing_default: bool = Field(serialization_alias="sniffingDefault")
    default_outbound: str = Field(serialization_alias="defaultOutbound")
    block_torrent: bool = Field(serialization_alias="blockTorrent")
    blocked_ips: list[str] = Field(serialization_alias="blockedIps")
    blocked_domains: list[str] = Field(serialization_alias="blockedDomains")
    direct_ips: list[str] = Field(serialization_alias="directIps")
    direct_domains: list[str] = Field(serialization_alias="directDomains")
    observatory: Observatory
    advanced_json: str = Field(serialization_alias="advancedJson")


class Editor(Model):
    inbounds: list[Inbound] = Field(max_length=1000)
    forwards: list[PortForward] = Field(default_factory=list, max_length=500)
    outbounds: list[Outbound] = Field(max_length=1000)
    rules: list[Rule] = Field(max_length=2000)
    settings: Settings

    @model_validator(mode="after")
    def unique_identifiers(self):
        for items in (self.inbounds, self.outbounds, self.rules, self.forwards):
            if len({item.id for item in items}) != len(items):
                raise ValueError("配置条目的 id 重复")
        for items in (self.inbounds, self.outbounds):
            if len({item.tag for item in items}) != len(items):
                raise ValueError("入站或出站 tag 重复")
        return self
