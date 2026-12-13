"""Mihomo 兼容的 YAML 读取（YAML 1.2 core 标量）与紧凑输出。"""

from __future__ import annotations

import json
import re
from typing import Any

import yaml

from app.parsers.mihomo import STRING_SCALAR_FIELDS, sanitize_node
from app.parsers.util import MAX_FIELD_LENGTH, MAX_OUTPUT_BYTES, Json, is_record, validate_tree

_SCALAR_TAGS = {"tag:yaml.org,2002:" + kind for kind in ("str", "int", "bool", "float", "null")}


class MihomoLoader(yaml.SafeLoader):
    """与 go-yaml v3 一致：yes/no/on/off 保持字符串，仅 true/false 为布尔。"""

    def compose_node(self, parent, index):
        self._depth = getattr(self, "_depth", 0) + 1
        self._node_count = getattr(self, "_node_count", 0) + 1
        try:
            if self._depth > 64 or self._node_count > 200000:
                raise yaml.YAMLError("YAML 嵌套或节点数量超出限制")
            node = super().compose_node(parent, index)
            if isinstance(node, yaml.ScalarNode):
                valid = node.tag in _SCALAR_TAGS
            elif isinstance(node, yaml.MappingNode):
                valid = node.tag == "tag:yaml.org,2002:map"
            else:
                valid = isinstance(node, yaml.SequenceNode) and node.tag == "tag:yaml.org,2002:seq"
            if not valid:
                raise yaml.YAMLError("不支持 YAML 合并键或特殊标签")
            if isinstance(index, yaml.ScalarNode) and index.value == "short-id" and isinstance(node, yaml.ScalarNode):
                return yaml.ScalarNode("tag:yaml.org,2002:str", node.value)
            return node
        finally:
            self._depth -= 1

    def construct_document(self, node):
        value = super().construct_document(node)
        validate_tree(value, finite=not isinstance(self, SubscriptionLoader))
        return value


# 时间戳保持为字符串，便于以 JSON 存储并原样输出
_REPLACED_TAGS = {
    "tag:yaml.org,2002:bool",
    "tag:yaml.org,2002:int",
    "tag:yaml.org,2002:float",
    "tag:yaml.org,2002:timestamp",
}
MihomoLoader.yaml_implicit_resolvers = {
    key: [(tag, regexp) for tag, regexp in resolvers if tag not in _REPLACED_TAGS]
    for key, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
MihomoLoader.add_implicit_resolver(
    "tag:yaml.org,2002:bool", re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), list("tTfF")
)
MihomoLoader.add_implicit_resolver(
    "tag:yaml.org,2002:int",
    re.compile(r"^(?:[-+]?[0-9]+|[-+]?0o[0-7]+|[-+]?0x[0-9a-fA-F]+|[-+]?0b[01]+)$"),
    list("-+0123456789"),
)
MihomoLoader.add_implicit_resolver(
    "tag:yaml.org,2002:float",
    re.compile(
        r"^(?:[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$"
    ),
    list("-+0123456789."),
)


def _construct_int(loader: yaml.SafeLoader, node: yaml.ScalarNode) -> int:
    value = loader.construct_scalar(node)
    if len(value) > 256 or value.strip() != value:
        raise yaml.YAMLError("整数格式无效")
    sign = -1 if value.startswith("-") else 1
    digits = value.lstrip("+-")
    for prefix, base in (("0x", 16), ("0o", 8), ("0b", 2)):
        if digits.startswith(prefix):
            return sign * int(digits[2:], base)
    return sign * int(digits)


MihomoLoader.add_constructor("tag:yaml.org,2002:int", _construct_int)


class YamlParseError(ValueError):
    pass


