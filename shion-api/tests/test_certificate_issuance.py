import asyncio
import threading
import time
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from acme import challenges, messages
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from app.common.errors import Invalid
from app.services.certificates import acme, issuer
from app.services.certificates.dns_providers import AliDns, CloudflareDns, DnspodDns, TencentCloudDns
from app.services.system.tasks import TaskFailure


@pytest.mark.parametrize("invalid", [None, "expired", "not_ca", "usage", "depth"])
def test_private_chain_constraints(invalid):
    now = datetime.now(UTC)
    keys = [ec.generate_private_key(ec.SECP256R1()) for _ in range(3)]
    subjects = [x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]) for name in ("example.org", "ca", "root")]
    chain = []
    for index, key in enumerate(keys):
        parent = min(index + 1, 2)
        expires = now - timedelta(days=1) if index == 1 and invalid == "expired" else now + timedelta(days=1)
        builder = (
            x509.CertificateBuilder()
            .subject_name(subjects[index])
            .issuer_name(subjects[parent])
            .public_key(key.public_key())
            .serial_number(index + 1)
            .not_valid_before(now - timedelta(days=2))
            .not_valid_after(expires)
        )
        if index == 0:
            builder = builder.add_extension(x509.SubjectAlternativeName([x509.DNSName("example.org")]), False)
        else:
            builder = builder.add_extension(
                x509.BasicConstraints(
                    not (index == 1 and invalid == "not_ca"), 0 if index == 2 and invalid == "depth" else None
                ),
                True,
            )
            builder = builder.add_extension(
                x509.KeyUsage(
                    True, False, False, False, False, not (index == 1 and invalid == "usage"), False, False, False
                ),
                True,
            )
        chain.append(builder.sign(keys[parent], hashes.SHA256()).public_bytes(serialization.Encoding.PEM).decode())
    private = (
        keys[0]
        .private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        .decode()
    )
    with pytest.raises(Invalid) if invalid else nullcontext():
        issuer.parse_material("".join(chain), private)


def test_dns_reuse_paginates_and_delete_targets_owned_id_only():
    host = "_acme-challenge.example.org"
    cloud = CloudflareDns({"token": "test"})
    ali = AliDns({"access_key_id": "test", "access_key_secret": "test"})
    pod = DnspodDns({"api_id": "test", "api_token": "test"})
    tencent = TencentCloudDns({"secret_id": "test", "secret_key": "test"})
    fixtures = [
        (
            cloud,
            "_zone_id",
            ("example.org", "zone"),
            "_request",
            [{"result_info": {"total_pages": 2}, "result": [{"content": value}]} for value in ("other", "validation")],
            {"result": {"id": "42"}},
        ),
        (
            ali,
            "_zone",
            "example.org",
            "_call",
            [
                {
                    "TotalCount": 51,
                    "DomainRecords": {"Record": [{"RR": "_acme-challenge", "Type": "TXT", "Value": value}]},
                }
                for value in ("other", "validation")
            ],
            {"RecordId": "42"},
        ),
        (
            pod,
            "_zone",
            ("example.org", "zone"),
            "_call",
            [
                {"info": {"record_total": "2"}, "records": [{"type": "TXT", "value": value}]}
                for value in ("other", "validation")
            ],
            {"record": {"id": "42"}},
        ),
        (
            tencent,
            "_zone",
            "example.org",
            "_call",
            [
                {"RecordCountInfo": {"TotalCount": 2}, "RecordList": [{"Type": "TXT", "Value": value}]}
                for value in ("other", "validation")
            ],
            {"RecordId": 42},
        ),
    ]
    for backend, zone_method, zone, method, pages, created in fixtures:
        with (
            patch.object(backend, zone_method, return_value=zone),
            patch.object(backend, method, side_effect=[*pages, *pages, created, {}]) as call,
        ):
            assert backend.upsert_txt(host, "validation") is None
            assert call.call_count == 2
            assert backend.upsert_txt(host, "new") == "42"
            backend.delete_txt(host, "42")
            assert call.call_count == 6 and "42" in str(call.call_args)


@pytest.mark.parametrize("status", [messages.STATUS_VALID, messages.STATUS_PENDING, messages.STATUS_INVALID])
def test_acme_authorizations_and_cleanup(tmp_path, status):
    solver = Mock()
    solver.upsert_txt.side_effect = [None, "owned"]
    client = Mock()
    challenge = Mock(chall=challenges.DNS01(token=b"a" * 16))
    challenge.response_and_validation.return_value = (Mock(), "value")
    authorization = SimpleNamespace(
        body=SimpleNamespace(status=status, identifier=SimpleNamespace(value="example.org"), challenges=[challenge])
    )
    client.new_order.return_value.authorizations = [authorization, authorization]
    client.poll_and_finalize.return_value.fullchain_pem = "ok"
    client.finalize_order.return_value.fullchain_pem = "ok"
    with (
        patch.object(acme, "build_dns", return_value=solver),
        patch.object(acme, "account_session", return_value=nullcontext({})),
        patch.object(acme, "_build_client", return_value=client),
        patch.object(acme, "_ensure_account"),
        patch.object(acme, "_wait_txt_propagation") as wait,
    ):
        with pytest.raises(TaskFailure) if status == messages.STATUS_INVALID else nullcontext():
            acme.obtain(
                root=tmp_path,
                cert_id="1",
                config={"domains": ["example.org"], "email": "ops@example.org"},
                provider="cloudflare",
                credentials={},
                deadline=time.monotonic() + 30,
                cancelled=threading.Event(),
            )
    if status == messages.STATUS_PENDING:
        solver.delete_txt.assert_called_once_with("_acme-challenge.example.org", "owned")
        wait.assert_called_once()
    else:
        solver.upsert_txt.assert_not_called()
        wait.assert_not_called()
    assert client.poll_and_finalize.call_count == int(status == messages.STATUS_PENDING)
    assert client.finalize_order.call_count == int(status == messages.STATUS_VALID)


def test_cancel_joins_acme_worker(tmp_path):
    started, cleaned = threading.Event(), threading.Event()

    def work(*args):
        started.set()
        assert args[-1].wait(3)
        time.sleep(0.02)
        cleaned.set()

    async def cancel():
        task = asyncio.create_task(issuer.issue(tmp_path, "1", {}, "cloudflare", {}))
        assert await asyncio.to_thread(started.wait, 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert cleaned.is_set()

    with patch.object(issuer, "_issue_sync", work):
        asyncio.run(cancel())
