"""S3 SigV4 vectors and bounded streaming through an offline HTTP transport."""

import hashlib
from datetime import UTC, datetime
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

import httpx

from app.schemas.storage import StorageConfiguration
from app.services.system import storage

STAMP = "20130524T000000Z"
ACCESS = "AKIAIOSFODNN7EXAMPLE"
SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"


def options(style="virtual", endpoint="https://s3.amazonaws.com"):
    return {
        "config": StorageConfiguration.model_validate(
            {"endpoint": endpoint, "bucket": "examplebucket", "addressing_style": style}
        ),
        "access": ACCESS,
        "secret": SECRET,
    }


class SignatureTests(TestCase):
    def test_aws_documented_signature_vector(self):
        # AWS S3 single-chunk GET example (Range: bytes=0-9).
        payload = hashlib.sha256(b"").hexdigest()
        canonical = (
            f"GET\n/test.txt\n\nhost:examplebucket.s3.amazonaws.com\nrange:bytes=0-9\n"
            f"x-amz-content-sha256:{payload}\nx-amz-date:{STAMP}\n\n"
            f"host;range;x-amz-content-sha256;x-amz-date\n{payload}"
        )
        scope, signature = storage.sign(options(), STAMP, canonical)
        self.assertEqual(scope, "20130524/us-east-1/s3/aws4_request")
        self.assertEqual(signature, "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")

    def test_get_headers_match_sdk_vector(self):
        config = options()
        url = storage.object_url(config["config"], "test.txt")
        headers = storage.request_headers(config, url, STAMP)
        self.assertEqual(headers["host"], "examplebucket.s3.amazonaws.com")
        self.assertEqual(headers["x-amz-date"], STAMP)
        self.assertEqual(
            headers["authorization"],
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, "
            "SignedHeaders=host;x-amz-content-sha256;x-amz-date, "
            "Signature=df548e2ce037944d03f3e68682813b093763996d597cf890ca3d9037fd231eb4",
        )

    def test_addressing_preserves_encoded_keys_and_endpoint_prefix(self):
        for style, authority, prefix in (
            ("path", "s3.example:9000", "/gateway/examplebucket/"),
            ("virtual", "examplebucket.s3.example:9000", "/gateway/"),
        ):
            with self.subTest(style=style):
                config = options(style, "https://s3.example:9000/gateway")
                url = storage.object_url(config["config"], "目录/a b+%?#//~.txt")
                self.assertEqual(url.netloc.decode(), authority)
                self.assertEqual(url.raw_path.decode(), prefix + "%E7%9B%AE%E5%BD%95/a%20b%2B%25%3F%23//~.txt")
                self.assertEqual(storage.request_headers(config, url, STAMP)["host"], authority)

    def test_dot_segments_are_not_normalized(self):
        url = storage.object_url(options("path")["config"], "a/../b/./file")
        self.assertEqual(url.raw_path, b"/examplebucket/a/%2E%2E/b/%2E/file")

    def test_error_mapping(self):
        for status, code, expected in (
            (404, "", "未找到"),
            (400, "NoSuchKey", "未找到"),
            (400, "NotFound", "未找到"),
            (404, "NoSuchBucket", "桶不存在"),
            (403, "", "拒绝读取"),
            (400, "AccessDenied", "拒绝读取"),
            (400, "InvalidAccessKeyId", "拒绝读取"),
            (400, "SignatureDoesNotMatch", "拒绝读取"),
            (400, "ExpiredToken", "拒绝读取"),
            (500, "InternalError", "返回读取错误"),
        ):
            with self.subTest(status=status, code=code):
                body = f'<Error xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Code>{code}</Code></Error>'.encode()
                self.assertIn(expected, str(storage.response_error(status, body)))
        self.assertIn("返回读取错误", str(storage.response_error(502, b"<html>bad gateway")))


class Chunks(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class StorageHTTPTests(IsolatedAsyncioTestCase):
    def client(self, handler):
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        return patch.object(storage.httpx, "AsyncClient", return_value=client)

    async def test_presign_matches_sdk_vector_and_expiry(self):
        with patch.object(storage, "datetime") as clock:
            clock.now.return_value = datetime(2013, 5, 24, tzinfo=UTC)
            url = await storage.download_url(Mock(), options(), "test.txt")
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query["X-Amz-Expires"], ["1800"])
        self.assertEqual(query["X-Amz-Signature"], ["39f037e6a28ea76efe0fa763ccf6253407d172aea9b3198e84d2865af6d418d3"])
        self.assertIn("X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2F", url)
        for style in ("path", "virtual"):
            config = options(style, "http://s3.example:9000")
            url = await storage.download_url(Mock(), config, "a b/中%+.bin")
            expected = str(storage.object_url(config["config"], "a b/中%+.bin"))
            self.assertTrue(url.startswith(expected + "?"))
            self.assertEqual(parse_qs(urlsplit(url).query)["X-Amz-SignedHeaders"], ["host"])

    async def test_stream_and_strict_limit(self):
        for limit in (5, 4):
            stream = Chunks([b"ab", b"c", b"de"])
            requests = []

            def handler(request):
                requests.append(request)
                return httpx.Response(200, stream=stream)

            with self.client(handler):
                if limit == 5:
                    self.assertEqual(await storage.read_object(Mock(), options(), "test.txt", limit), b"abcde")
                else:
                    with self.assertRaisesRegex(ValueError, "S3 发布清单超过大小限制"):
                        await storage.read_object(Mock(), options(), "test.txt", limit)
            self.assertTrue(stream.closed)
            self.assertEqual(requests[0].method, "GET")
            self.assertIn("AWS4-HMAC-SHA256", requests[0].headers["authorization"])

    async def test_http_and_network_errors_are_storage_errors(self):
        with self.client(lambda request: httpx.Response(404, content=b"<Error><Code>NoSuchBucket</Code></Error>")):
            with self.assertRaisesRegex(storage.StorageError, "桶不存在"):
                await storage.read_object(Mock(), options(), "test.txt", 4096)

        def failed(request):
            raise httpx.ConnectError("TLS handshake failed", request=request)

        with self.client(failed):
            with self.assertRaisesRegex(storage.StorageError, "网络和 TLS"):
                await storage.read_object(Mock(), options(), "test.txt", 4096)
