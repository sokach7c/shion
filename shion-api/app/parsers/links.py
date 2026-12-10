"""单条分享链接分发到具体协议解析器。"""

from __future__ import annotations

import re
from collections.abc import Callable

from app.parsers.canonical import canonicalize_node
from app.parsers.protocols.anytls import parse_anytls
from app.parsers.protocols.hysteria import parse_hysteria
from app.parsers.protocols.hysteria2 import parse_hysteria2
from app.parsers.protocols.netch import parse_netch
from app.parsers.protocols.simple_proxy import (
    is_telegram_http_link,
    parse_simple_proxy,
    parse_socks,
    parse_telegram_proxy_link,
)
from app.parsers.protocols.snell import parse_snell
from app.parsers.protocols.ss import parse_ss
from app.parsers.protocols.ssr import parse_ssr
from app.parsers.protocols.trojan import parse_trojan
from app.parsers.protocols.tuic import parse_tuic
from app.parsers.protocols.vless import parse_vless
from app.parsers.protocols.vmess import parse_vmess
from app.parsers.protocols.wireguard import parse_wireguard
from app.parsers.util import Json, ParseError

_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*)://")


def _http(link: str) -> Json:
    return parse_telegram_proxy_link(link) if is_telegram_http_link(link) else parse_simple_proxy(link, "http")


LINK_PARSERS: list[tuple[tuple[str, ...], Callable[[str], Json]]] = [
    (("ss://",), parse_ss),
    (("ssr://",), parse_ssr),
    (("netch://",), parse_netch),
    (("vmess://", "vmess1://"), parse_vmess),
    (("vless://",), parse_vless),
    (("trojan://",), parse_trojan),
    (("anytls://",), parse_anytls),
    (("hysteria://", "hy://"), parse_hysteria),
    (("hysteria2://", "hy2://"), parse_hysteria2),
    (("tuic://",), parse_tuic),
    (("wireguard://", "wg://"), parse_wireguard),
    (("snell://",), parse_snell),
    (("socks5://", "socks4://", "socks://", "socks5+tls://"), parse_socks),
    (("tg://",), parse_telegram_proxy_link),
    (("http://", "https://"), _http),
    (("ssh://",), lambda link: parse_simple_proxy(link, "ssh")),
]


def normalize_link_scheme(text: str) -> str:
    return _SCHEME_RE.sub(lambda m: f"{m[1].lower()}://", text, count=1)


def is_naked_proxy_format(text: str) -> bool:
    return bool(
        (re.match(r"^[^:@]+:\d+(?:\[[^\]]*\])?(?:\{[^}]*\})?$", text) and ":" in text)
        or re.match(r"^[^:@]+:\d+:[^:@]+:.+$", text)
        or re.match(r"^[^:@]+:[^@]+@[^:@]+:\d+(?:\[[^\]]*\])?(?:\{[^}]*\})?$", text)
    )


def parse_node_link(link: str) -> Json | None:
    text = link.strip()
    if not text:
        return None
    normalized = normalize_link_scheme(text)
    for prefixes, parser in LINK_PARSERS:
        if normalized.startswith(prefixes):
            return canonicalize_node(parser(normalized))
    if is_naked_proxy_format(normalized):
        raise ParseError("无法识别的代理格式，请添加协议前缀 (如 socks5://, http://)")
    if match := _SCHEME_RE.match(normalized):
        raise ParseError(f"不支持的协议: {match[1].lower()}")
    return None
