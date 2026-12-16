"""Bounded Jinja text templates over an explicit, scalar-only alert context."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from functools import lru_cache

from jinja2 import StrictUndefined, TemplateError, TemplateSyntaxError, nodes
from jinja2.sandbox import ImmutableSandboxedEnvironment

from app.services.observability.registry import alert_definition
from app.services.system.notifications import message_text

VARIABLES = {
    "event_id": "告警事件 ID",
    "rule_id": "规则 ID",
    "client_id": "客户端 ID",
    "rule_name": "规则名称",
    "client_name": "客户端名称",
    "metric": "指标标识",
    "metric_name": "指标名称及单位",
    "dimension": "维度 JSON 文本",
    "dimension_label": "易读维度（无维度时为空）",
    "value_display": "含单位的触发值（离线事件为离线状态）",
    "recovery_value_display": "含单位的恢复值（触发时为空）",
    "condition_display": "易读触发条件",
    "duration_display": "告警持续时长（触发时为空）",
    "triggered_at_display": "触发时间（YYYY-MM-DD HH:MM:SS UTC）",
    "recovered_at_display": "恢复时间（YYYY-MM-DD HH:MM:SS UTC，触发时为空）",
    "value": "触发时的值（恢复通知中仍为触发值）",
    "recovery_value": "恢复时的值（触发时为空）",
    "condition": "触发条件",
    "status": "通知阶段：trigger / recovery",
    "status_label": "告警触发 / 告警恢复",
    "triggered_at": "触发时间（UTC）",
    "recovered_at": "恢复时间（UTC，触发时为空）",
}
DEFAULTS = {
    "trigger_title": "[告警] {{ client_name }} · {{ rule_name }}",
    "recovery_title": "[恢复] {{ client_name }} · {{ rule_name }}",
    "trigger_body": (
        "{% if metric == 'offline' %}状态：离线\n"
        "{% else %}指标：{{ metric_name }}{% if dimension_label %} · {{ dimension_label }}{% endif %}\n"
        "当前值：{{ value_display }}\n触发条件：{{ condition_display }}\n{% endif %}"
        "触发时间：{{ triggered_at_display }}"
    ),
    "recovery_body": (
        "{% if metric == 'offline' %}状态：已上线\n"
        "{% else %}指标：{{ metric_name }}{% if dimension_label %} · {{ dimension_label }}{% endif %}\n"
        "当前值：{{ recovery_value_display }}（触发值：{{ value_display }}）\n{% endif %}"
        "持续时长：{{ duration_display }}\n恢复时间：{{ recovered_at_display }}"
    ),
}
SAMPLE = {
    "event_id": "100000000000000001",
    "rule_id": "100000000000000002",
    "client_id": "100000000000000003",
    "rule_name": "CPU 使用率过高",
    "client_name": "示例客户端",
    "metric": "cpu.usage",
    "metric_name": "CPU 使用率",
    "dimension": "{}",
    "dimension_label": "",
    "value_display": "92.5%",
    "recovery_value_display": "",
    "condition_display": "> 80% 持续 3 分钟",
    "duration_display": "",
    "triggered_at_display": "2026-01-01 00:00:00 UTC",
    "recovered_at_display": "",
    "value": "92.5",
    "condition": "gt 80; 180s",
    "triggered_at": "2026-01-01T00:00:00.000Z",
}
LIMITS = {"title": 200, "body": 10000}
ENV = ImmutableSandboxedEnvironment(undefined=StrictUndefined, autoescape=False)
ENV.globals.clear()
ENV.filters = {name: ENV.filters[name] for name in ("upper", "lower", "trim", "default")}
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
}


@lru_cache(maxsize=256)
def compile_template(source: str):
    if len(source) > 8000:
        raise ValueError("模板最多 8000 字符")
    try:
        ast = ENV.parse(source)
        pending: list[tuple[nodes.Node, int]] = [(ast, 0)]
        count = 0
        while pending:
            node, depth = pending.pop()
            count += 1
            if depth > 20 or count > 512:
                raise ValueError("模板过于复杂")
            if type(node) not in ALLOWED:
                raise ValueError("模板仅支持变量、if 条件、比较及 upper/lower/trim/default 过滤器")
            if isinstance(node, nodes.Name) and node.name not in VARIABLES:
                raise ValueError(f"第 {node.lineno} 行使用了未提供的变量")
            if isinstance(node, nodes.Filter):
                if node.name not in ENV.filters or node.kwargs or node.dyn_args or node.dyn_kwargs:
                    raise ValueError("不支持此过滤器或过滤器参数形式")
                if len(node.args) > (2 if node.name == "default" else 0):
                    raise ValueError("过滤器参数数量无效")
            pending.extend((child, depth + 1) for child in node.iter_child_nodes())
        return ENV.from_string(ast)
    except TemplateSyntaxError as exc:
        raise ValueError(f"模板第 {exc.lineno} 行语法错误") from None
    except (TemplateError, RecursionError):
        raise ValueError("模板无法编译或嵌套过深") from None


def render_text(source: str, context: dict, limit: int) -> str:
    try:
        parts, size = [], 0
        for part in compile_template(source).generate(context):
            size += len(part)
            if size > limit:
                raise ValueError(f"模板渲染结果最多 {limit} 字符")
            parts.append(part)
        return message_text("".join(parts), limit)
    except (TemplateError, TypeError, OverflowError, RecursionError):
        raise ValueError("模板渲染失败，请检查变量及条件类型") from None


def sample_context(phase: str) -> dict:
    return {
        **SAMPLE,
        "recovery_value": "35.2" if phase == "recovery" else "",
        "recovery_value_display": "35.2%" if phase == "recovery" else "",
        "duration_display": "5 分钟" if phase == "recovery" else "",
        "recovered_at_display": "2026-01-01 00:05:00 UTC" if phase == "recovery" else "",
        "status": phase,
        "status_label": "告警触发" if phase == "trigger" else "告警恢复",
        "recovered_at": "2026-01-01T00:05:00.000Z" if phase == "recovery" else "",
    }


def render_notification(templates: dict | None, phase: str, context: dict) -> dict:
    templates = templates or {}
    result = {}
    for part, limit in LIMITS.items():
        key = f"{phase}_{part}"
        source = templates.get(key) or DEFAULTS[key]
        values = context
        if part == "title" and source == DEFAULTS[key]:
            values = {**context, "client_name": context["client_name"][:92], "rule_name": context["rule_name"][:100]}
        result[part] = render_text(source, values, limit)
    return result


def validate_templates(templates: dict) -> None:
    for phase in ("trigger", "recovery"):
        render_notification(templates, phase, sample_context(phase))


def number_text(value: Decimal) -> str:
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def value_display(metric: str, value: str | None) -> str:
    if value is None or value == "":
        return "未记录"
    number = Decimal(value)
    if metric == "offline":
        return "在线" if number == 0 else "离线"
    unit = alert_definition(metric).unit
    if unit == "%":
        return f"{number:.1f}%"
    if unit in {"bytes", "bytes/s"}:
        scale = "B"
        for scale in ("B", "KiB", "MiB", "GiB"):
            if abs(number) < 1024 or scale == "GiB":
                break
            number /= 1024
        amount = number_text(Decimal(f"{number:.2f}"))
        return f"{amount} {scale}{'/s' if unit == 'bytes/s' else ''}"
    return number_text(number) + (" ms" if unit == "ms" else "")


def duration_display(seconds: int) -> str:
    hours, remainder = divmod(seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    parts = [(hours, "小时"), (minutes, "分钟"), (seconds, "秒")]
    return " ".join(f"{value} {unit}" for value, unit in parts if value) or "0 秒"


def time_display(value: str) -> str:
    return datetime.fromisoformat(value).astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S UTC")


def condition_display(metric: str, condition: str) -> str:
    comparison, duration = condition.split("; ")
    operator, threshold = comparison.split(" ", 1)
    seconds = int(duration.removesuffix("s"))
    if metric == "offline":
        return f"持续 {duration_display(seconds)}"
    symbol = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[operator]
    threshold_display = (
        number_text(Decimal(threshold)) + "%"
        if alert_definition(metric).unit == "%"
        else value_display(metric, threshold)
    )
    return f"{symbol} {threshold_display}" + (f" 持续 {duration_display(seconds)}" if seconds else "")


def event_context(event, phase: str, metric_name: str) -> dict:
    tags = json.loads(event.dimension)
    dimension_label = (
        tags["interface_id"]
        if set(tags) == {"interface_id"}
        else " · ".join(f"{key}={value}" for key, value in sorted(tags.items()))
    )
    recovered_at = (event.closed_at or "") if phase == "recovery" else ""
    return {
        "event_id": event.id,
        "rule_id": event.rule_id,
        "client_id": event.client_id,
        "rule_name": event.rule_name,
        "client_name": event.client_name,
        "metric": event.metric,
        "metric_name": metric_name,
        "dimension": event.dimension,
        "dimension_label": dimension_label,
        "value": event.value,
        "value_display": value_display(event.metric, event.value),
        "recovery_value": (event.recovery_value or "未记录") if phase == "recovery" else "",
        "recovery_value_display": value_display(event.metric, event.recovery_value) if phase == "recovery" else "",
        "condition": event.condition,
        "condition_display": condition_display(event.metric, event.condition),
        "status": phase,
        "status_label": "告警触发" if phase == "trigger" else "告警恢复",
        "triggered_at": event.created_at,
        "triggered_at_display": time_display(event.created_at),
        "recovered_at": recovered_at,
        "recovered_at_display": time_display(recovered_at) if recovered_at else "",
        "duration_display": duration_display(
            int((datetime.fromisoformat(recovered_at) - datetime.fromisoformat(event.created_at)).total_seconds())
        )
        if recovered_at
        else "",
    }