def load_yaml(text: str, loader: type[MihomoLoader] = MihomoLoader) -> Any:
    try:
        if len(text.encode()) > MAX_OUTPUT_BYTES or any(len(line) > MAX_FIELD_LENGTH for line in text.split("\n")):
            raise YamlParseError("YAML 文件或单行过长")
        return yaml.load(text, Loader=loader)  # noqa: S506 - SafeLoader 子类
    except (yaml.YAMLError, ValueError, TypeError, LookupError, OverflowError, RecursionError) as error:
        mark = getattr(error, "problem_mark", None)
        if mark is not None:
            raise YamlParseError(f"格式错误（第 {mark.line + 1} 行，第 {mark.column + 1} 列）") from error
        raise YamlParseError("YAML 类型、数值或展开规模无效") from error


# ---- 输出 ----

PROXY_FIELD_ORDER_CORE = ["name", "type", "server", "port"]
PROXY_FIELD_ORDER_PROTOCOL = {
    "ss": ["cipher", "password", "udp-over-tcp", "udp-over-tcp-version", "tfo", "plugin", "plugin-opts"],
    "ssr": ["cipher", "password", "protocol", "protocol-param", "obfs", "obfs-param"],
    "vmess": ["uuid", "alterId", "cipher", "packet-encoding", "authenticated-length", "global-padding"],
    "vless": ["uuid", "encryption", "packet-encoding"],
    "trojan": ["password"],
    "anytls": ["password"],
    "hysteria": ["protocol", "auth-str", "obfs", "ports", "up", "down"],
    "hysteria2": ["password", "obfs", "obfs-password", "up", "down", "ports", "hop-interval", "fingerprint", "alpn"],
    "socks5": ["username", "password"],
    "socks4": ["username", "password"],
    "http": ["username", "password", "headers"],
    "https": ["username", "password", "headers"],
    "tuic": [
        "token",
        "uuid",
        "password",
        "congestion-controller",
        "udp-relay-mode",
        "request-timeout",
        "heartbeat-interval",
        "max-open-streams",
        "max-idle-time",
        "tfo",
    ],
    "wireguard": [
        "private-key",
        "public-key",
        "pre-shared-key",
        "ip",
        "ipv6",
        "mtu",
        "persistent-keepalive",
        "reserved",
        "dns",
        "allowed-ips",
        "peers",
    ],
    "snell": ["psk", "version", "obfs-opts", "reuse"],
    "direct": ["udp", "ip-version", "interface-name", "routing-mark"],
    "dns": ["udp"],
    "mieru": ["username", "password", "transport", "port-range", "multiplexing", "handshake-mode"],
    "masque": ["username", "password"],
    "trusttunnel": [
        "username",
        "password",
        "health-check",
        "quic",
        "congestion-controller",
        "max-connections",
        "min-streams",
        "max-streams",
    ],
    "sudoku": [
        "key",
        "aead-method",
        "padding-min",
        "padding-max",
        "table-type",
        "http-mask",
        "http-mask-host",
        "http-mask-mode",
        "custom-table",
        "custom-tables",
    ],
    "relay": ["proxies"],
}
PROXY_FIELD_ORDER_TAIL = [
    "tls", "sni", "servername", "skip-cert-verify", "ech-opts", "client-fingerprint",
    "network", "flow", "alpn", "udp",
    "reality-opts", "ws-opts", "grpc-opts", "h2-opts", "http-opts", "xhttp-opts",
]  # fmt: skip
PROXY_GROUP_FIELD_ORDER = [
    "name", "type", "proxies", "include-all", "include-all-proxies", "include-all-providers", "use", "url",
    "interval", "lazy", "tolerance", "strategy", "filter", "exclude-filter", "exclude-type", "expected-status",
    "timeout", "max-failed-times", "disable-udp", "interface-name", "routing-mark", "hidden", "icon",
]  # fmt: skip
UDP_SUPPORTED_TYPES = {"ss", "ssr", "vmess", "vless", "trojan", "anytls", "hysteria2", "tuic", "socks5"}
GENERATED_SECTION_KEYS = {"listeners", "proxies", "proxy-groups", "rule-providers", "rules"}


