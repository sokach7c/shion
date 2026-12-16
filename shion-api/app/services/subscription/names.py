"""Bounded Jinja node names over public metadata, never ORM objects or credentials."""

import re
from functools import lru_cache

from jinja2 import StrictUndefined, TemplateError, TemplateSyntaxError, nodes
from jinja2.sandbox import ImmutableSandboxedEnvironment

from app.common.errors import Invalid

SETTING_KEY = "subscription.node_name_template"
DEFAULT_TEMPLATE = (
    "{% if client.provider | compact %}[{{ client.provider | compact }}]{% endif %}"
    "{{ client.country | compact | default(client.name | compact, true) }}{{ region_index }}-"
    "{{ protocol | replace('hysteria2', 'hy2') | replace('shadowsocks', 'ss') | upper }}"
)
CLIENT_FIELDS = {
    "id": "客户端 ID",
    "name": "名称",
    "domain": "订阅域名",
    "group_name": "分组",
    "provider": "服务商",
    "route_info": "线路说明",
    "bandwidth_mbps": "带宽 Mbps",
    "traffic_limit_bytes": "客户端流量额度（字节）",
    "traffic_block_percent": "新入站阻断阈值（%）",
    "traffic_reset_day": "流量重置日",
    "traffic_count_mode": "流量统计方式",
    "color": "颜色",
    "is_favorite": "是否收藏",
    "enabled": "是否启用",
    "maintenance": "是否维护",
    "show_ipv6": "是否展示 IPv6",
    "expires_at": "到期时间",
    "created_at": "创建时间",
    "updated_at": "更新时间",
}
RUNTIME_FIELDS = {
    "hostname": "主机名",
    "os_name": "操作系统",
    "kernel_version": "内核版本",
    "arch": "架构",
    "cpu_model": "CPU 型号",
    "cpu_cores": "CPU 核心数",
    "memory_total_bytes": "内存字节数",
    "disk_total_bytes": "磁盘字节数",
    "ipv4": "IPv4",
    "ipv6": "IPv6",
    "country": "国家或地区",
    "city": "城市",
    "latitude": "纬度",
    "longitude": "经度",
    "agent_version": "Agent 版本",
    "first_seen_at": "首次接入时间",
    "last_seen_at": "最近在线时间",
    "info_updated_at": "信息更新时间",
}
INBOUND_FIELDS = {
    "id": "入站 ID",
    "tag": "入站标签",
    "remark": "入站备注",
    "protocol": "入站协议",
    "port": "原入站端口",
    "listen": "监听地址",
    "enabled": "是否启用",
    "udp": "是否启用 UDP",
    "transport": "传输方式",
    "security": "安全类型",
    "flow": "VLESS 流控",
}
ENTRY_FIELDS = {"host": "实际订阅连接地址", "port": "实际订阅连接端口"}
RELAY_FIELDS = ("id", "name", "domain", "provider", "country", "city")
VARIABLES = {
    **{
        f"client.{key}": label for key, label in {**CLIENT_FIELDS, **RUNTIME_FIELDS, "tags": "标签（逗号分隔）"}.items()
    },
    **{f"inbound.{key}": label for key, label in INBOUND_FIELDS.items()},
    **{f"entry.{key}": label for key, label in ENTRY_FIELDS.items()},
    **{f"relay.{key}": "中转" + (CLIENT_FIELDS | RUNTIME_FIELDS)[key] for key in RELAY_FIELDS},
    "protocol": "实际导出协议，例如 socks5、http、vless、hysteria2",
    "region_index": "同地区两位顺序编号，例如 01、02、03",
}
PATHS = {
    prefix
    for path in VARIABLES
    for prefix in (".".join(path.split(".")[:i]) for i in range(1, len(path.split(".")) + 1))
}


def compact(value):
    return re.sub(r"[\s·]+", "", str(value))


def bounded_replace(value, old, new):
    value = str(value)
    if len(value) + value.count(old) * (len(new) - len(old)) > 1024:
        raise Invalid("replace 生成的节点名称过长")
    return value.replace(old, new)


ENV = ImmutableSandboxedEnvironment(undefined=StrictUndefined, autoescape=False)
ENV.globals.clear()
ENV.filters = {name: ENV.filters[name] for name in ("upper", "lower", "trim", "default", "replace")}
ENV.filters["compact"] = compact
ENV.filters["replace"] = bounded_replace
ENV.tests.clear()
ALLOWED = {
    nodes.Template,
    nodes.Output,
    nodes.TemplateData,
    nodes.Name,
    nodes.Const,
    nodes.If,
    nodes.Compare,
    nodes.Operand,
    nodes.And,
    nodes.Or,
    nodes.Not,
    nodes.CondExpr,
    nodes.Filter,
    nodes.Getattr,
    nodes.Getitem,
}


def variable_path(node):
    if isinstance(node, nodes.Name):
        return node.name
    if isinstance(node, nodes.Getattr):
        return f"{variable_path(node.node)}.{node.attr}"
    if isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Const) and isinstance(node.arg.value, str):
        return f"{variable_path(node.node)}.{node.arg.value}"
    raise Invalid("变量仅支持字段访问，例如 client.name 或 client['name']")


