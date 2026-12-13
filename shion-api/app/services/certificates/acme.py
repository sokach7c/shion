"""In-process Let's Encrypt DNS-01 client and encrypted ACME account storage."""

from __future__ import annotations

import json
import os
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from threading import Event

import httpx
from acme import challenges, crypto_util, messages
from acme.client import ClientNetwork, ClientV2
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from josepy.jwk import JWKRSA
from loguru import logger

from app.core.logging import redact
from app.core.vault import cipher
from app.services.certificates.dns_providers import build as build_dns
from app.services.system.tasks import TaskFailure

LIMIT = 128 * 1024 * 1024


def purpose(cert_id, environment):
    return f"acme.{cert_id}.{environment}"


def _atomic_write(destination: Path, payload: bytes):
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, name = tempfile.mkstemp(prefix=".vault-", dir=destination.parent)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, destination)
        directory = os.open(destination.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(name).unlink(missing_ok=True)


_ACCOUNT_FIELDS = ("version", "email", "directory_url", "account_key_pem", "registration_uri", "registration_body")


def save_account(state: dict, destination: Path, domain: str):
    payload = {key: state[key] for key in _ACCOUNT_FIELDS if key in state}
    clear = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    if len(clear) > LIMIT:
        raise ValueError("ACME account exceeds snapshot budget")
    encrypted = cipher(domain).encrypt(clear)
    _atomic_write(destination, encrypted)


def load_account(source: Path, domain: str) -> dict | None:
    if not source.exists():
        return None
    if source.stat().st_size > LIMIT * 2:
        raise ValueError("ACME snapshot exceeds budget")
    clear = cipher(domain).decrypt(source.read_bytes())
    if len(clear) > LIMIT:
        raise ValueError("ACME state exceeds snapshot budget")
    payload = json.loads(clear.decode())
    if payload.get("version") != 1 or not payload.get("account_key_pem"):
        raise ValueError("Invalid ACME account")
    return payload


def archive_failure_text(root: Path, cert_id: str, environment: str, text: str):
    """封存脱敏失败摘要，不含 DNS 凭据与账户私钥。"""
    if not text.strip():
        return
    clear = text.encode("utf-8", errors="replace")
    if len(clear) > 64 * 1024:
        clear = clear[-64 * 1024 :]
    encrypted = cipher("acme.failed").encrypt(clear)
    destination = root / cert_id / f"{environment}.failed.vault"
    _atomic_write(destination, encrypted)


@contextmanager
def account_session(root: Path, cert_id: str, environment: str):
    """Load mutable account state; persist only on successful exit."""
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    snapshot = root / cert_id / (environment + ".vault")
    domain = purpose(cert_id, environment)
    state = load_account(snapshot, domain) or {}
    failed = False
    try:
        yield state
    except BaseException:
        failed = True
        raise
    finally:
        if not failed and state.get("account_key_pem"):
            save_account(state, snapshot, domain)


DIRECTORY = {
    False: "https://acme-v02.api.letsencrypt.org/directory",
    True: "https://acme-staging-v02.api.letsencrypt.org/directory",
}
USER_AGENT = "shion-acme/0.1"
# 公共 DoH：国内优先，确认 TXT 可见后再通知 LE。超时要短，避免把传播窗口耗在连不上的解析器上。
_DOH_ENDPOINTS = (
    "https://dns.alidns.com/resolve",
    "https://doh.pub/dns-query",
    "https://cloudflare-dns.com/dns-query",
    "https://dns.google/resolve",
)
_DOH_TIMEOUT = 2.5


def _normalize_txt(value: str) -> str:
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1]
    return text


