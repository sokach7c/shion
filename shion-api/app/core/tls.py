"""Ephemeral PEM loading and verified local TLS probes."""

from __future__ import annotations

import asyncio
import os
import ssl
import tempfile
from dataclasses import dataclass
from ipaddress import ip_address
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding


@dataclass(frozen=True)
class TLSMaterial:
    context: ssl.SSLContext
    fullchain: str
    hostname: str
    expired: bool = False
    ip_san: bool = False


def load_tls(fullchain: str, private_key: str, hostname: str, *, expired: bool = False) -> TLSMaterial:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    # A private temporary directory plus exclusive 0600 files; never persist decrypted keys.
    with tempfile.TemporaryDirectory(prefix="shion-tls-") as directory:
        paths = [Path(directory) / name for name in ("fullchain.pem", "key.pem")]
        for path, value in zip(paths, (fullchain, private_key), strict=True):
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as stream:
                stream.write(value)
        context.load_cert_chain(paths[0], paths[1])
    try:
        address = ip_address(hostname)
    except ValueError:
        ip_san = False
    else:
        leaf = x509.load_pem_x509_certificate(fullchain.encode())
        san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        ip_san = address in san.get_values_for_type(x509.IPAddress)
    return TLSMaterial(context, fullchain, hostname.encode("idna").decode().lower(), expired, ip_san)


def client_context(fullchain: str) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_verify_locations(cadata=fullchain)
    # Trust the selected certificate, including imported/self-signed leaf certificates.
    context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    context.hostname_checks_common_name = False
    return context


async def probe(host: str, port: int, tls: TLSMaterial | None = None):
    context = client_context(tls.fullchain) if tls else None
    if tls and tls.expired and context:
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    async with asyncio.timeout(4):
        reader, writer = await asyncio.open_connection(
            host,
            port,
            ssl=context,
            server_hostname=tls.hostname if tls else None,
        )
        try:
            if tls:
                peer = writer.get_extra_info("ssl_object")
                expected = x509.load_pem_x509_certificate(tls.fullchain.encode()).public_bytes(Encoding.DER)
                if peer is None or peer.getpeercert(binary_form=True) != expected:
                    raise RuntimeError("Listener certificate version does not match")
            writer.write(b"GET /_shion_health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            await writer.drain()
            status = await reader.readline()
            if not status.startswith(b"HTTP/1.1 200 "):
                raise RuntimeError("Listener health check failed")
        finally:
            writer.close()
            await writer.wait_closed()


async def probe_local_tls(host: str, port: int, hostname: str):
    """Loopback readiness probe when the single listener port is serving TLS."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    async with asyncio.timeout(4):
        reader, writer = await asyncio.open_connection(
            host,
            port,
            ssl=context,
            server_hostname=hostname.encode("idna").decode().lower(),
        )
        try:
            writer.write(b"GET /_shion_health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            await writer.drain()
            status = await reader.readline()
            if not status.startswith(b"HTTP/1.1 200 "):
                raise RuntimeError("Listener TLS health check failed")
        finally:
            writer.close()
            await writer.wait_closed()