def _ordered_keys(record: Json, preferred: list[str], last: str | None = None) -> list[str]:
    keys = [k for k, v in record.items() if v is not None and not k.startswith("_")]
    present = set(keys)
    out = [k for k in dict.fromkeys(preferred) if k in present and k != last]
    seen = set(out)
    out += sorted(k for k in keys if k not in seen and k != last)
    if last and last in present:
        out.append(last)
    return out


def canonicalize_proxy(node: Json) -> Json:
    copy = sanitize_node(node)
    if copy.get("udp") is None and copy.get("type") in UDP_SUPPORTED_TYPES:
        copy["udp"] = True
    preferred = (
        PROXY_FIELD_ORDER_CORE
        + PROXY_FIELD_ORDER_PROTOCOL.get(str(copy.get("type") or ""), [])
        + PROXY_FIELD_ORDER_TAIL
    )
    return {k: copy[k] for k in _ordered_keys(copy, preferred, "dialer-proxy")}


def _escape(value: str) -> str:
    return re.sub(
        r"[\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]",
        lambda match: f"\\u{ord(match[0]):04x}",
        json.dumps(value, ensure_ascii=False)[1:-1],
    )


_QUOTE_CHARS_RE = re.compile(r"[+\":,\[\]{}#&*!|>'%@`?\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]")
_INT_RE = re.compile(r"^[+-]?\d+$")
_FLOAT_RE = re.compile(r"^[+-]?(?:\d*\.\d+|\d+\.\d*)(?:[eE][+-]?\d+)?$")
_EXP_RE = re.compile(r"^[+-]?\d+[eE][+-]?\d+$")
_AMBIGUOUS = {
    "null",
    "~",
    "true",
    "false",
    "yes",
    "no",
    "on",
    "off",
    ".inf",
    "-.inf",
    ".nan",
    "-",
    "=",
    "<<",
    "---",
    "...",
}


def _should_quote(text: str) -> bool:
    return (
        text == ""
        or bool(_QUOTE_CHARS_RE.search(text))
        or " " in text
        or text.lower() in _AMBIGUOUS
        or text.lstrip("-").startswith(("0x", "0b", "0o"))
        or bool(_INT_RE.match(text) or _FLOAT_RE.match(text) or _EXP_RE.match(text))
    )


def _number(value: float | int) -> str:
    if isinstance(value, float):
        if value != value:
            return ".nan"
        if value in (float("inf"), float("-inf")):
            return ".inf" if value > 0 else "-.inf"
        if value.is_integer() and abs(value) < 1e21:
            return str(int(value))
    return str(value)


