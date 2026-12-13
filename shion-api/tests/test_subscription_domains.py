"""Subscription host isolation and atomic multi-SNI certificate updates."""

import datetime
import ssl
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from app.common.errors import Conflict
from app.core.listener import ListenerState
from app.core.portal import PORTAL_API, classify
from app.schemas.config import AppConfig, AuthConfig
from app.schemas.persistent_settings import AccessSetting
from app.schemas.system_settings import AccessSettings
from app.services.system import access


def tls_for(hostname: str, *names: str) -> SimpleNamespace:
    """Listener TLS material stand-in carrying a real self-signed leaf with the given SANs."""
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, names[0])])
    now = datetime.datetime.now(datetime.UTC)
    leaf = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(name) for name in names]), critical=False)
        .sign(key, hashes.SHA256())
    )
    return SimpleNamespace(hostname=hostname, fullchain=leaf.public_bytes(serialization.Encoding.PEM).decode())


class SubscriptionDomainsCase(IsolatedAsyncioTestCase):
    def setUp(self):
        self.listener = ListenerState(AppConfig(auth=AuthConfig(secret_key="subscription-domain-tests-secret-" * 2)))
        self.listener.public_url = "https://panel.example"
        self.listener.subscription_url = "https://sub.example"

    async def allowed(self, host, path, *, portal=False, websocket=False, tls_host=None):
        scope = {
            "type": "websocket" if websocket else "http",
            "path": path,
            "headers": [(b"host", host.encode())] + ([(b"x-shion-portal", b"1")] if portal else []),
            "state": {"tls_hostname": tls_host or host},
            "client": ("203.0.113.1", 1000),
        }
        return await classify(self.listener, True, scope, AsyncMock())

    async def test_distinct_subscription_host_is_allowlisted(self):
        for path in ("/s/abcdefghijklmnop", "/portal", "/portal/", "/portal/assets/app.js", "/portal/favicon.svg"):
            self.assertTrue(await self.allowed("sub.example", path), path)
        for path in (
            "/",
            "/login",
            "/dashboard",
            "/assets/app.js",
            "/favicon.svg",
            "/v1/chat/completions",
            "/api/v1/users",
            "/api/v1/auth/login",
            "/portal/other",
        ):
            self.assertFalse(await self.allowed("sub.example", path), path)
            self.assertFalse(await self.allowed("sub.example", path, portal=True), path)
        for path in PORTAL_API:
            self.assertTrue(await self.allowed("sub.example", path, portal=True), path)
            self.assertFalse(await self.allowed("sub.example", path), path)
        for path in ("/s/abcdefghijklmnop", "/portal", "/portal/"):
            self.assertFalse(await self.allowed("panel.example", path), path)
        self.assertTrue(await self.allowed("panel.example", "/login"))
        self.assertFalse(await self.allowed("sub.example", "/s/abcdefghijklmnop", websocket=True))
        self.assertFalse(await self.allowed("sub.example", "/portal/", tls_host="panel.example"))
        self.assertFalse(await self.allowed("evil.example", "/s/abcdefghijklmnop"))

    async def test_single_domain_fallback(self):
        self.listener.subscription_url = ""
        for path in ("/login", "/dashboard", "/s/abcdefghijklmnop", "/portal/"):
            self.assertTrue(await self.allowed("panel.example", path), path)
        for path in PORTAL_API:
            self.assertTrue(await self.allowed("panel.example", path, portal=True), path)

    async def test_default_loopback_public_url_keeps_initial_http_panel_reachable(self):
        self.listener.public_url = "http://127.0.0.1:29880"
        self.listener.subscription_url = ""
        remote_scope = {
            "type": "http",
            "path": "/login",
            "headers": [(b"host", b"203.0.113.10:29880")],
            "state": {},
            "client": ("198.51.100.5", 1000),
        }
        self.assertTrue(await classify(self.listener, False, remote_scope, AsyncMock()))
        local_short_link = {
            "type": "http",
            "path": "/s/abcdefghijklmnop",
            "headers": [(b"host", b"127.0.0.1:29880")],
            "state": {},
            "client": ("127.0.0.1", 1000),
        }
        self.assertTrue(await classify(self.listener, False, local_short_link, AsyncMock()))

    async def test_single_port_dispatch_routes_subscription_host_and_rejects_unknown_host(self):
        self.listener.tls_map = {"sub.example": Mock()}
        self.listener.app = AsyncMock()
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/s/abcdefghijklmnop",
            "headers": [(b"host", b"sub.example")],
            "state": {"tls_hostname": "sub.example"},
            "query_string": b"target=clash",
        }
        send = AsyncMock()
        await self.listener.dispatch(True, scope, AsyncMock(), send)
        self.listener.app.assert_awaited_once()
        self.assertTrue(scope["shion.on_sub"])
        self.listener.app.reset_mock()
        scope["headers"] = [(b"host", b"evil.example")]
        send.reset_mock()
        await self.listener.dispatch(True, scope, AsyncMock(), send)
        self.assertEqual(send.await_args_list[0].args[0]["status"], 404)
        self.listener.app.assert_not_awaited()

    async def test_sni_selects_each_context_and_rejects_unknown_names(self):
        self.listener.tls_map = {host: Mock(hostname=host, context=Mock()) for host in ("panel.example", "sub.example")}
        for host, material in self.listener.tls_map.items():
            connection = SimpleNamespace()
            self.assertIsNone(self.listener.select_context(connection, host.upper(), None))
            self.assertIs(connection.context, material.context)
            self.assertEqual(connection.shion_hostname, host)
        for name in (None, "evil.example"):
            self.assertEqual(self.listener.select_context(Mock(), name, None), ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME)

    async def test_renewal_rejects_new_cross_domain_san(self):
        previous = AccessSetting(
            public_url="https://panel.example",
            subscription_enabled=True,
            subscription_url="https://sub.example",
            https_enabled=True,
            certificate_id="1",
            subscription_certificate_id="2",
            version_id="10",
            subscription_version_id="20",
        ).model_dump()
        original: Any = tls_for("sub.example", "sub.example")
        self.listener.active = (Mock(),)
        self.listener.tls_map = {"sub.example": original}
        state = access.AccessState(None, self.listener, SimpleNamespace(db=None))
        with (
            patch.object(access, "stored", return_value=previous),
            patch.object(access, "persist", AsyncMock()) as persist,
            patch("app.services.identity.audit.record_intent", return_value="20"),
            patch.object(access, "new_id", return_value="21"),
            patch.object(
                access, "material", return_value=("22", tls_for("sub.example", "sub.example", "panel.example"))
            ),
            self.assertRaises(Conflict) as error,
        ):
            await access.renew_certificate(state, "2")
        self.assertEqual(error.exception.code, "subscription_certificate_overlap")
        self.assertIs(self.listener.tls_map["sub.example"], original)
        self.assertEqual(persist.call_args.args[1]["subscription_version_id"], "20")

    async def test_renewal_updates_both_hosts_without_rebinding(self):
        previous = AccessSetting(
            public_url="https://panel.example",
            subscription_enabled=True,
            subscription_url="https://sub.example",
            https_enabled=True,
            certificate_id="1",
            subscription_certificate_id="1",
            version_id="10",
            subscription_version_id="10",
        ).model_dump()
        self.listener.tls_map = {host: Mock() for host in ("panel.example", "sub.example")}
        self.listener.active = (Mock(),)
        certs = SimpleNamespace(db=None)
        state: Any = SimpleNamespace(db=None, listener=self.listener, certificates=certs)
        materials = [tls_for(host, host) for host in self.listener.tls_map]
        for material in materials:
            material.context = Mock()
        with (
            patch.object(
                access,
                "stored",
                AsyncMock(
                    side_effect=[previous, {**previous, "revision": "21", "operation_id": "22", "status": "pending"}]
                ),
            ),
            patch.object(access, "persist", AsyncMock()) as persist,
            patch("app.services.identity.audit.record_intent", AsyncMock(return_value="20")),
            patch(
                "app.services.system.access.material", AsyncMock(side_effect=[("11", m) for m in materials])
            ) as load_material,
            patch.object(self.listener, "verify", AsyncMock()) as verify,
            patch.object(self.listener, "replace", AsyncMock()) as replace,
            patch.object(access, "new_id", side_effect=["21", "22"]),
        ):
            result = await access.renew_certificate(state, "1")
        assert result is not None
        self.assertEqual(result["status"], "applied")
        self.assertEqual(list(self.listener.tls_map.values()), materials)
        self.assertTrue(all(call.args[0] is certs for call in load_material.await_args_list))
        verify.assert_awaited_once()
        replace.assert_not_awaited()
        assert persist.await_args is not None
        saved = persist.await_args.args[1]
        self.assertEqual(saved["subscription_version_id"], "11")
        self.assertEqual(saved["previous_subscription_version_id"], "10")

    async def test_subscription_disabled_by_default_and_validated_when_enabled(self):
        self.listener.active = (Mock(),)
        state = access.AccessState(None, self.listener, SimpleNamespace(db=None))
        # Disabled by default: stored subscription_url is ignored and never isolated.
        disabled = AccessSetting(
            public_url="https://panel.example",
            subscription_enabled=False,
            subscription_url="https://sub.example",
        ).model_dump()
        with patch.object(access, "stored", AsyncMock(return_value=disabled)):
            self.assertEqual(await access.subscription_origin(None), "https://panel.example")
        with (
            patch.object(access, "stored", AsyncMock(return_value=AccessSetting().model_dump())),
            patch.object(access, "persist", AsyncMock()),
            patch.object(access, "get_state", AsyncMock(return_value={})),
            patch.object(access, "new_id", side_effect=["31", "32"]),
        ):
            _, intent, tls = await access.prepare(
                state,
                AccessSettings(
                    public_url="http://panel.example",
                    subscription_enabled=False,
                    subscription_url="https://sub.example",
                ),
                None,
            )
        self.assertEqual(tls, {})
        self.assertFalse(intent["desired"]["subscription_enabled"])
        self.listener.switching = False

        # Enabled: requires non-empty distinct origin matching HTTPS scheme and certificate.
        with patch.object(access, "stored", AsyncMock(return_value=AccessSetting().model_dump())):
            for bad in (
                AccessSettings(public_url="http://panel.example", subscription_enabled=True, subscription_url=""),
                AccessSettings(
                    public_url="http://panel.example",
                    subscription_enabled=True,
                    subscription_url="http://panel.example",
                ),
                AccessSettings(
                    public_url="http://panel.example",
                    subscription_enabled=True,
                    subscription_url="https://sub.example",
                ),
            ):
                with self.assertRaises(Conflict):
                    await access.prepare(state, bad, None)
        with (
            patch.object(access, "stored", AsyncMock(return_value=AccessSetting().model_dump())),
            patch(
                "app.services.system.access.material",
                AsyncMock(
                    side_effect=[("10", SimpleNamespace(hostname="panel.example")), Conflict("missing certificate")]
                ),
            ) as material,
        ):
            with self.assertRaises(Conflict):
                await access.prepare(
                    state,
                    AccessSettings(
                        public_url="https://panel.example",
                        subscription_enabled=True,
                        subscription_url="https://sub.example",
                        https_enabled=True,
                        certificate_id="1",
                    ),
                    None,
                )
            assert material.await_args is not None
            self.assertEqual(material.await_args.args[1], None)

    async def test_certificate_covering_both_hosts_is_rejected(self):
        master, sub = "https://panel.example", "https://sub.example"
        separate = {
            "panel.example": tls_for("panel.example", "panel.example"),
            "sub.example": tls_for("sub.example", "sub.example"),
        }
        self.assertFalse(access.certificate_overlap(separate, master, sub))
        shared = tls_for("panel.example", "panel.example", "sub.example")
        wildcard = tls_for("sub.example", "*.example")
        for tls_map in (
            {"panel.example": shared, "sub.example": shared},  # same certificate on both hosts
            {"panel.example": separate["panel.example"], "sub.example": wildcard},  # subscription cert covers master
            {"panel.example": shared, "sub.example": separate["sub.example"]},  # master cert lists subscription host
        ):
            self.assertTrue(access.certificate_overlap(tls_map, master, sub))
        self.assertFalse(access.certificate_overlap({"panel.example": shared}, master, ""))

        self.listener.active = (Mock(),)
        state = access.AccessState(None, self.listener, SimpleNamespace(db=None))
        with (
            patch.object(access, "stored", AsyncMock(return_value=AccessSetting().model_dump())),
            patch.object(access, "persist", AsyncMock()) as persist,
            patch(
                "app.services.system.access.material",
                AsyncMock(side_effect=[("10", shared), ("11", shared)]),
            ),
        ):
            with self.assertRaises(Conflict) as raised:
                await access.prepare(
                    state,
                    AccessSettings(
                        public_url=master,
                        subscription_enabled=True,
                        subscription_url=sub,
                        https_enabled=True,
                        certificate_id="1",
                        subscription_certificate_id="1",
                    ),
                    None,
                )
        self.assertEqual(raised.exception.code, "subscription_certificate_overlap")
        persist.assert_not_awaited()
        self.assertFalse(self.listener.switching)

    async def test_isolation_warnings_flag_linkable_or_plaintext_subscription_hosts(self):
        def warnings(public_url, subscription_url, tls_map=None, enabled=True):
            value = AccessSetting(
                public_url=public_url, subscription_enabled=enabled, subscription_url=subscription_url
            ).model_dump()
            return access.isolation_warnings(value, tls_map or {})

        self.assertEqual(warnings("https://panel.alpha.com", "https://dl.beta.net"), [])
        self.assertEqual(warnings("https://panel.alpha.com", "https://panel.alpha.com.cn"), [])
        self.assertEqual(warnings("https://panel.alpha.com", "http://sub.alpha.com", enabled=False), [])
        same_site = warnings("https://panel.alpha.com", "https://sub.alpha.com")
        self.assertEqual(len(same_site), 1)
        self.assertIn("alpha.com", same_site[0])
        self.assertIn("a.com.cn", warnings("https://x.a.com.cn", "https://y.a.com.cn")[0])
        self.assertIn("明文", warnings("http://panel.alpha.com", "http://dl.beta.net")[0])
        shared = tls_for("panel.alpha.com", "panel.alpha.com", "dl.beta.net")
        self.assertEqual(
            warnings(
                "https://panel.alpha.com", "https://dl.beta.net", {"panel.alpha.com": shared, "dl.beta.net": shared}
            ),
            [access.CERTIFICATE_OVERLAP],
        )


class MasterRenewalWiringTests(IsolatedAsyncioTestCase):
    async def test_certificate_renewal_hands_access_view_to_master_listener(self):
        from app.services.certificates import service as certificates

        certs: Any = SimpleNamespace(db=object(), listener=object())
        with patch.object(access, "renew_certificate", AsyncMock(return_value=None)) as renew:
            await certificates.renew_master_listener(certs, "1")
        assert renew.await_args is not None
        view = renew.await_args.args[0]
        self.assertIs(view.certificates, certs)
        self.assertIs(view.db, certs.db)
        self.assertIs(view.listener, certs.listener)