def _public_txt_values(name: str, *, proxy: str | None, remaining_time) -> set[str] | None:
    """Query public DoH for TXT values. None = all resolvers unreachable (inconclusive)."""
    host = name.strip(".").lower()
    try:
        with httpx.Client(
            timeout=_DOH_TIMEOUT, proxy=proxy, trust_env=False, headers={"Accept": "application/dns-json"}
        ) as client:
            for endpoint in _DOH_ENDPOINTS:
                try:
                    response = client.get(
                        endpoint, params={"name": host, "type": "TXT"}, timeout=min(_DOH_TIMEOUT, remaining_time())
                    )
                    payload = response.json()
                except (httpx.HTTPError, ValueError, TypeError):
                    continue
                # RFC 8484 JSON: Status 0=NOERROR, 3=NXDOMAIN；能解析即视为结论性结果。
                status = payload.get("Status")
                if status not in (0, 3, "0", "3"):
                    continue
                seen: set[str] = set()
                for item in payload.get("Answer") or []:
                    if int(item.get("type") or 0) != 16:
                        continue
                    data = item.get("data")
                    if isinstance(data, str) and data.strip():
                        seen.add(_normalize_txt(data))
                return seen
    except httpx.HTTPError:
        return None
    return None


def _wait_txt_propagation(
    presented: list[tuple[str, str]],
    *,
    wait_seconds: int,
    cert_id: str,
    proxy: str | None,
    cancelled: Event,
    remaining_time,
) -> None:
    """Poll public DNS until every written TXT is visible, or wait_seconds elapses."""
    if wait_seconds <= 0:
        return
    deadline = time.monotonic() + wait_seconds
    logger.info(
        "等待 DNS 传播：证书={}，最长={}s，记录数={}",
        cert_id,
        wait_seconds,
        len(presented),
    )
    doh_unreachable = False
    last_missing: list[str] = [name for name, _ in presented]
    while True:
        remaining = min(remaining_time(), deadline - time.monotonic())
        if remaining <= 0:
            break
        if doh_unreachable:
            logger.info(
                "DNS 盲等中：证书={}，剩余约{}s（公共 DoH 不可达，无法本地确认）", cert_id, max(1, int(remaining))
            )
            cancelled.wait(min(10.0, remaining))
            continue

        missing: list[tuple[str, str]] = []
        inconclusive = 0
        for record_name, validation in presented:
            remaining_time()
            values = _public_txt_values(record_name, proxy=proxy, remaining_time=remaining_time)
            if values is None:
                inconclusive += 1
                missing.append((record_name, validation))
                continue
            if validation not in values:
                missing.append((record_name, validation))
        if not missing:
            logger.info("DNS TXT 已在公共解析可见：证书={}，开始通知 ACME", cert_id)
            return
        if inconclusive == len(presented):
            doh_unreachable = True
            logger.warning(
                "公共 DoH 不可达，改为盲等 {}s 后通知 ACME：证书={}（主控需能访问 dns.alidns.com/doh.pub 才能本地确认）",
                max(1, int(remaining)),
                cert_id,
            )
            continue
        last_missing = sorted({name for name, _ in missing})
        logger.info(
            "DNS 传播未完成：证书={}，缺少={}，剩余约{}s",
            cert_id,
            ",".join(last_missing),
            max(1, int(remaining)),
        )
        cancelled.wait(min(5.0, remaining, remaining_time()))

    if doh_unreachable:
        logger.warning("DNS 盲等结束，继续通知 ACME：证书={}", cert_id)
        return
    raise TaskFailure(
        "dns_challenge_failed",
        "DNS-01 传播超时：公共解析仍未读到 _acme-challenge TXT。"
        f"请确认记录已写入且等待足够（当前 {wait_seconds}s），域名={','.join(last_missing)}",
    )


def _pem_private_key(key) -> str:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()


def _load_account_key(pem: str):
    key = serialization.load_pem_private_key(pem.encode(), password=None)
    return JWKRSA(key=key)


def _new_account_key():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return JWKRSA(key=key), _pem_private_key(key)


def _build_client(directory_url: str, account_key, remaining_time):
    class IssueNetwork(ClientNetwork):
        def _send_request(self, method, url, *args, **kwargs):
            kwargs["timeout"] = min(30, remaining_time())
            return super()._send_request(method, url, *args, **kwargs)

    net = IssueNetwork(account_key, user_agent=USER_AGENT)
    try:
        directory = messages.Directory.from_json(net.get(directory_url).json())
    except Exception as exc:
        raise TaskFailure("acme_issue_failed", "无法连接 ACME 目录服务，请检查网络与代理") from exc
    return ClientV2(directory, net)


