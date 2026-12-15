"""Outbound fetch safety: address policy, redirects and size limits."""

import asyncio
import io
import socket
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import httpx

from app.core import safe_fetch
from app.services.clash.sources.fetcher import fetch_text
from app.services.system import notifications
from app.services.system.tasks import failure_detail


class ChunkStream(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.read = False
        self.closed = False

    async def __aiter__(self):
        self.read = True
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class SafeFetchTests(IsolatedAsyncioTestCase):
    async def test_redirect_credentials_are_retained_same_origin_and_stripped_cross_origin(self):
        seen = []

        async def send(request, **kwargs):
            seen.append(request.headers)
            return (
                httpx.Response(302, headers={"location": "/next"})
                if len(seen) == 1
                else httpx.Response(302, headers={"location": "https://other.example/final"})
                if len(seen) == 2
                else httpx.Response(200, content=b"ok")
            )

        headers = {
            "Authorization": "secret",
            "cOoKiE": "secret",
            "Proxy-Authorization": "secret",
            "X-API-Key": "secret",
        }
        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8"]),
            patch.object(httpx.AsyncClient, "send", side_effect=send),
        ):
            result = await safe_fetch.request_bytes("https://example.com/start", limit=100, headers=headers)
        self.assertEqual(result.body, b"ok")
        for name in headers:
            self.assertIn(name, seen[1])
            self.assertNotIn(name, seen[2])
        self.assertEqual(headers["Authorization"], "secret")

    async def test_redirect_without_location_keeps_each_callers_error_contract(self):
        with patch.object(httpx.AsyncClient, "send", side_effect=lambda *a, **kw: httpx.Response(302)):
            with self.assertRaises(safe_fetch.FetchError) as error:
                await safe_fetch.fetch("https://8.8.8.8/sub", limit=100)
            result = await fetch_text(
                "https://8.8.8.8/sub", user_agent="test", timeout=10, max_bytes=100, allow_unsafe=False
            )
        self.assertEqual(error.exception.code, "redirect_invalid")
        self.assertFalse(result.ok)
        self.assertEqual(result.status, 302)
        self.assertEqual(result.error, "HTTP 302")

    async def test_custom_headers_preserve_pinned_host_and_head_never_reads_body(self):
        stream = ChunkStream([b"body must not be read"])

        async def reply(request, **kwargs):
            self.assertEqual(str(request.url), "https://8.8.8.8:8443/sub")
            self.assertEqual(request.headers["host"], "example.com:8443")
            self.assertEqual(request.headers["user-agent"], "test-client")
            self.assertEqual(request.headers["accept"], "application/yaml")
            self.assertEqual(request.extensions["sni_hostname"], "example.com")
            self.assertEqual(request.method, "HEAD")
            return httpx.Response(200, headers={"content-length": "99999"}, stream=stream)

        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8"]),
            patch.object(httpx.AsyncClient, "send", side_effect=reply),
        ):
            response = await safe_fetch.request_bytes(
                "https://example.com:8443/sub",
                method="HEAD",
                limit=1,
                headers={"hOsT": "evil.example", "User-Agent": "test-client", "Accept": "application/yaml"},
            )
        self.assertEqual(response.body, b"")
        self.assertFalse(stream.read)
        self.assertTrue(stream.closed)

    async def test_redirects_are_rechecked_and_responses_closed(self):
        redirect = httpx.Response(302, headers={"location": "https://127.0.0.1/private"})
        with patch.object(httpx.AsyncClient, "send", return_value=redirect) as send:
            with self.assertRaises(safe_fetch.FetchError) as error:
                await safe_fetch.request_bytes("https://8.8.8.8/sub", limit=100)
        self.assertEqual(error.exception.code, "private_address_blocked")
        send.assert_awaited_once()
        self.assertTrue(redirect.is_closed)

    async def test_https_downgrade_is_blocked_even_after_http_upgrade(self):
        for start in ("https", "http"):
            redirects = [httpx.Response(302, headers={"location": "http://8.8.4.4/plain"})]
            if start == "http":
                redirects.insert(0, httpx.Response(302, headers={"location": "https://8.8.8.8/secure"}))
            with self.subTest(start=start), patch.object(httpx.AsyncClient, "send", side_effect=redirects) as send:
                with self.assertRaises(safe_fetch.FetchError) as raised:
                    await safe_fetch.request_bytes(f"{start}://8.8.8.8/start", limit=100, allow_private=True)
                self.assertEqual(raised.exception.code, "redirect_downgrade")
                self.assertEqual(send.await_count, len(redirects))

    async def test_redirects_do_not_replay_cookies_on_shared_pinned_address(self):
        requests = []

        def reply(request):
            requests.append(request)
            if len(requests) == 3:
                return httpx.Response(200, content=b"ok")
            target = "/next" if len(requests) == 1 else "https://other.example/final"
            return httpx.Response(302, headers={"location": target, "set-cookie": "secret=private; Path=/"})

        client = httpx.AsyncClient(transport=httpx.MockTransport(reply))
        with (
            patch.object(safe_fetch, "checked_addresses", return_value=["8.8.8.8"]),
            patch.object(httpx, "AsyncClient", return_value=client),
        ):
            await safe_fetch.request_bytes("https://first.example/start", limit=10, headers={"Authorization": "test"})
        self.assertEqual([request.headers["host"] for request in requests], ["first.example"] * 2 + ["other.example"])
        self.assertTrue(all("cookie" not in request.headers for request in requests))
        self.assertNotIn("authorization", requests[-1].headers)

    async def test_compressed_responses_are_rejected_before_reading(self):
        for encoding in ("gzip", "br", "deflate", "zstd", "identity, gzip"):
            for method in ("GET", "POST"):
                stream = ChunkStream([b"must not be decoded"])
                response = httpx.Response(200, headers={"content-encoding": encoding}, stream=stream)
                with (
                    self.subTest(encoding=encoding, method=method),
                    patch.object(httpx.AsyncClient, "send", return_value=response) as send,
                    self.assertRaises(safe_fetch.FetchError) as raised,
                ):
                    if method == "POST":
                        await safe_fetch.post_json("https://8.8.8.8/", {}, limit=1)
                    else:
                        await safe_fetch.request_bytes("https://8.8.8.8/", limit=1, headers={"Accept-Encoding": "gzip"})
                self.assertEqual(raised.exception.code, "unsupported_encoding")
                self.assertEqual(send.call_args.args[0].headers["accept-encoding"], "identity")
                self.assertFalse(stream.read)
                self.assertTrue(stream.closed)

    async def test_sink_bounds_stream_and_declared_size_before_writing(self):
        for headers, chunks, expected, fails, read in (
            ({}, [b"abc", b"de"], b"abcde", False, True),
            ({}, [b"abc", b"def"], b"abc", True, True),
            ({"content-length": "6"}, [b"abc", b"def"], b"", True, False),
        ):
            stream = ChunkStream(chunks)
            sink = io.BytesIO()
            with (
                self.subTest(headers=headers, chunks=chunks),
                patch.object(
                    httpx.AsyncClient, "send", return_value=httpx.Response(200, headers=headers, stream=stream)
                ),
            ):
                if fails:
                    with self.assertRaises(safe_fetch.FetchError) as error:
                        await safe_fetch.request_bytes("https://8.8.8.8/sub", limit=5, sink=sink)
                    self.assertEqual(error.exception.code, "size_limit")
                else:
                    result = await safe_fetch.request_bytes("https://8.8.8.8/sub", limit=5, sink=sink)
                    self.assertEqual(result.body, b"")
            self.assertEqual(sink.getvalue(), expected)
            self.assertEqual(stream.read, read)
            self.assertTrue(stream.closed)

    async def test_post_blocks_nonpublic_destinations_without_sending(self):
        urls = (
            "http://localhost/push",
            "http://127.0.0.1/push",
            "http://10.0.0.1/push",
            "http://169.254.169.254/push",
            "http://[::1]/push",
            "http://[::ffff:127.0.0.1]/push",
            "http://192.0.2.1/push",
            "http://224.0.0.1/push",
            "http://0.0.0.0/push",
        )
        with patch.object(httpx.AsyncClient, "send", new_callable=AsyncMock) as send:
            for url in urls:
                with self.subTest(url=url), self.assertRaises(safe_fetch.FetchError) as error:
                    await safe_fetch.post_json(url, {"device_key": "secret"})
                self.assertIn(error.exception.code, {"private_host_blocked", "private_address_blocked"})
            send.assert_not_awaited()

    async def test_mixed_public_private_dns_is_rejected(self):
        resolver = AsyncMock(
            return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.1", 443)),
            ]
        )
        with (
            patch.object(asyncio.get_running_loop(), "getaddrinfo", resolver),
            patch.object(httpx.AsyncClient, "send", new_callable=AsyncMock) as send,
            self.assertRaises(safe_fetch.FetchError) as error,
        ):
            await safe_fetch.post_json("https://bark.example/push", {})
        self.assertEqual(error.exception.code, "private_address_blocked")
        send.assert_not_awaited()

    async def test_post_pins_dns_and_preserves_host_tls_identity(self):
        resolver = AsyncMock(
            return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 8443)),
            ]
        )

        async def reply(request, **kwargs):
            self.assertEqual(str(request.url), "https://8.8.8.8:8443/push")
            self.assertEqual(request.headers["host"], "bark.example:8443")
            self.assertEqual(request.extensions["sni_hostname"], "bark.example")
            self.assertEqual(request.method, "POST")
            self.assertIn(b'"device_key":"secret"', request.content)
            return httpx.Response(200, json={"code": 200})

        client_class = httpx.AsyncClient
        with (
            patch.object(asyncio.get_running_loop(), "getaddrinfo", resolver),
            patch.object(httpx.AsyncClient, "send", side_effect=reply) as send,
            patch.object(safe_fetch.httpx, "AsyncClient", wraps=client_class) as factory,
        ):
            result = await safe_fetch.post_json("https://bark.example:8443/push", {"device_key": "secret"})
        self.assertEqual(result, {"code": 200})
        resolver.assert_awaited_once()
        send.assert_awaited_once()
        self.assertFalse(factory.call_args.kwargs["follow_redirects"])
        self.assertFalse(factory.call_args.kwargs["trust_env"])

    async def test_post_does_not_follow_redirects(self):
        with (
            patch.object(
                httpx.AsyncClient,
                "send",
                return_value=httpx.Response(302, headers={"location": "http://127.0.0.1/secret"}),
            ) as send,
            self.assertRaises(safe_fetch.FetchError) as error,
        ):
            await safe_fetch.post_json("https://8.8.8.8/push", {})
        self.assertEqual(error.exception.code, "redirect_blocked")
        send.assert_awaited_once()

    async def test_post_bounds_response_and_sanitizes_invalid_json(self):
        for response, expected in (
            (httpx.Response(200, content=b"x" * 20), "size_limit"),
            (httpx.Response(200, content=b"secret"), "invalid_data"),
            (httpx.Response(500, text="secret"), "http_status"),
        ):
            with (
                self.subTest(expected=expected),
                patch.object(httpx.AsyncClient, "send", return_value=response),
                self.assertRaises(safe_fetch.FetchError) as error,
            ):
                await safe_fetch.post_json("https://8.8.8.8/push", {}, limit=10)
            self.assertEqual(error.exception.code, expected)
            self.assertNotIn("secret", error.exception.safe_detail)
            self.assertTrue(response.is_closed)

    async def test_geo_download_uses_callers_read_timeout(self):
        async def reply(request, **kwargs):
            self.assertEqual(request.extensions["timeout"], {"connect": 15, "read": 120, "write": 15, "pool": 15})
            return httpx.Response(200, content=b"geodata")

        with patch.object(httpx.AsyncClient, "send", side_effect=reply):
            body, _ = await safe_fetch.fetch("https://8.8.8.8/file", timeout=120, limit=100)
        self.assertEqual(body, b"geodata")

    async def test_bark_uses_safe_post(self):
        with patch.object(notifications, "post_json", return_value={"code": 200}) as send:
            await notifications.BarkChannel().send(
                {"title": "test"}, {"bark_enabled": True, "bark_key": "secret", "bark_url": "https://bark.example/"}
            )
        send.assert_awaited_once_with("https://bark.example/push", {"device_key": "secret", "title": "test"})

    def test_fetch_error_retains_task_failure_code(self):
        self.assertEqual(
            failure_detail(safe_fetch.FetchError("目标已拦截", code="private_address_blocked")),
            ("private_address_blocked", "目标已拦截"),
        )
