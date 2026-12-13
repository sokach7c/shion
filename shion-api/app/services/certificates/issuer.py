"""证书解析、主监听 TLS 校验与进程内 ACME DNS-01；调用方负责串行任务与加密持久化。"""

from __future__ import annotations

import asyncio
import re
import time
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from threading import Event
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from cryptography import x509
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from loguru import logger

from app.common.errors import Conflict, Invalid
from app.core.logging import redact
from app.core.tls import load_tls
from app.models import Certificate, CertificateVersion
from app.models.storage_types import utc_timestamp
from app.schemas.certificates import normalize_local_domains
from app.services.certificates import acme
from app.services.system.tasks import TaskFailure

if TYPE_CHECKING:
    from app.services.certificates.service import CertificateState


def parse_material(fullchain, private_key, *, allow_expired=False):
    try:
        if re.search(r"-----BEGIN (?!CERTIFICATE-----)", fullchain):
            raise ValueError()
        chain = x509.load_pem_x509_certificates(fullchain.encode())
        leaf = chain[0]
        key = serialization.load_pem_private_key(private_key.encode(), password=None)
        encoding, form = serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        if leaf.public_key().public_bytes(encoding, form) != key.public_key().public_bytes(encoding, form):
            raise ValueError()
        san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        names = normalize_local_domains(san.get_values_for_type(x509.DNSName))
        ips = [str(ip) for ip in san.get_values_for_type(x509.IPAddress)]
        if not names and not ips:
            raise ValueError()
        now = datetime.now(UTC)
        if any(
            now < cert.not_valid_before_utc or (not allow_expired and now >= cert.not_valid_after_utc) for cert in chain
        ):
            raise ValueError()
        depth = 0
        for child, issuer in zip(chain, chain[1:]):
            child.verify_directly_issued_by(issuer)
            constraints = issuer.extensions.get_extension_for_class(x509.BasicConstraints).value
            if not constraints.ca or (constraints.path_length is not None and depth > constraints.path_length):
                raise ValueError()
            if any(isinstance(ext.value, x509.KeyUsage) and not ext.value.key_cert_sign for ext in issuer.extensions):
                raise ValueError()
            if issuer.subject != issuer.issuer:
                depth += 1
        return {
            "fullchain": b"".join(cert.public_bytes(serialization.Encoding.PEM) for cert in chain).decode(),
            "private_key": key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
            ).decode(),
            "domains": names,
            "ip_addresses": ips,
            "issuer": leaf.issuer.rfc4514_string(),
            "issued_at": utc_timestamp(leaf.not_valid_before_utc),
            "expires_at": utc_timestamp(leaf.not_valid_after_utc),
        }
    except (ValueError, TypeError, IndexError, UnsupportedAlgorithm, InvalidSignature, x509.ExtensionNotFound):
        raise Invalid(
            "证书/私钥无效、不匹配、已过期或尚未生效；证书必须包含 DNS 或 IP SAN，证书链按叶证书到签发者顺序排列",
            code="certificate_material_invalid",
        ) from None


def _issue_sync(root, cert_id, config, provider, credentials, proxy, deadline, cancelled):
    environment = "staging" if config["staging"] else "production"
    try:
        fullchain, private_key = acme.obtain(
            root=root,
            cert_id=str(cert_id),
            config=config,
            provider=provider,
            credentials=credentials,
            proxy=proxy,
            deadline=deadline,
            cancelled=cancelled,
        )
    except TaskFailure as exc:
        try:
            cause = exc.__cause__
            extra = ""
            if cause is not None:
                extra = f" | {type(cause).__name__}: {redact(str(cause))}"
            acme.archive_failure_text(
                root,
                str(cert_id),
                environment,
                f"{exc.code}: {exc.detail}{extra}",
            )
        except Exception as archive_error:
            logger.warning("ACME 失败记录归档失败：证书={}，异常={}", cert_id, type(archive_error).__name__)
        raise
    except Exception as exc:
        message = redact(str(exc)) if str(exc) else type(exc).__name__
        logger.opt(exception=True).error("ACME 签发异常：证书={}，原因={}", cert_id, message)
        try:
            acme.archive_failure_text(root, str(cert_id), environment, message)
        except Exception as archive_error:
            logger.warning("ACME 失败记录归档失败：证书={}，异常={}", cert_id, type(archive_error).__name__)
        raise TaskFailure(
            "acme_issue_failed",
            "ACME 签发失败，请检查 DNS 凭据、域名区域与 ACME 服务状态；旧证书已保留",
        ) from exc

    material = parse_material(fullchain, private_key)
    if set(material["domains"]) != set(config["domains"]):
        raise TaskFailure(
            "certificate_domain_mismatch",
            "签发域名与配置不匹配，未替换现有证书；请核对域名列表后重新签发",
        )
    return material


