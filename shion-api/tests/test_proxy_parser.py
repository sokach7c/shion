"""共享解析入口：客户端 JSON 与原有订阅归一化语义一致。"""

import base64
import json

import pytest

from app.parsers import parse_source_text, parse_subscription


@pytest.mark.parametrize(
    ("document", "kind"),
    [
        (
            {"servers": [{"server": "example.com", "server_port": 443, "method": "aes-128-gcm", "password": "test"}]},
            "ss",
        ),
        (
            {"configs": [{"server": "example.com", "server_port": 443, "method": "aes-128-gcm", "password": "test"}]},
            "ss",
        ),
        (
            {
                "outbounds": [
                    {"type": "trojan", "tag": "Tokyo", "server": "example.com", "server_port": 443, "password": "test"}
                ]
            },
            "trojan",
        ),
        (
            {
                "outbounds": [
                    {
                        "protocol": "vless",
                        "tag": "Tokyo",
                        "settings": {
                            "vnext": [
                                {
                                    "address": "example.com",
                                    "port": 443,
                                    "users": [{"id": "11111111-1111-4111-8111-111111111111"}],
                                }
                            ]
                        },
                    }
                ]
            },
            "vless",
        ),
    ],
)
@pytest.mark.parametrize("encoded", [False, True])
def test_client_json_available_to_both_entrypoints(document, kind, encoded):
    text = json.dumps(document)
    if encoded:
        text = base64.b64encode(text.encode()).decode()
    parsed = parse_subscription(text)
    nodes, warnings, _, failed, _ = parse_source_text(text)
    assert parsed["nodes"] == nodes
    assert parsed["totalParsed"] == 1
    assert parsed["totalFailed"] == failed == 0
    assert parsed["errors"] == warnings == []
    assert nodes[0]["type"] == kind


def test_json_deduplication_is_optional_and_failed_count_counts_entries():
    node = {"server": "example.com", "server_port": 443, "method": "aes-128-gcm", "password": "test"}
    text = json.dumps({"servers": [node, node, {}, {}]})
    assert parse_subscription(text)["totalParsed"] == 1
    assert parse_subscription(text, deduplicate=False)["totalParsed"] == 2
    assert parse_subscription(text)["totalFailed"] == 2
    assert parse_source_text(text)[3] == 2