def to_inline_yaml(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return _number(value)
    if isinstance(value, str):
        return f'"{_escape(value)}"' if _should_quote(value) else value
    if isinstance(value, (list, tuple)):
        return f"[{', '.join(to_inline_yaml(item) for item in value)}]"
    if isinstance(value, dict):
        pairs = []
        for key, item in value.items():
            if key == "name" and isinstance(item, str):
                pairs.append(f'{key}: "{_escape(item)}"')
            else:
                pairs.append(f"{to_inline_yaml(str(key))}: {to_inline_yaml(item)}")
        return "{" + ", ".join(pairs) + "}"
    return to_inline_yaml(str(value))


_SEQ_LEAD_RE = re.compile(r"^[\-?:,\[\]{}&*!|>'\"%@`]")
_SEQ_NUM_RE = re.compile(r"^[+-]?(?:\d+|\d*\.\d+|\d+\.\d*)(?:[eE][+-]?\d+)?$")


def _block_sequence_scalar(value: str) -> str:
    ambiguous = (
        not value
        or value.strip() != value
        or bool(re.search(r"[\r\n#]", value))
        or bool(re.search(r":\s", value))
        or bool(_SEQ_LEAD_RE.match(value))
        or value.lower() in _AMBIGUOUS
        or bool(_SEQ_NUM_RE.match(value))
    )
    return f'"{_escape(value)}"' if ambiguous else value


def collect_dns_policy_entries(policy: Any) -> list[tuple[str, Any]]:
    if not is_record(policy):
        return []
    entries: list[tuple[str, Any]] = []
    for raw_pattern, raw_value in policy.items():
        pattern = str(raw_pattern).strip()
        value: Any = None
        if isinstance(raw_value, list):
            servers = [item.strip() for item in raw_value if isinstance(item, str) and item.strip()]
            value = servers or None
        elif isinstance(raw_value, str):
            value = raw_value.strip() or None
        if pattern and value:
            entries.append((pattern, value))
    entries.sort(key=lambda entry: entry[0])
    return entries


def _append_field(lines: list[str], key: str, value: Any, indent: str = "") -> None:
    if not is_record(value):
        lines.append(f"{indent}{to_inline_yaml(str(key))}: {to_inline_yaml(value)}")
        return
    if not value:
        lines.append(f"{indent}{to_inline_yaml(str(key))}: {{}}")
        return
    lines.append(f"{indent}{to_inline_yaml(str(key))}:")
    for child_key, child in value.items():
        _append_field(lines, child_key, child, f"{indent}  ")


def config_to_yaml(config: Json) -> str:
    lines: list[str] = []
    for key, value in config.items():
        if key not in GENERATED_SECTION_KEYS:
            _append_field(lines, key, value)
    if lines:
        lines.append("")

    if "listeners" in config:
        listeners = config["listeners"]
        if not isinstance(listeners, list):
            _append_field(lines, "listeners", listeners)
        elif not listeners:
            lines.append("listeners: []")
        else:
            lines.append("listeners:")
            lines.extend(f"  - {to_inline_yaml(item)}" for item in listeners)
        lines.append("")

    lines.append("proxies:")
    lines.extend(f"  - {to_inline_yaml(canonicalize_proxy(proxy))}" for proxy in config.get("proxies") or [])
    lines.append("")

    lines.append("proxy-groups:")
    for group in config.get("proxy-groups") or []:
        for index, key in enumerate(_ordered_keys(group, PROXY_GROUP_FIELD_ORDER)):
            prefix = "  - " if index == 0 else "    "
            lines.append(f"{prefix}{to_inline_yaml(key)}: {to_inline_yaml(group[key])}")
    lines.append("")

    lines.append("rule-providers:")
    lines.extend(
        f"  {name}: {to_inline_yaml(provider)}" for name, provider in (config.get("rule-providers") or {}).items()
    )
    lines.append("")

    lines.append("rules:")
    lines.extend(f"  - {_block_sequence_scalar(rule)}" for rule in config.get("rules") or [])
    return "\n".join(lines)


# ---- 订阅 YAML：凭据字段保留整数原文 ----


class _IntText(int):
    text: str


class SubscriptionLoader(MihomoLoader):
    pass


def _construct_int_text(loader: yaml.SafeLoader, node: yaml.ScalarNode) -> int:
    value = _IntText(_construct_int(loader, node))
    value.text = loader.construct_scalar(node)
    return value


SubscriptionLoader.add_constructor("tag:yaml.org,2002:int", _construct_int_text)


def _integer_text(text: str) -> str:
    if not text.lstrip("+-").startswith(("0x", "0o", "0b")):
        return text
    negative = text.startswith("-")
    digits = text.lstrip("+-")
    base = {"0x": 16, "0o": 8, "0b": 2}[digits[:2]]
    return f"{'-' if negative else ''}{int(digits[2:], base)}"


def load_subscription_yaml(text: str) -> Any:
    """密码类字段若写成整数（如 password: 0123），按原文还原为字符串。"""

    def normalize(value: Any, field: str = "") -> Any:
        if isinstance(value, _IntText):
            return _integer_text(value.text) if field in STRING_SCALAR_FIELDS else int(value)
        if isinstance(value, list):
            return [normalize(item) for item in value]
        if isinstance(value, dict):
            return {key: normalize(child, key if isinstance(key, str) else "") for key, child in value.items()}
        return value

    return normalize(load_yaml(text, SubscriptionLoader))