async def issue(root, cert_id, config, provider, credentials, proxy=None):
    cancelled = Event()
    worker = asyncio.create_task(
        asyncio.to_thread(
            _issue_sync, root, cert_id, config, provider, credentials, proxy, time.monotonic() + 1200, cancelled
        )
    )
    try:
        async with asyncio.timeout(1200):
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                cancelled.set()
                done = asyncio.gather(worker, return_exceptions=True)
                while not done.done():
                    try:
                        await asyncio.shield(done)
                    except asyncio.CancelledError:
                        continue
                raise
    except TimeoutError as exc:
        logger.error("证书签发超时：证书={}", cert_id)
        raise TaskFailure(
            "certificate_issue_timeout",
            "证书签发超时，请检查 DNS 传播等待、网络代理和 ACME 服务状态；旧证书已保留",
        ) from exc


def self_signed(config):
    import ipaddress

    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Shion self-signed")])
    now = datetime.now(UTC)
    san = [x509.DNSName(name) for name in config["domains"]] + [
        x509.IPAddress(ipaddress.ip_address(ip)) for ip in config["ip_addresses"]
    ]
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=config["validity_days"]))
        .add_extension(x509.SubjectAlternativeName(san), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(key, hashes.SHA256())
    )
    return parse_material(
        cert.public_bytes(serialization.Encoding.PEM).decode(),
        key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ).decode(),
    )


def matches_hostname(leaf, hostname):
    try:
        names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    except x509.ExtensionNotFound:
        return False
    try:
        return ip_address(hostname) in names.get_values_for_type(x509.IPAddress)
    except ValueError:
        host = hostname.encode("idna").decode().lower()
        for name in names.get_values_for_type(x509.DNSName):
            name = name.lower()
            if host == name or (name.startswith("*.") and host.split(".", 1)[-1] == name[2:] and "." in host):
                return True
        return False


async def material(state: CertificateState, cid, public_url, version_id=None, *, allow_expired=False):

    async with state.db.session() as session:
        cert = await session.get(Certificate, cid) if cid else None
        if not cert or not cert.current_version_id:
            raise Conflict("请选择已签发且非测试环境的证书")
        version = await session.get(CertificateVersion, version_id or cert.current_version_id)
        if not version or version.certificate_id != cid:
            raise Conflict("证书版本不存在或不属于所选证书")
        if version.staging:
            raise Conflict("请选择非测试环境签发的证书版本")
        payload = version.material
        vid = version.id
    parse_material(payload["fullchain"], payload["private_key"], allow_expired=allow_expired)
    leaf = x509.load_pem_x509_certificate(payload["fullchain"].encode())
    hostname = urlsplit(public_url).hostname
    if not hostname or not matches_hostname(leaf, hostname):
        raise Conflict("证书 SAN 未覆盖公共地址的域名或 IP")
    expired = allow_expired and datetime.now(UTC) >= leaf.not_valid_after_utc
    if expired:
        logger.warning("主控证书已过期，仅恢复原 TLS 监听以等待续签或人工更换：证书={}，版本={}", cid, vid)
    return vid, load_tls(payload["fullchain"], payload["private_key"], hostname, expired=expired)