@lru_cache(maxsize=64)
def compile_template(source: str):
    if not source.strip() or len(source) > 4000:
        raise Invalid("节点名称模板须为 1–4000 字符")
    try:
        ast = ENV.parse(source)
        pending: list[tuple[nodes.Node, int]] = [(ast, 0)]
        count = 0
        while pending:
            node, depth = pending.pop()
            count += 1
            if depth > 20 or count > 512:
                raise Invalid("节点名称模板过于复杂")
            if type(node) not in ALLOWED:
                raise Invalid("节点名称模板支持变量、if 条件、比较和已列出的过滤器")
            if isinstance(node, (nodes.Name, nodes.Getattr, nodes.Getitem)) and variable_path(node) not in PATHS:
                raise Invalid(f"模板第 {node.lineno} 行使用了未提供的字段，请查阅可用变量")
            if isinstance(node, nodes.Filter):
                if node.name not in ENV.filters or node.kwargs or node.dyn_args or node.dyn_kwargs:
                    raise Invalid("模板使用了不支持的过滤器或参数形式")
                if len(node.args) > {"default": 2, "replace": 2}.get(node.name, 0):
                    raise Invalid("过滤器参数数量无效")
                if node.name == "replace" and (
                    len(node.args) != 2
                    or any(
                        not isinstance(arg, nodes.Const) or not isinstance(arg.value, str) or len(arg.value) > 64
                        for arg in node.args
                    )
                    or (isinstance(node.args[0], nodes.Const) and not node.args[0].value)
                ):
                    raise Invalid("replace 需要两个不超过 64 字符的文本参数，查找文本不能为空")
            pending.extend((child, depth + 1) for child in node.iter_child_nodes())
        return ENV.from_string(ast), any(node.name == "relay" for node in ast.find_all(nodes.Name))
    except TemplateSyntaxError as exc:
        raise Invalid(f"节点名称模板第 {exc.lineno} 行语法错误") from None
    except (TemplateError, RecursionError):
        raise Invalid("节点名称模板无法编译") from None


def valid_affix(value: str) -> bool:
    return len(value) <= 64 and not any(ord(char) < 32 or ord(char) == 127 for char in value)


def validate_affixes(prefix: str, suffix: str) -> None:
    if not valid_affix(prefix) or not valid_affix(suffix):
        raise Invalid("节点名称前后缀各限 64 字符，不能包含换行或控制字符")


def render_name(source: str, context: dict, *, prefix: str = "", suffix: str = "") -> str:
    validate_affixes(prefix, suffix)
    prefix, suffix = prefix.lstrip(), suffix.rstrip()
    try:
        parts, size = [], 0
        template, uses_relay = compile_template(source)
        for part in template.generate(context):
            size += len(part)
            if size > 1024:
                raise Invalid("节点名称渲染结果过长")
            parts.append(part)
        base = "".join(parts).strip()
        if not base or len(base) > 200:
            raise Invalid("节点名称渲染结果须为 1–200 字符，请精简模板")
        relay = context.get("relay")
        if relay and relay["id"] and not uses_relay:
            budget = 200 - len(prefix) - len(suffix)
            # Leave one character for the base even with two full-length affixes.
            relay_name = compact(relay["name"])[: budget - len("·中转") - 1]
            marker = f"·{relay_name}中转"
            base = base[: budget - len(marker)] + marker
        result = f"{prefix}{base}{suffix}".strip()
        if len(result) > 200:
            raise Invalid("节点名称含前后缀后不能超过 200 字符")
        if any(ord(char) < 32 or ord(char) == 127 for char in result):
            raise Invalid("节点名称不能包含换行或控制字符，请使用 Jinja 空白控制语法")
        return result
    except (TemplateError, TypeError, ValueError, OverflowError, RecursionError):
        raise Invalid("节点名称渲染失败，请检查模板字段与条件类型") from None


def client_context(client):
    result = {key: getattr(client, key, None) for key in CLIENT_FIELDS}
    runtime = client.runtime
    result.update({key: getattr(runtime, key, None) for key in RUNTIME_FIELDS})
    result["tags"] = ",".join(client.tags or [])
    if not client.show_ipv6:
        result["ipv6"] = ""
    return {key: "" if value is None else value for key, value in result.items()}


def region_key(client) -> str:
    runtime = getattr(client, "runtime", None)
    country = getattr(runtime, "country", None)
    return (compact(country or "") or compact(getattr(client, "name", None) or "")).casefold()


def next_region_index(counters: dict[str, int], client) -> str:
    key = region_key(client)
    counters[key] = counters.get(key, 0) + 1
    return f"{counters[key]:02d}"


def context_for(client, inbound, host, protocol, *, port=None, relay=None, region_index: str = "01"):
    runtime = getattr(relay, "runtime", None)
    return {
        "client": client_context(client),
        "relay": {key: getattr(runtime if key in RUNTIME_FIELDS else relay, key, "") or "" for key in RELAY_FIELDS},
        "inbound": {
            **{
                key: inbound.get(key, "")
                for key in ("id", "tag", "remark", "protocol", "port", "listen", "security", "flow")
            },
            "enabled": bool(inbound.get("enable")),
            "udp": bool(inbound.get("udp")),
            "transport": inbound.get("transport", {}).get("network", "tcp"),
        },
        "entry": {"host": host, "port": inbound["port"] if port is None else port},
        "protocol": protocol,
        "region_index": region_index,
    }


def unique_name(name: str, used: set[str]) -> str:
    candidate, index = name, 1
    while candidate in used:
        index += 1
        suffix = f"[{index}]"
        candidate = name[: 200 - len(suffix)] + suffix
    used.add(candidate)
    return candidate
