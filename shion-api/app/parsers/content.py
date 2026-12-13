"""订阅内容格式识别与解析调度。"""

from __future__ import annotations

import re

from app.parsers.clash_yaml import parse_clash_yaml
from app.parsers.config_line import looks_like_config_line
from app.parsers.links import parse_node_link
from app.parsers.platform import (
    format_segment_error,
    is_section_header,
    looks_like_platform_config,
    parse_config_line,
    parse_platform_config,
    parse_platform_proxy_line,
)
from app.parsers.util import MAX_FIELD_LENGTH, Json
from app.parsers.yaml_io import YamlParseError, load_subscription_yaml

_LINK_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*://")
_ROOT_KEY_RE = re.compile(r"^(?:[ \t]*)(?:proxies|proxy-groups|proxy-providers)[ \t]*:", re.MULTILINE)


def split_link_segments(content: str) -> list[str]:
    segments: list[str] = []
    for line in re.split(r"[\r\n]+", content):
        text = line.strip()
        if not text or text.startswith("#"):
            continue
        if "|" not in text:
            segments.append(text)
            continue
        candidates = [part.strip() for part in text.split("|") if part.strip()]
        if len(candidates) > 1 and all(_LINK_RE.match(c) for c in candidates):
            segments.extend(candidates)
        else:
            segments.append(text)
    return segments


def _has_block_mapping_separator(line: str) -> bool:
    return any(line[i + 1 : i + 2] in ("", " ", "\t") for i, ch in enumerate(line) if ch == ":")


def _starts_with_yaml_document(content: str) -> bool:
    for line in re.split(r"[\r\n]+", content):
        text = line.strip()
        if not text or text.startswith(("#", ";", "%")):
            continue
        if re.match(r"^---(?:[ \t]|$)", text):
            text = text[3:].lstrip()
            if not text or text.startswith("#"):
                continue
        if _LINK_RE.match(text):
            return False
        if is_section_header(text):
            try:
                root = load_subscription_yaml(content)
                if not isinstance(root, list) and looks_like_platform_config(content):
                    return False
            except YamlParseError:
                if looks_like_platform_config(content):
                    return False
                try:
                    header = load_subscription_yaml(text)
                    if isinstance(header, list) and len(header) == 1 and isinstance(header[0], str):
                        return False
                except YamlParseError:
                    pass
        return (
            text.startswith(("{", "["))
            or bool(re.match(r"^[-?](?:[ \t]|$)", text))
            or text.startswith(("!", "&"))
            or _has_block_mapping_separator(text)
        )
    return False


def is_clash_yaml_content(content: str) -> bool:
    return bool(_ROOT_KEY_RE.search(content)) or _starts_with_yaml_document(content)


def parse_link_lines(content: str) -> tuple[list[Json], list[str]]:
    nodes: list[Json] = []
    errors: list[str] = []
    for index, segment in enumerate(split_link_segments(content), 1):
        if len(segment) > MAX_FIELD_LENGTH:
            errors.append(f"第 {index} 行过长")
            continue
        try:
            node = parse_node_link(segment)
        except (ValueError, OverflowError, TypeError, RecursionError) as error:
            errors.append(format_segment_error(segment, error, index))
            continue
        if node:
            nodes.append(node)
    return nodes, errors


def parse_config_lines(content: str) -> tuple[list[Json], list[str]]:
    nodes: list[Json] = []
    errors: list[str] = []
    for index, raw in enumerate(re.split(r"[\r\n]+", content), 1):
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        try:
            node = parse_platform_proxy_line(line)
        except ValueError as error:
            errors.append(format_segment_error(line, error, index))
            continue
        if node:
            nodes.append(node)
            continue
        try:
            nodes.append(parse_config_line(line))
        except ValueError as error:
            errors.append(format_segment_error(line, error, index))
    return nodes, errors


def _is_config_line_content(content: str) -> bool:
    lines = [line.strip() for line in re.split(r"[\r\n]+", content)]
    lines = [line for line in lines if line and not line.startswith(("#", ";"))]
    return bool(lines) and all(not _LINK_RE.match(line) and looks_like_config_line(line) for line in lines)


def parse_content(content: str) -> tuple[list[Json], list[str]]:
    accumulated: list[str] = []
    if is_clash_yaml_content(content):
        nodes, errors = parse_clash_yaml(content)
        if nodes:
            return nodes, errors
        accumulated += errors
    if not is_clash_yaml_content(content) and looks_like_platform_config(content):
        nodes, errors = parse_platform_config(content)
        if nodes:
            return nodes, errors
        accumulated += errors
    if _is_config_line_content(content):
        nodes, errors = parse_config_lines(content)
        if nodes:
            return nodes, errors
        accumulated += errors
    nodes, errors = parse_link_lines(content)
    return nodes, [*accumulated, *errors]