def _registration_body(regr: messages.RegistrationResource) -> dict:
    """Persist JSON-safe registration fields only; account key lives in account_key_pem."""
    raw = regr.body.to_json()
    raw.pop("key", None)
    return raw


def _store_account(state: dict, *, email: str, directory_url: str, regr: messages.RegistrationResource):
    state["version"] = 1
    state["email"] = email
    state["directory_url"] = directory_url
    state["registration_uri"] = regr.uri
    state["registration_body"] = _registration_body(regr)


def _ensure_account(client: ClientV2, state: dict, email: str, directory_url: str):
    if state.get("registration_uri") and state.get("account_key_pem"):
        body = state.get("registration_body") or {"termsOfServiceAgreed": True}
        if isinstance(body, dict) and email and "contact" not in body:
            body = {**body, "contact": [f"mailto:{email}"]}
        regr = messages.RegistrationResource(
            body=messages.Registration.from_json(body),
            uri=state["registration_uri"],
        )
        try:
            regr = client.query_registration(regr)
            client.net.account = regr
            _store_account(state, email=email, directory_url=directory_url, regr=regr)
            return regr
        except Exception as exc:
            logger.warning("ACME 账户恢复失败，将重新注册：异常={}", type(exc).__name__)

    try:
        regr = client.new_account(messages.NewRegistration.from_data(email=email, terms_of_service_agreed=True))
    except Exception as exc:
        raise TaskFailure("acme_account_failed", "ACME 账户注册失败，请检查邮箱与 ACME 服务状态") from exc
    client.net.account = regr
    _store_account(state, email=email, directory_url=directory_url, regr=regr)
    return regr


