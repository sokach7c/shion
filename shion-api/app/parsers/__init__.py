"""订阅内容解析：Base64 / SSD / Clash YAML / Surge、Loon、QX 配置 / 各协议分享链接。"""

from __future__ import annotations

from app.parsers.canonical import normalize_parse_result
from app.parsers.content import parse_content
from app.parsers.links import parse_node_link
from app.parsers.preprocess import preprocess
from app.parsers.sources import _decode_base64_text, _parse_client_json, parse_source_text
from app.parsers.util import Json


def parse_subscription(content: str, *, deduplicate: bool = True) -> Json:
    """返回 {nodes, errors, totalParsed, totalFailed}。"""
    candidate = content.strip()
    json_result = _parse_client_json(candidate, nodes_only=True)
    if json_result is None and (decoded := _decode_base64_text(candidate)):
        json_result = _parse_client_json(decoded, nodes_only=True)
    if json_result is not None:
        nodes, errors, _, failed = json_result
        result = normalize_parse_result(nodes, errors, deduplicate=deduplicate)
        result["totalFailed"] = failed + max(0, len(result["errors"]) - len(errors))
        return result
    text, errors = preprocess(content)
    if isinstance(text, list):
        return normalize_parse_result(text, errors, deduplicate=deduplicate)
    text = text.strip()
    if not text:
        return normalize_parse_result([], errors)
    nodes, parse_errors = parse_content(text)
    return normalize_parse_result(nodes, parse_errors, errors, deduplicate=deduplicate)


__all__ = ["parse_node_link", "parse_subscription", "parse_source_text"]
