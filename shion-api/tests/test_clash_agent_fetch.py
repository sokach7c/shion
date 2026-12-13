"""经节点（Agent）代拉订阅：请求参数、回传解码、错误映射、失败分类与订阅源字段规范化。"""

import base64
import gzip
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock

from app.common.errors import AgentResponseError, Conflict, NotFound
from app.services.clash import editor_api
from app.services.clash.service import ClashState
from app.services.clash.sources.agent_fetch import AGENT_USER_AGENT, OPERATION_PATH, agent_fetch_text
from app.services.clash.sources.refresh import classify_failure, normalize_saved_sources
from app.services.clash.sources.source_import import import_from_url

YAML = "proxies:\n  - {name: Remote, type: ss, server: 9.9.9.9, port: 8388, cipher: aes-128-gcm, password: y}\n"


def reply(content: str = YAML, **extra):
    body = base64.b64encode(gzip.compress(content.encode())).decode()
    return {
        "status": 200,
        "headers": {"Subscription-Userinfo": "upload=1; download=2; total=10; expire=0"},
        "encoding": "gzip+base64",
        "body": body,
        "size": len(content.encode()),
        **extra,
    }


def failure_source(result):
    """按 refresh 记录失败源的字段口径组装，供 classify_failure 判定。"""
    return {
        "errorMessage": result.error,
        "publicReason": result.public_reason,
        "errorCategory": (result.error_info or {}).get("category"),
        "httpStatus": result.status,
    }


class AgentFetchTests(IsolatedAsyncioTestCase):
    async def test_success_sends_fixed_ua_and_decodes_body(self):
        call = AsyncMock(return_value=reply())
        result = await agent_fetch_text(
            call, "42", "https://sub.example.com/a?token=x", user_agent="v2rayN/7", timeout=90, max_bytes=1 << 30
        )
        self.assertTrue(result.ok)
        self.assertEqual(result.content, YAML)
        self.assertEqual(result.headers["subscription-userinfo"], "upload=1; download=2; total=10; expire=0")
        assert call.await_args
        args, kwargs = call.await_args
        self.assertEqual(args[:3], ("42", "POST", OPERATION_PATH))
        self.assertEqual(
            args[3],
            {
                "url": "https://sub.example.com/a?token=x",
                "user_agent": AGENT_USER_AGENT,
                "timeout_ms": 30000,
                "max_bytes": 10 * 1024 * 1024,
            },
        )
        self.assertEqual(kwargs["timeout"], 40)

    async def test_unavailable_nodes_are_transient_failures(self):
        cases = [
            (NotFound("客户端不存在"), "不存在"),
            (Conflict("服务器已停用"), "已停用"),
            (AgentResponseError(404, {"error": "Unknown operation kind"}), "版本过低"),
            (AgentResponseError(409, {"error": "Operation unavailable"}), "状态 409"),
            (ConnectionError("Agent 未连接或未设置管理地址"), "离线"),
            (TimeoutError(), "回传"),
        ]
        for error, text in cases:
            with self.subTest(error=type(error).__name__):
                result = await agent_fetch_text(
                    AsyncMock(side_effect=error), "42", "https://a.example/x", timeout=15, max_bytes=1024
                )
                self.assertFalse(result.ok)
                self.assertIn(text, result.error)
                stable, _ = classify_failure(failure_source(result))
                self.assertFalse(stable, result.error)
        missing = await agent_fetch_text(None, "42", "https://a.example/x", timeout=15, max_bytes=1024)
        self.assertFalse(missing.ok)

    async def test_agent_error_codes_map_to_stable_failures(self):
        for code, extra, expected in [
            ("private_address", {}, "订阅 URL 不符合公网拉取要求"),
            ("http_status", {"status": 403}, "目标订阅服务返回 HTTP 403"),
            ("timeout", {}, "订阅源网络链路失败"),
            ("dns_failed", {}, "订阅域名或证书异常"),
        ]:
            with self.subTest(code=code):
                result = await agent_fetch_text(
                    AsyncMock(return_value={"error_code": code, **extra}),
                    "42",
                    "https://a.example/x",
                    timeout=15,
                    max_bytes=1024,
                )
                self.assertFalse(result.ok)
                self.assertEqual(classify_failure(failure_source(result)), (True, expected))
        busy = await agent_fetch_text(
            AsyncMock(return_value={"error_code": "busy"}), "42", "https://a.example/x", timeout=15, max_bytes=1024
        )
        self.assertFalse(classify_failure(failure_source(busy))[0])

    async def test_rejects_corrupt_or_oversized_bodies(self):
        compressed = gzip.compress(YAML.encode())
        for value in (
            reply(body=base64.b64encode(compressed[:-4]).decode()),
            reply(body=base64.b64encode(compressed + b"extra").decode()),
            reply(size=1),
            {"status": 200, "encoding": "gzip+base64", "body": "not base64!"},
            {"status": 200, "encoding": "identity", "body": YAML},
            reply("x" * 2048),
        ):
            result = await agent_fetch_text(
                AsyncMock(return_value=value), "42", "https://a.example/x", timeout=15, max_bytes=1024
            )
            self.assertFalse(result.ok, value.get("encoding"))

    async def test_import_negotiates_only_the_given_user_agent(self):
        agent = AsyncMock(return_value=reply())

        async def via_agent(url, **kwargs):
            return await agent_fetch_text(agent, "42", url, **kwargs)

        fetch = AsyncMock(side_effect=via_agent)
        imported = await import_from_url("https://sub.example.com/a", fetch, user_agents=(AGENT_USER_AGENT,))
        self.assertTrue(imported["ok"], imported)
        self.assertEqual([node["name"] for node in imported["parsedNodes"]], ["Remote"])
        fetch.assert_awaited_once()
        assert fetch.await_args
        self.assertEqual(fetch.await_args.kwargs["user_agent"], AGENT_USER_AGENT)

    async def test_editor_sources_with_fetch_client_use_the_agent(self):
        call = AsyncMock(return_value=reply())
        state = ClashState(Mock(), agent_call=call)
        source = {"id": "s1", "type": "url", "content": "https://sub.example.com/a", "fetchClientId": "42"}
        fetched = await editor_api._fetch_source_nodes(state, source)
        self.assertTrue(fetched["ok"], fetched)
        self.assertEqual([node["name"] for node in fetched["nodes"]], ["Remote"])
        call.assert_awaited_once()
        assert call.await_args
        self.assertEqual(call.await_args.args[0], "42")

        direct, user_agents = editor_api.source_fetcher(state, {"type": "url", "content": "https://a.example"})
        self.assertIsNone(user_agents)
        self.assertNotEqual(getattr(direct, "func", None), agent_fetch_text)

    def test_normalize_keeps_fetch_client_only_for_pulled_url_sources(self):
        sources = normalize_saved_sources(
            [
                {"id": "a", "type": "url", "content": "https://a.example/1", "fetchClientId": "42"},
                {
                    "id": "b",
                    "type": "url",
                    "content": "https://a.example/2",
                    "fetchClientId": "42",
                    "useProxyProviders": True,
                },
                {"id": "c", "type": "url", "content": "https://a.example/3", "fetchClientId": "../1"},
                {"id": "d", "type": "yaml", "content": YAML, "fetchClientId": "42"},
            ]
        )
        self.assertEqual([source.get("fetchClientId") for source in sources], ["42", None, None, None])
