"""Surge / Loon / Quantumult X 代理行语法：按 PEG 语义（有序选择、整行匹配）手写实现。"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from app.parsers.util import Json

_DOMAIN_CHARS = re.compile(r"[0-9a-zA-Z\[\\\]^_`\-.]+")
_DOMAIN_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
_WS = " \r\t"


class Backtrack(Exception):
    """当前选择分支不匹配。"""


class GrammarError(Exception):
    """语义动作主动抛出的错误：整行解析失败。"""


class Cursor:
    def __init__(self, text: str):
        self.text = text
        self.pos = 0

    def ws(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos] in _WS:
            self.pos += 1

    def lit(self, literal: str, ignore_case: bool = False) -> str:
        chunk = self.text[self.pos : self.pos + len(literal)]
        if chunk == literal or (ignore_case and chunk.lower() == literal.lower()):
            self.pos += len(literal)
            return chunk
        raise Backtrack

    def choice(self, literals: tuple[str, ...]) -> str:
        for literal in literals:
            if self.text.startswith(literal, self.pos):
                self.pos += len(literal)
                return literal
        raise Backtrack

    def comma(self) -> None:
        self.ws()
        self.lit(",")
        self.ws()

    def equals(self) -> None:
        self.ws()
        self.lit("=")
        self.ws()

    def span(self, excluded: str, minimum: int = 1) -> str:
        start = self.pos
        while self.pos < len(self.text) and self.text[self.pos] not in excluded:
            self.pos += 1
        if self.pos - start < minimum:
            self.pos = start
            raise Backtrack
        return self.text[start : self.pos]

    def regex(self, pattern: re.Pattern[str]) -> str:
        match = pattern.match(self.text, self.pos)
        if not match:
            raise Backtrack
        self.pos = match.end()
        return match.group(0)

    def at_end(self) -> bool:
        return self.pos >= len(self.text)


Value = Callable[[Cursor], Any]


def rest(cur: Cursor) -> str:
    return cur.span(",")


def rest_noeq(cur: Cursor) -> str:
    return cur.span("=,")


def digits(cur: Cursor) -> str:
    return cur.regex(re.compile(r"[0-9]+"))


def boolean(cur: Cursor) -> bool:
    return cur.choice(("true", "false")) == "true"


def one_of(*literals: str) -> Value:
    return lambda cur: cur.choice(literals)


def domain(strict: bool) -> Value:
    def parse(cur: Cursor) -> str | None:
        value = cur.regex(_DOMAIN_CHARS)
        if len(value) <= 253 and "." in value and all(_DOMAIN_LABEL.fullmatch(label) for label in value.split(".")):
            return value
        if strict:
            raise GrammarError(f"Invalid domain: {value}")
        return None

    return parse


def ip_until_comma(cur: Cursor) -> str:
    start = cur.pos
    end = cur.text.find(",", start)
    cur.pos = len(cur.text) if end == -1 else end
    return cur.text[start : cur.pos].strip()


def option(
    key: str, value: Value, action: Callable[[Any], None], ignore_case: bool = False
) -> Callable[[Cursor], None]:
    def rule(cur: Cursor) -> None:
        cur.comma()
        cur.lit(key, ignore_case)
        cur.equals()
        action(value(cur))

    return rule


def others(cur: Cursor) -> None:
    cur.comma()
    key = cur.span("=,").strip().lower().replace("_", "-")
    if key not in ("icon", "group", "category", "benchmark-url", "test-url", "test-timeout", "underlying-proxy-icon"):
        raise Backtrack
    cur.equals()
    cur.span("=,")


def attempt(cur: Cursor, rule: Callable[[Cursor], Any]) -> bool:
    saved = cur.pos
    try:
        rule(cur)
        return True
    except Backtrack:
        cur.pos = saved
        return False


def repeat(cur: Cursor, rules: list[Callable[[Cursor], None]]) -> None:
    while any(attempt(cur, rule) for rule in rules):
        pass


def optional(cur: Cursor, *rules: Callable[[Cursor], Any]) -> None:
    saved = cur.pos
    try:
        for rule in rules:
            rule(cur)
    except Backtrack:
        cur.pos = saved


def set_path(obj: Json, path: str, value: Any) -> None:
    keys = path.split(".")
    for key in keys[:-1]:
        if not isinstance(obj.get(key), dict):
            obj[key] = {}
        obj = obj[key]
    if value is not None:
        obj[keys[-1]] = value


def unquote_value(value: str, lazy: bool = True) -> str:
    pattern = r'^"(.*?)"$' if lazy else r'^"(.*)"$'
    value = re.sub(pattern, r"\1", value, flags=re.DOTALL)
    return re.sub(r"^'(.*?)'$", r"\1", value, flags=re.DOTALL) if lazy else value


def run(text: str, alternatives: list[Callable[[Cursor], Json]]) -> Json | None:
    """整行匹配：有序尝试顶层分支，成功后必须消费到行尾。"""
    for alternative in alternatives:
        cur = Cursor(text)
        try:
            proxy = alternative(cur)
        except Backtrack:
            continue
        except GrammarError:
            return None
        return proxy if cur.at_end() else None
    return None


# ---- Surge ----

SURGE_CIPHERS = (
    "aes-128-cfb", "aes-128-ctr", "aes-128-gcm", "aes-192-cfb", "aes-192-ctr", "aes-192-gcm", "aes-256-cfb",
    "aes-256-ctr", "aes-256-gcm", "bf-cfb", "camellia-128-cfb", "camellia-192-cfb", "camellia-256-cfb", "cast5-cfb",
    "chacha20-ietf-poly1305", "chacha20-ietf", "chacha20-poly1305", "chacha20", "des-cfb", "idea-cfb", "none",
    "rc2-cfb", "rc4-md5", "rc4", "salsa20", "seed-cfb", "xchacha20-ietf-poly1305", "2022-blake3-aes-128-gcm",
    "2022-blake3-aes-256-gcm",
)  # fmt: skip


def _surge_ws_headers(text: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for pair in text.split("|"):
        parts = pair.strip().split(":", 1)
        if len(parts) < 2:
            raise GrammarError("invalid ws-headers")
        result[parts[0].strip()] = unquote_value(parts[1].strip())
    return result


def _surge_common(proxy: Json, obfs: Json) -> dict[str, Callable[[Cursor], None]]:
    def put(key: str, transform: Callable[[Any], Any] = lambda v: v) -> Callable[[Any], None]:
        return lambda v: proxy.__setitem__(key, transform(v))

    def sni(cur: Cursor) -> None:
        cur.comma()
        cur.lit("sni")
        cur.equals()
        if cur.text.startswith("off", cur.pos):
            cur.pos += 3
            proxy["disable-sni"] = True
        else:
            proxy["sni"] = ip_until_comma(cur)

    def username_positional(cur: Cursor) -> None:
        start = cur.text.find(",", cur.pos)
        if start == -1:
            raise Backtrack
        end = cur.text.find(",", start + 1)
        match = cur.text[start + 1 :] if end == -1 else cur.text[start + 1 : end]
        if "=" in match:
            raise Backtrack
        proxy["username"] = unquote_value(match.strip())
        if end == -1:
            raise Backtrack
        cur.pos = end

    def password_positional(cur: Cursor) -> None:
        cur.comma()
        proxy["password"] = re.sub(r"^'(.*?)'$", r"\1", re.sub(r'^"(.*)"$', r"\1", rest(cur)))

    int_value = lambda v: int(v.strip())  # noqa: E731
    rules: dict[str, Callable[[Cursor], None]] = {
        "port_hopping_interval": option("port-hopping-interval", digits, put("hop-interval", int_value)),
        "tls": option("tls", boolean, put("tls")),
        "sni": sni,
        "tls_verification": option("skip-cert-verify", boolean, put("skip-cert-verify")),
        "tls_fingerprint": option("server-cert-fingerprint-sha256", rest, put("tls-fingerprint", str.strip)),
        "snell_psk": option("psk", rest, put("psk")),
        "snell_version": option("version", digits, put("version", int_value)),
        "usernamek": option("username", rest, put("username", unquote_value)),
        "passwordk": option("password", rest, put("password", unquote_value)),
        "vmess_uuid": option("username", rest, put("uuid")),
        "vmess_aead": option("vmess-aead", boolean, put("aead")),
        "method": option("encrypt-method", one_of(*SURGE_CIPHERS), put("cipher")),
        "ws": option("ws", boolean, lambda flag: obfs.__setitem__("type", "ws") if flag else None),
        "ws_headers": option("ws-headers", rest, lambda v: obfs.__setitem__("ws-headers", _surge_ws_headers(v))),
        "ws_path": option("ws-path", rest, lambda v: obfs.__setitem__("path", unquote_value(v.strip()))),
        "obfs": option("obfs", one_of("http", "tls"), lambda v: obfs.__setitem__("type", v)),
        "obfs_host": option("obfs-host", domain(False), lambda v: obfs.__setitem__("host", v)),
        "obfs_uri": option("obfs-uri", rest, lambda v: obfs.__setitem__("path", v)),
        "udp_relay": option("udp-relay", boolean, put("udp")),
        "fast_open": option("fast-open", boolean, put("tfo")),
        "reuse": option("reuse", boolean, put("reuse")),
        "ecn": option("ecn", boolean, put("ecn")),
        "tfo": option("tfo", boolean, put("tfo")),
        "ip_version": option("ip-version", rest, put("ip-version")),
        "section_name": option("section-name", rest, put("section-name")),
        "no_error_alert": option("no-error-alert", rest, put("no-error-alert")),
        "underlying_proxy": option("underlying-proxy", rest, put("underlying-proxy")),
        "download_bandwidth": option("download-bandwidth", rest, put("down")),
        "test_url": option("test-url", rest, put("test-url")),
        "test_udp": option("test-udp", rest, put("test-udp")),
        "test_timeout": option("test-timeout", digits, put("test-timeout", int_value)),
        "tos": option("tos", digits, put("tos", int_value)),
        "interface": option("interface", rest, put("interface")),
        "allow_other_interface": option("allow-other-interface", boolean, put("allow-other-interface")),
        "hybrid": option("hybrid", boolean, put("hybrid")),
        "idle_timeout": option("idle-timeout", digits, put("idle-timeout", int_value)),
        "private_key": option(
            "private-key", rest, put("keystore-private-key", lambda v: re.sub(r'^"(.*)"$', r"\1", v))
        ),
        "server_fingerprint": option(
            "server-fingerprint", rest, put("server-fingerprint", lambda v: re.sub(r'^"(.*)"$', r"\1", v))
        ),
        "block_quic": option("block-quic", rest, put("block-quic")),
        "udp_port": option("udp-port", digits, put("udp-port", int_value)),
        "shadow_tls_version": option("shadow-tls-version", digits, put("shadow-tls-version", int_value)),
        "shadow_tls_sni": option("shadow-tls-sni", rest, put("shadow-tls-sni")),
        "shadow_tls_password": option("shadow-tls-password", rest, put("shadow-tls-password", unquote_value)),
        "token": option("token", rest, put("token")),
        "alpn": option("alpn", rest, put("alpn")),
        "uuidk": option("uuid", rest, put("uuid")),
        "salamander_password": option(
            "salamander-password",
            rest,
            lambda v: proxy.update({"obfs-password": unquote_value(v), "obfs": "salamander"}),
        ),
        "others": others,
        "username": username_positional,
        "password": password_positional,
    }
    return rules


_COMMON_SURGE = "ip_version underlying_proxy tos allow_other_interface interface test_url test_udp test_timeout hybrid no_error_alert".split()
_SHADOW = "shadow_tls_version shadow_tls_sni shadow_tls_password block_quic".split()
SURGE_TYPES: list[tuple[str, str, str, bool, list[str]]] = [
    # (rule, literal, address?, positional auth?, options)
    (
        "anytls",
        "anytls",
        "address",
        False,
        [
            "passwordk",
            "reuse",
            *_COMMON_SURGE,
            "tls_fingerprint",
            "tls_verification",
            "sni",
            "fast_open",
            "tfo",
            "block_quic",
        ],
    ),
    (
        "shadowsocks",
        "ss",
        "address",
        False,
        [
            "method",
            "passwordk",
            "obfs",
            "obfs_host",
            "obfs_uri",
            *_COMMON_SURGE,
            "fast_open",
            "tfo",
            "udp_relay",
            *_SHADOW,
            "udp_port",
        ],
    ),
    (
        "vmess",
        "vmess",
        "address",
        False,
        [
            "vmess_uuid",
            "vmess_aead",
            "ws",
            "ws_path",
            "ws_headers",
            "method",
            *_COMMON_SURGE,
            "tls",
            "sni",
            "tls_fingerprint",
            "tls_verification",
            "fast_open",
            "tfo",
            "udp_relay",
            *_SHADOW,
        ],
    ),
    (
        "trojan",
        "trojan",
        "address",
        False,
        [
            "passwordk",
            "ws",
            "ws_path",
            "ws_headers",
            "tls",
            "sni",
            "tls_fingerprint",
            "tls_verification",
            *_COMMON_SURGE,
            "fast_open",
            "tfo",
            "udp_relay",
            *_SHADOW,
        ],
    ),
    (
        "https",
        "https",
        "address",
        True,
        ["sni", "tls_fingerprint", "tls_verification", *_COMMON_SURGE, "fast_open", "tfo", *_SHADOW],
    ),
    ("http", "http", "address", True, [*_COMMON_SURGE, "fast_open", "tfo", *_SHADOW]),
    (
        "snell",
        "snell",
        "address",
        False,
        [
            "snell_version",
            "snell_psk",
            "obfs",
            "obfs_host",
            "obfs_uri",
            *_COMMON_SURGE,
            "fast_open",
            "tfo",
            "udp_relay",
            "reuse",
            *_SHADOW,
        ],
    ),
    ("socks5", "socks5", "address", True, ["udp_relay", *_COMMON_SURGE, "fast_open", "tfo", *_SHADOW]),
    (
        "socks5_tls",
        "socks5-tls",
        "address",
        True,
        ["udp_relay", *_COMMON_SURGE, "sni", "tls_fingerprint", "tls_verification", "fast_open", "tfo", *_SHADOW],
    ),
    (
        "tuic",
        "tuic",
        "address",
        False,
        [
            "alpn",
            "token",
            *_COMMON_SURGE,
            "tls_fingerprint",
            "tls_verification",
            "sni",
            "fast_open",
            "tfo",
            "ecn",
            *_SHADOW,
            "port_hopping_interval",
        ],
    ),
    (
        "tuic_v5",
        "tuic-v5",
        "address",
        False,
        [
            "alpn",
            "passwordk",
            "uuidk",
            *_COMMON_SURGE,
            "tls_fingerprint",
            "tls_verification",
            "sni",
            "fast_open",
            "tfo",
            "ecn",
            *_SHADOW,
            "port_hopping_interval",
        ],
    ),
    (
        "wireguard",
        "wireguard",
        "",
        False,
        ["section_name", "no_error_alert", *[o for o in _COMMON_SURGE if o != "no_error_alert"], *_SHADOW],
    ),
    (
        "hysteria2",
        "hysteria2",
        "address",
        False,
        [
            "no_error_alert",
            *[o for o in _COMMON_SURGE if o != "no_error_alert"],
            "sni",
            "tls_verification",
            "passwordk",
            "tls_fingerprint",
            "download_bandwidth",
            "ecn",
            *_SHADOW,
            "port_hopping_interval",
            "salamander_password",
        ],
    ),
    (
        "ssh",
        "ssh",
        "address",
        True,
        ["server_fingerprint", "idle_timeout", "private_key", *_COMMON_SURGE, "fast_open", "tfo", *_SHADOW],
    ),
    (
        "trust_tunnel",
        "trust-tunnel",
        "address",
        False,
        [
            "usernamek",
            "passwordk",
            "reuse",
            *_COMMON_SURGE,
            "tls_fingerprint",
            "tls_verification",
            "sni",
            "fast_open",
            "tfo",
            "block_quic",
        ],
    ),
    ("direct", "direct", "", False, ["udp_relay", *_COMMON_SURGE, "fast_open", "tfo", "block_quic"]),
]


def _surge_port(cur: Cursor) -> int | None:
    port = int(digits(cur))
    return port if 0 <= port <= 65535 else None


def _surge_alternative(
    rule: str, literal: str, has_address: str, positional: bool, option_names: list[str]
) -> Callable[[Cursor], Json]:
    def parse(cur: Cursor) -> Json:
        proxy: Json = {}
        obfs: Json = {}
        rules = _surge_common(proxy, obfs)
        proxy["name"] = cur.span("=,", minimum=0).strip()
        cur.equals()
        cur.lit(literal)
        if has_address:
            cur.comma()
            proxy["server"] = ip_until_comma(cur)
            cur.comma()
            proxy["port"] = _surge_port(cur)
        if positional:
            optional(cur, rules["username"], rules["password"])
            optional(cur, rules["usernamek"], rules["passwordk"])
        repeat(cur, [rules[name] for name in [*option_names, "others"]])
        _surge_finish(rule, proxy, obfs)
        return proxy

    return parse


def _surge_finish(rule: str, proxy: Json, obfs: Json) -> None:
    def websocket() -> None:
        if obfs.get("type") == "ws":
            proxy["network"] = "ws"
            set_path(proxy, "ws-opts.path", obfs.get("path"))
            set_path(proxy, "ws-opts.headers", obfs.get("ws-headers"))
            headers = proxy["ws-opts"].get("headers")
            if headers and headers.get("Host"):
                headers["Host"] = re.sub(r'^"(.*)"$', r"\1", headers["Host"])

    if rule == "shadowsocks":
        proxy["type"] = "ss"
        if obfs.get("type") in ("http", "tls"):
            proxy["plugin"] = "obfs"
            for key in ("mode", "host", "path"):
                set_path(proxy, f"plugin-opts.{key}", obfs.get("type") if key == "mode" else obfs.get(key))
    elif rule == "vmess":
        proxy["type"] = "vmess"
        proxy["cipher"] = proxy.get("cipher") or "none"
        proxy["alterId"] = 0 if proxy.get("aead") else 1
        websocket()
    elif rule == "trojan":
        proxy["type"] = "trojan"
        websocket()
    elif rule == "https":
        proxy.update(type="http", tls=True)
    elif rule in ("http", "ssh", "socks5"):
        proxy["type"] = "socks5" if rule == "socks5" else rule
    elif rule == "socks5_tls":
        proxy.update(type="socks5", tls=True)
    elif rule == "snell":
        proxy["type"] = "snell"
        if obfs.get("type") in ("http", "tls"):
            for key in ("mode", "host", "path"):
                set_path(proxy, f"obfs-opts.{key}", obfs.get("type") if key == "mode" else obfs.get(key))
    elif rule == "tuic":
        proxy["type"] = "tuic"
    elif rule == "tuic_v5":
        proxy.update(type="tuic", version=5)
    elif rule == "wireguard":
        proxy["type"] = "wireguard-surge"
    elif rule == "hysteria2":
        proxy["type"] = "hysteria2"
    elif rule == "anytls":
        proxy.update(type="anytls", tls=True)
    elif rule == "trust_tunnel":
        proxy.update(type="trusttunnel", tls=True)
    elif rule == "direct":
        proxy["type"] = "direct"
    if (
        rule not in ("anytls", "trust_tunnel", "direct")
        and proxy.get("shadow-tls-password")
        and not proxy.get("shadow-tls-version")
    ):
        proxy["shadow-tls-version"] = 2


SURGE = [_surge_alternative(*spec) for spec in SURGE_TYPES]


def parse_surge(text: str) -> Json | None:
    return run(text, SURGE)


# ---- Loon ----

LOON_CIPHERS = (
    "aes-128-cfb", "aes-128-ctr", "aes-128-gcm", "aes-192-cfb", "aes-192-ctr", "aes-192-gcm", "aes-256-cfb",
    "aes-256-ctr", "aes-256-gcm", "auto", "bf-cfb", "camellia-128-cfb", "camellia-192-cfb", "camellia-256-cfb",
    "chacha20-ietf-poly1305", "chacha20-ietf", "chacha20-poly1305", "chacha20", "none", "rc4-md5", "rc4", "salsa20",
    "xchacha20-ietf-poly1305", "2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm",
)  # fmt: skip


def _loon_rules(proxy: Json, obfs: Json, transport: Json) -> dict[str, Callable[[Cursor], None]]:
    def put(key: str, transform: Callable[[Any], Any] = lambda v: v) -> Callable[[Any], None]:
        return lambda v: proxy.__setitem__(key, transform(v))

    def reality(key: str) -> Callable[[Any], None]:
        return lambda v: proxy.setdefault("reality-opts", {}).__setitem__(key, re.sub(r'^"(.*)"$', r"\1", v))

    strip_quotes = lambda v: re.sub(r'^"(.*)"$', r"\1", v)  # noqa: E731
    int_value = lambda v: int(v.strip())  # noqa: E731
    strict_domain = domain(True)

    def method(cur: Cursor) -> None:
        cur.comma()
        proxy["cipher"] = cur.choice(LOON_CIPHERS)

    def quoted(key: str, minimum: int) -> Callable[[Cursor], None]:
        def rule(cur: Cursor) -> None:
            cur.comma()
            cur.lit('"')
            value = cur.span('"', minimum)
            cur.lit('"')
            proxy[key] = value

        return rule

    def username(cur: Cursor) -> None:
        start = cur.text.find(",", cur.pos)
        if start == -1:
            raise Backtrack
        end = cur.text.find(",", start + 1)
        match = cur.text[start + 1 :] if end == -1 else cur.text[start + 1 : end]
        if "=" in match:
            raise Backtrack
        proxy["username"] = match
        if end == -1:
            raise Backtrack
        cur.pos = end

    def obfs_typev(cur: Cursor) -> None:
        cur.comma()
        obfs["type"] = cur.choice(("http", "tls"))

    def obfs_hostv(cur: Cursor) -> None:
        cur.comma()
        obfs["host"] = rest(cur)

    def block_quic(flag: bool) -> None:
        proxy["block-quic"] = "on" if flag else "off"

    return {
        "method": method,
        "password": quoted("password", 0),
        "uuid": quoted("uuid", 1),
        "username": username,
        "obfs_typev": obfs_typev,
        "obfs_hostv": obfs_hostv,
        "obfs_ss": option("obfs-name", one_of("http", "tls"), lambda v: obfs.__setitem__("type", v)),
        "obfs_ssr": option(
            "obfs",
            one_of("plain", "http_simple", "http_post", "random_head", "tls1.2_ticket_auth", "tls1.2_ticket_fastauth"),
            lambda v: obfs.__setitem__("type", v),
        ),
        "obfs_ssr_param": option("obfs-param", rest, put("obfs-param")),
        "obfs_host": option("obfs-host", strict_domain, lambda v: obfs.__setitem__("host", v)),
        "obfs_uri": option("obfs-uri", rest, lambda v: obfs.__setitem__("path", v)),
        "transport": option("transport", one_of("tcp", "ws", "http"), lambda v: transport.__setitem__("type", v)),
        "transport_host": option("host", strict_domain, lambda v: transport.__setitem__("host", v)),
        "transport_path": option("path", rest, lambda v: transport.__setitem__("path", v)),
        "ssr_protocol": option(
            "protocol",
            one_of("origin", "auth_sha1_v4", "auth_aes128_md5", "auth_aes128_sha1", "auth_chain_a", "auth_chain_b"),
            put("protocol"),
        ),
        "ssr_protocol_param": option("protocol-param", rest_noeq, put("protocol-param")),
        "vmess_alterId": option("alterId", digits, put("alterId", int)),
        "udp_port": option("udp-port", digits, put("udp-port", int_value)),
        "shadow_tls_version": option("shadow-tls-version", digits, put("shadow-tls-version", int_value)),
        "shadow_tls_sni": option("shadow-tls-sni", rest, put("shadow-tls-sni")),
        "shadow_tls_password": option("shadow-tls-password", rest, put("shadow-tls-password")),
        "over_tls": option("over-tls", boolean, put("tls")),
        "tls_name": option("tls-name", strict_domain, put("sni")),
        "sni": option("sni", strict_domain, put("sni")),
        "tls_verification": option("skip-cert-verify", boolean, put("skip-cert-verify")),
        "tls_cert_sha256": option("tls-cert-sha256", rest, put("tls-fingerprint", strip_quotes)),
        "tls_pubkey_sha256": option("tls-pubkey-sha256", rest, put("tls-pubkey-sha256", strip_quotes)),
        "flow": option("flow", rest, put("flow", strip_quotes)),
        "public_key": option("public-key", rest, reality("public-key")),
        "short_id": option("short-id", rest, reality("short-id")),
        "fast_open": option("fast-open", boolean, put("tfo")),
        "udp_relay": option("udp", boolean, put("udp")),
        "ip_mode": option("ip-mode", rest, put("ip-version")),
        "ecn": option("ecn", boolean, put("ecn")),
        "download_bandwidth": option("download-bandwidth", rest, put("down")),
        "salamander_password": option(
            "salamander-password", rest, lambda v: proxy.update({"obfs-password": v, "obfs": "salamander"})
        ),
        "block_quic": option("block-quic", boolean, block_quic),
        "idle_session_check_interval": option(
            "idle-session-check-interval", digits, put("idle-session-check-interval", int_value)
        ),
        "idle_session_timeout": option("idle-session-timeout", digits, put("idle-session-timeout", int_value)),
        "min_idle_session": option("min-idle-session", digits, put("min-idle-session", int_value)),
        "max_stream_count": option("max-stream-count", digits, put("max-stream-count", int_value)),
        "others": others,
    }


_LOON_TLS = "tls_name sni tls_verification tls_cert_sha256 tls_pubkey_sha256".split()
_LOON_TRANSPORT = ["transport", "transport_host", "transport_path", "over_tls", *_LOON_TLS]
LOON_TYPES: list[tuple[str, str, list[str], list[str]]] = [
    (
        "shadowsocksr",
        "shadowsocksr",
        ["method", "password"],
        [
            "ssr_protocol",
            "ssr_protocol_param",
            "obfs_ssr",
            "obfs_ssr_param",
            "obfs_host",
            "obfs_uri",
            "fast_open",
            "udp_relay",
            "udp_port",
            "shadow_tls_version",
            "shadow_tls_sni",
            "shadow_tls_password",
            "ip_mode",
            "block_quic",
        ],
    ),
    (
        "shadowsocks",
        "shadowsocks",
        ["method", "password", "?obfs"],
        [
            "obfs_ss",
            "obfs_host",
            "obfs_uri",
            "fast_open",
            "udp_relay",
            "udp_port",
            "shadow_tls_version",
            "shadow_tls_sni",
            "shadow_tls_password",
            "ip_mode",
            "block_quic",
        ],
    ),
    (
        "vmess",
        "vmess",
        ["method", "uuid"],
        [
            *_LOON_TRANSPORT,
            "vmess_alterId",
            "fast_open",
            "udp_relay",
            "ip_mode",
            "public_key",
            "short_id",
            "block_quic",
        ],
    ),
    (
        "vless",
        "vless",
        ["uuid"],
        [*_LOON_TRANSPORT, "fast_open", "udp_relay", "ip_mode", "flow", "public_key", "short_id", "block_quic"],
    ),
    ("trojan", "trojan", ["password"], [*_LOON_TRANSPORT, "fast_open", "udp_relay", "ip_mode", "block_quic"]),
    ("https", "https", ["?auth"], [*_LOON_TLS, "fast_open", "udp_relay", "ip_mode", "block_quic"]),
    ("http", "http", ["?auth"], ["fast_open", "udp_relay", "ip_mode", "block_quic"]),
    ("socks5", "socks5", ["?auth"], ["over_tls", *_LOON_TLS, "fast_open", "udp_relay", "ip_mode", "block_quic"]),
    (
        "hysteria2",
        "hysteria2",
        ["password"],
        [
            *_LOON_TLS,
            "udp_relay",
            "fast_open",
            "download_bandwidth",
            "salamander_password",
            "ecn",
            "ip_mode",
            "block_quic",
        ],
    ),
    (
        "anytls",
        "anytls",
        ["password"],
        [
            *_LOON_TRANSPORT,
            "fast_open",
            "udp_relay",
            "ip_mode",
            "block_quic",
            "idle_session_check_interval",
            "idle_session_timeout",
            "min_idle_session",
            "max_stream_count",
        ],
    ),
]


def _loon_alternative(
    rule: str, literal: str, positional: list[str], option_names: list[str]
) -> Callable[[Cursor], Json]:
    def parse(cur: Cursor) -> Json:
        proxy: Json = {}
        obfs: Json = {}
        transport: Json = {}
        rules = _loon_rules(proxy, obfs, transport)
        proxy["name"] = cur.span("=,", minimum=0).strip()
        cur.equals()
        cur.lit(literal, ignore_case=True)
        cur.comma()
        proxy["server"] = ip_until_comma(cur)
        cur.comma()
        port = int(digits(cur))
        if port > 65535:
            raise GrammarError(f"Invalid port number: {port}")
        proxy["port"] = port
        for item in positional:
            if item == "?obfs":
                optional(cur, rules["obfs_typev"], rules["obfs_hostv"])
            elif item == "?auth":
                optional(cur, rules["username"], rules["password"])
            else:
                rules[item](cur)
        repeat(cur, [rules[name] for name in [*option_names, "others"]])
        _loon_finish(rule, proxy, obfs, transport)
        return proxy

    return parse


def _loon_finish(rule: str, proxy: Json, obfs: Json, transport: Json) -> None:
    def handle_transport() -> None:
        kind = transport.get("type")
        if kind in ("ws", "http"):
            proxy["network"] = kind
            set_path(proxy, f"{kind}-opts.path", transport.get("path"))
            set_path(proxy, f"{kind}-opts.headers.Host", transport.get("host"))

    if rule == "shadowsocksr":
        proxy["type"] = "ssr"
        proxy["obfs"] = obfs.get("type")
    elif rule == "shadowsocks":
        proxy["type"] = "ss"
        if obfs.get("type") in ("http", "tls"):
            proxy["plugin"] = "obfs"
            for key in ("mode", "host", "path"):
                set_path(proxy, f"plugin-opts.{key}", obfs.get("type") if key == "mode" else obfs.get(key))
    elif rule == "vmess":
        proxy["type"] = "vmess"
        proxy["cipher"] = proxy.get("cipher") or "none"
        proxy["alterId"] = proxy.get("alterId") or 0
        handle_transport()
    elif rule in ("vless", "trojan", "anytls"):
        proxy["type"] = rule
        handle_transport()
    elif rule == "https":
        proxy.update(type="http", tls=True)
    else:
        proxy["type"] = rule


LOON = [_loon_alternative(*spec) for spec in LOON_TYPES]


def parse_loon(text: str) -> Json | None:
    return run(text, LOON)


# ---- Quantumult X ----

QX_CIPHERS = (
    "aes-128-cfb", "aes-128-ctr", "aes-128-gcm", "aes-192-cfb", "aes-192-ctr", "aes-192-gcm", "aes-256-cfb",
    "aes-256-ctr", "aes-256-gcm", "bf-cfb", "cast5-cfb", "chacha20-ietf-poly1305", "chacha20-ietf",
    "chacha20-poly1305", "chacha20", "des-cfb", "none", "rc2-cfb", "rc4-md5-6", "rc4-md5", "salsa20",
    "xchacha20-ietf-poly1305", "2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm",
)  # fmt: skip


def _qx_rules(proxy: Json, obfs: Json) -> dict[str, Callable[[Cursor], None]]:
    def put(key: str, transform: Callable[[Any], Any] = lambda v: v) -> Callable[[Any], None]:
        return lambda v: proxy.__setitem__(key, transform(v))

    def udp_over_tcp(_: bool) -> None:
        raise GrammarError("UDP over TCP is not supported")

    def udp_over_tcp_new(param: str) -> None:
        if param == "sp.v1":
            proxy.update({"udp-over-tcp": True, "udp-over-tcp-version": 1})
        elif param == "sp.v2":
            proxy.update({"udp-over-tcp": True, "udp-over-tcp-version": 2})
        elif param == "true":
            proxy["_ssr_python_uot"] = True
        else:
            raise GrammarError("Invalid value for udp-over-tcp")

    def obfs_ssr(value: str) -> None:
        proxy["type"] = "ssr"
        obfs["type"] = value

    loose_domain = domain(False)
    return {
        "username": option("username", rest, put("username", str.strip)),
        "password": option("password", rest, put("password", str.strip)),
        "uuid": option("password", rest, put("uuid", str.strip)),
        "method": option("method", one_of(*QX_CIPHERS), put("cipher")),
        "aead": option("aead", boolean, put("aead")),
        "udp_relay": option("udp-relay", boolean, put("udp")),
        "udp_over_tcp": option("udp-over-tcp", boolean, udp_over_tcp),
        "udp_over_tcp_new": option("udp-over-tcp", rest_noeq, udp_over_tcp_new),
        "fast_open": option("fast-open", boolean, put("tfo")),
        "over_tls": option("over-tls", boolean, put("tls")),
        "tls_host": option("tls-host", loose_domain, put("sni")),
        "tls_verification": option(
            "tls-verification", boolean, lambda flag: proxy.__setitem__("skip-cert-verify", not flag)
        ),
        "tls_fingerprint": option("tls-cert-sha256", rest, put("tls-fingerprint", str.strip)),
        "tls_pubkey_sha256": option("tls-pubkey-sha256", rest_noeq, put("tls-pubkey-sha256")),
        "tls_alpn": option("tls-alpn", rest_noeq, put("tls-alpn")),
        "tls_no_session_ticket": option("tls-no-session-ticket", boolean, put("tls-no-session-ticket")),
        "tls_no_session_reuse": option("tls-no-session-reuse", boolean, put("tls-no-session-reuse")),
        "obfs_ss": option(
            "obfs", one_of("http", "tls", "wss", "ws", "over-tls"), lambda v: obfs.__setitem__("type", v)
        ),
        "obfs_ssr": option(
            "obfs",
            one_of("plain", "http_simple", "http_post", "random_head", "tls1.2_ticket_auth", "tls1.2_ticket_fastauth"),
            obfs_ssr,
        ),
        "obfs": option("obfs", one_of("wss", "ws", "over-tls", "http"), lambda v: obfs.__setitem__("type", v)),
        "obfs_host": option("obfs-host", loose_domain, lambda v: obfs.__setitem__("host", v)),
        "obfs_uri": option("obfs-uri", rest, lambda v: obfs.__setitem__("path", v)),
        "ssr_protocol": option(
            "ssr-protocol",
            one_of("origin", "auth_sha1_v4", "auth_aes128_md5", "auth_aes128_sha1", "auth_chain_a", "auth_chain_b"),
            put("protocol"),
        ),
        "ssr_protocol_param": option("ssr-protocol-param", rest_noeq, put("protocol-param")),
        "reality_base64_pubkey": option(
            "reality-base64-pubkey", rest_noeq, lambda v: set_path(proxy, "reality-opts.public-key", v)
        ),
        "reality_hex_shortid": option(
            "reality-hex-shortid", rest_noeq, lambda v: set_path(proxy, "reality-opts.short-id", v)
        ),
        "vless_flow": option("vless-flow", rest_noeq, put("flow")),
        "server_check_url": option("server_check_url", rest_noeq, put("test-url")),
        "tag": option("tag", rest_noeq, put("name")),
        "others": others,
    }


_QX_TLS = "over_tls tls_host tls_pubkey_sha256 tls_alpn tls_no_session_ticket tls_no_session_reuse tls_fingerprint tls_verification".split()
_QX_TAIL = ["server_check_url", "reality_base64_pubkey", "reality_hex_shortid"]
QX_TYPES: list[tuple[str, list[str]]] = [
    (
        "trojan",
        [
            "password",
            *_QX_TLS,
            "obfs",
            "obfs_host",
            "obfs_uri",
            "tag",
            "udp_relay",
            "udp_over_tcp",
            "fast_open",
            *_QX_TAIL,
        ],
    ),
    (
        "shadowsocks",
        [
            "password",
            "method",
            "obfs_ssr",
            "obfs_ss",
            "obfs_host",
            "obfs_uri",
            "ssr_protocol",
            "ssr_protocol_param",
            *_QX_TLS[2:],
            "udp_relay",
            "udp_over_tcp_new",
            "fast_open",
            "tag",
            *_QX_TAIL,
        ],
    ),
    (
        "vmess",
        [
            "uuid",
            "method",
            *_QX_TLS,
            "tag",
            "obfs",
            "obfs_host",
            "obfs_uri",
            "udp_relay",
            "udp_over_tcp",
            "fast_open",
            "aead",
            *_QX_TAIL,
        ],
    ),
    (
        "vless",
        [
            "uuid",
            "method",
            *_QX_TLS,
            "tag",
            "obfs",
            "obfs_host",
            "obfs_uri",
            "udp_relay",
            "udp_over_tcp",
            "fast_open",
            "aead",
            *_QX_TAIL,
            "vless_flow",
        ],
    ),
    ("http", ["username", "password", *_QX_TLS, "tag", "fast_open", "udp_relay", "udp_over_tcp", *_QX_TAIL]),
    ("socks5", ["username", "password", *_QX_TLS, "tag", "fast_open", "udp_relay", "udp_over_tcp", *_QX_TAIL]),
]


def _qx_address(cur: Cursor) -> tuple[str, int | None]:
    start = cur.pos
    comma = cur.text.find(",", start)
    stop = len(cur.text) if comma == -1 else comma
    colon = cur.text.rfind(":", start, stop)
    if colon == -1:
        raise Backtrack
    server = cur.text[start:colon].strip()
    cur.pos = colon
    cur.lit(":")
    port = int(digits(cur))
    return server, port if 0 <= port <= 65535 else None


def _qx_alternative(rule: str, option_names: list[str]) -> Callable[[Cursor], Json]:
    def parse(cur: Cursor) -> Json:
        proxy: Json = {}
        obfs: Json = {}
        rules = _qx_rules(proxy, obfs)
        cur.lit(rule)
        cur.equals()
        proxy["server"], proxy["port"] = _qx_address(cur)
        repeat(cur, [rules[name] for name in [*option_names, "others"]])
        _qx_finish(rule, proxy, obfs)
        return proxy

    return parse


def _qx_finish(rule: str, proxy: Json, obfs: Json) -> None:
    def handle_obfs() -> None:
        kind = obfs.get("type")
        if kind in ("ws", "wss"):
            proxy["network"] = "ws"
            if kind == "wss":
                proxy["tls"] = True
            set_path(proxy, "ws-opts.path", obfs.get("path"))
            set_path(proxy, "ws-opts.headers.Host", obfs.get("host"))
        elif kind == "over-tls":
            proxy["tls"] = True
        elif kind == "http":
            proxy["network"] = "http"
            set_path(proxy, "http-opts.path", obfs.get("path"))
            set_path(proxy, "http-opts.headers.Host", obfs.get("host"))

    if rule == "shadowsocks":
        if proxy.get("protocol") or proxy.get("type") == "ssr":
            proxy["type"] = "ssr"
            proxy["protocol"] = proxy.get("protocol") or "origin"
            if obfs.get("host"):
                proxy["obfs-param"] = obfs["host"]
            if obfs.get("type"):
                proxy["obfs"] = obfs["type"]
            return
        proxy["type"] = "ss"
        kind = obfs.get("type")
        if kind in ("http", "tls"):
            proxy["plugin"] = "obfs"
            proxy["plugin-opts"] = {"mode": kind}
        elif kind in ("ws", "wss"):
            proxy["plugin"] = "v2ray-plugin"
            set_path(proxy, "plugin-opts.mode", "websocket")
            if kind == "wss":
                set_path(proxy, "plugin-opts.tls", True)
        elif kind == "over-tls":
            raise GrammarError("ss over-tls is not supported")
        if kind:
            set_path(proxy, "plugin-opts.host", obfs.get("host"))
            set_path(proxy, "plugin-opts.path", obfs.get("path"))
    elif rule == "vmess":
        proxy["type"] = "vmess"
        proxy["cipher"] = proxy.get("cipher") or "none"
        proxy["alterId"] = 1 if proxy.get("aead") is False else 0
        handle_obfs()
    elif rule == "vless":
        proxy["type"] = "vless"
        proxy["cipher"] = proxy.get("cipher") or "none"
        handle_obfs()
    elif rule == "trojan":
        proxy["type"] = "trojan"
        handle_obfs()
    else:
        proxy["type"] = rule


QX = [_qx_alternative(*spec) for spec in QX_TYPES]


def parse_qx(text: str) -> Json | None:
    return run(text, QX)