def obtain(
    *,
    root,
    cert_id: str,
    config: dict,
    provider: str,
    credentials: dict,
    deadline: float,
    cancelled: Event,
    proxy: str | None = None,
) -> tuple[str, str]:
    """Return (fullchain_pem, private_key_pem). Sync; caller should use to_thread."""
    staging = bool(config.get("staging"))
    environment = "staging" if staging else "production"
    directory_url = DIRECTORY[staging]
    email = config["email"]
    domains = list(config["domains"])
    wait_seconds = int(config.get("propagation_seconds") or 60)
    solver = build_dns(provider, credentials, proxy=proxy)
    presented: list[tuple[str, str]] = []
    created: list[tuple[str, str]] = []

    def remaining_time():
        remaining = deadline - time.monotonic()
        if cancelled.is_set() or remaining <= 0:
            raise TaskFailure("certificate_issue_timeout", "证书签发超时或已取消")
        return remaining

    solver.remaining_time = remaining_time
    with account_session(root, str(cert_id), environment) as state:
        if state.get("account_key_pem"):
            account_key = _load_account_key(state["account_key_pem"])
        else:
            account_key, account_pem = _new_account_key()
            state["account_key_pem"] = account_pem

        remaining_time()
        client = _build_client(directory_url, account_key, remaining_time)
        remaining_time()
        _ensure_account(client, state, email, directory_url)
        # 账户一旦在 CA 侧创建成功就落盘，避免签发后续失败时反复 newAccount 触发限速。
        if state.get("account_key_pem") and state.get("registration_uri"):
            save_account(
                state,
                root / str(cert_id) / (environment + ".vault"),
                purpose(str(cert_id), environment),
            )

        cert_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cert_key_pem = _pem_private_key(cert_key)
        csr_pem = crypto_util.make_csr(cert_key_pem.encode(), domains)
        remaining_time()

        try:
            order = client.new_order(csr_pem)
        except Exception as exc:
            message = redact(str(exc)) if str(exc) else type(exc).__name__
            logger.opt(exception=True).error(
                "创建 ACME 订单失败：证书={}，域名={}，原因={}",
                cert_id,
                ",".join(domains),
                message,
            )
            raise TaskFailure("acme_issue_failed", "创建 ACME 订单失败，请稍后重试") from exc

        try:
            authorizations = list(getattr(order, "authorizations", None) or [])
            pending: list[tuple[messages.ChallengeBody, challenges.ChallengeResponse, str]] = []
            for authz in authorizations:
                remaining_time()
                if authz.body.status == messages.STATUS_VALID:
                    continue
                if authz.body.status != messages.STATUS_PENDING:
                    raise TaskFailure("acme_issue_failed", f"ACME 授权状态异常：{authz.body.status}")
                domain = authz.body.identifier.value
                challenge = next(
                    (item for item in authz.body.challenges if isinstance(item.chall, challenges.DNS01)),
                    None,
                )
                if challenge is None:
                    raise TaskFailure("acme_issue_failed", "ACME 未提供 DNS-01 挑战")
                response, validation = challenge.response_and_validation(client.net.key)
                record_name = challenge.chall.validation_domain_name(domain)
                try:
                    record_id = solver.upsert_txt(record_name, validation)
                    if record_id is not None:
                        created.append((record_name, record_id))
                except TaskFailure:
                    raise
                except Exception as exc:
                    raise TaskFailure("dns_challenge_failed", "写入 DNS TXT 记录失败，请检查凭据与区域") from exc
                presented.append((record_name, validation))
                pending.append((challenge, response, record_name))
                logger.info("DNS-01 已写入：证书={}，记录={}", cert_id, record_name)

            # 必须先确认传播再 answer：LE 在 answer 后会立刻查 TXT，过早通知会得到 NXDOMAIN。
            if pending:
                _wait_txt_propagation(
                    presented,
                    wait_seconds=wait_seconds,
                    cert_id=cert_id,
                    proxy=proxy,
                    cancelled=cancelled,
                    remaining_time=remaining_time,
                )
            for challenge, response, record_name in pending:
                remaining_time()
                logger.info("通知 ACME 挑战完成：证书={}，记录={}", cert_id, record_name)
                client.answer_challenge(challenge, response)

            # acme.ClientV2.poll_and_finalize 内部用 naive datetime.now() 比较，必须同为 naive。
            finalize_by = datetime.now() + timedelta(seconds=remaining_time())
            try:
                finalize = client.poll_and_finalize if pending else client.finalize_order
                order = finalize(order, deadline=finalize_by)
            except Exception as exc:
                message = redact(str(exc)) if str(exc) else type(exc).__name__
                logger.opt(exception=True).error("证书签发失败（ACME finalize）：证书={}，原因={}", cert_id, message)
                detail = "ACME 签发失败，请检查 DNS 传播等待、凭据与域名区域；旧证书已保留"
                lowered = str(exc).lower()
                if "nxdomain" in lowered or "dns-01" in lowered or "dns problem" in lowered:
                    detail = (
                        "DNS-01 校验失败：Let's Encrypt 未查到 _acme-challenge TXT（NXDOMAIN 或记录未生效）。"
                        "请确认域名在所选 DNS 凭据的区域内、传播等待足够，然后重试"
                    )
                    raise TaskFailure("dns_challenge_failed", detail) from exc
                raise TaskFailure("acme_issue_failed", detail) from exc

            remaining_time()
            fullchain = order.fullchain_pem
            if not fullchain:
                logger.error("证书签发失败：证书={}，ACME 未返回证书链", cert_id)
                raise TaskFailure("acme_issue_failed", "ACME 未返回证书链")
            logger.info(
                "证书签发成功：证书={}，域名={}，环境={}",
                cert_id,
                ",".join(domains),
                environment,
            )
            return fullchain, cert_key_pem
        finally:
            solver.remaining_time = None
            for record_name, record_id in created:
                try:
                    solver.delete_txt(record_name, record_id)
                except Exception as exc:
                    logger.warning(
                        "清理 DNS TXT 失败：证书={}，记录={}，异常={}",
                        cert_id,
                        record_name,
                        type(exc).__name__,
                    )
