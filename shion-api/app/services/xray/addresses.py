"""Xray 地址规则，只检查输入的 IP 和域名，不解析 DNS。"""

import ipaddress
import re

from app.common.errors import Invalid

_CLOUDFLARE_NETWORKS = tuple(
    ipaddress.ip_network(cidr)
    for cidr in """
    173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18
    108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17
    162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 1.1.1.0/24 1.0.0.0/24
    2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32
    """.split()
)
_CLOUDFLARE_DOMAINS = """
    cloudflare.com cloudflare.net cloudflare-dns.com cloudflare-ech.com cloudflare-ipfs.com
    cloudflareclient.com cloudflareinsights.com cloudflareok.com cloudflareportal.com cloudflarepreview.com
    cloudflarestatus.com cloudflarestorage.com cf-ipfs.com cfargotunnel.com cfcdn.club cftest5.cn cftest6.cn
    cftest7.com cftest8.com one.one.one.one workers.dev pages.dev trycloudflare.com r2.dev pacloudflare.com warp.plus
""".split()

# Go 的 IP.IsPrivate 只包含 RFC 1918 和 IPv6 ULA，Python 的 is_private 还包含文档保留地址等。
_PRIVATE_NETWORKS = tuple(
    ipaddress.ip_network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)
_PRIVATE_DOMAINS = ("lan", "localdomain", "example", "invalid", "localhost", "test", "local", "home.arpa", "internal")


def _ip(host: str):
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        return ip.ipv4_mapped
    return ip


def _matches_domain(host, domains):
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def validate_vless_security(address: str, security: str):
    if security != "none":
        return
    host = address.strip().lower()
    ip = _ip(host)
    if ip is not None:
        if "%" not in host and (
            ip.is_loopback or ip.is_link_local or any(ip in network for network in _PRIVATE_NETWORKS)
        ):
            return
    else:
        host = host.removesuffix(".")
        if _matches_domain(host, _PRIVATE_DOMAINS) or re.fullmatch(r"[a-z]([a-z0-9-]{0,61}[a-z0-9])?", host):
            return
    raise Invalid("公网 VLESS 出站需要启用 TLS 或 REALITY")


def is_cloudflare(host: str) -> bool:
    host = host.strip().lower().rstrip(".")
    ip = _ip(host)
    if ip is not None:
        return any(ip in network for network in _CLOUDFLARE_NETWORKS)
    return _matches_domain(host, _CLOUDFLARE_DOMAINS)
