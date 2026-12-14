"""Xray sync errors, authorization boundary, and protocol credentials."""

import base64
import hashlib
import hmac
import uuid
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import Database
from app.models.plans import ClientAuthorization
from app.models.storage_types import utc_timestamp
from app.schemas.authorization import AuthorizationReceipt
from app.schemas.ids import canonical_id
from app.services.xray.config import validate_user_inbound

TERMINAL_SYNC_ERRORS = {
    "authorization_policy_limit",
    "authorization_payload_limit",
}


class AuthorizationProvider(Protocol):
    async def ingest(self, cid: str, data: dict) -> None: ...
    async def compile(self, cid: str) -> dict: ...
    async def receipt(self, session, cid: str) -> AuthorizationReceipt: ...


class AuthorizationState:
    def __init__(self, db: Database, provider: AuthorizationProvider):
        self.db, self.provider = db, provider


async def read_report(db: AsyncSession, cid):
    row = (
        await db.execute(
            select(ClientAuthorization.revision, ClientAuthorization.digest, ClientAuthorization.report).where(
                ClientAuthorization.client_id == cid
            )
        )
    ).one_or_none()
    if row is None:
        return AuthorizationReceipt()
    return AuthorizationReceipt(revision=row.revision, digest=row.digest, report=row.report)


async def authorization(state: AuthorizationState, cid):
    return await state.provider.compile(cid)


def needs_baseline(grant: dict, payload: dict) -> bool:
    # The revision covers policy terms only. A lower durable report still needs a full grant.
    usage = payload.get("usage", {})
    days = usage.get("client_traffic_days", {})
    baseline = grant.get("client_traffic", {}).get("baseline_days", {})
    if any(days.get(day) != counts for day, counts in baseline.items()):
        return True
    records = {(row["user_uuid"], row["inbound_id"]): row for row in usage.get("records", [])}
    for inbound in grant["entries"]:
        for policy in inbound["policies"]:
            row = records.get((policy["user_uuid"], policy["inbound_id"]))
            if not row or row["reset_sequence"] != policy["reset_sequence"]:
                return True
            if utc_timestamp(row["period_start"]) != policy["baseline_period_start"] or any(
                row[key] != policy["baseline_" + key] for key in ("uplink", "downlink", "billed_bytes")
            ):
                return True
    return False


def negotiated_grant(grant: dict, payload: dict) -> dict:
    known = payload.get("known_authorization_revision")
    if not isinstance(known, str) or known != grant["revision"]:
        return grant
    try:
        if canonical_id(known) != known:
            return grant
    except ValueError:
        return grant
    if needs_baseline(grant, payload):
        return grant
    return {
        "revision": known,
        "lease_only": True,
        "offline_tolerance_seconds": grant["offline_tolerance_seconds"],
        "offline_action": grant["offline_action"],
    }


async def ingest(state: AuthorizationState, cid, data):
    await state.provider.ingest(cid, data)


ROUTE_IDENTITY = "shion-route"


def client_credential(key: bytes, identity: str, version: int, email: str, inbound: dict) -> dict:
    protocol = inbound["protocol"]
    secret = hmac.new(key, f"{identity}:{protocol}:{version}".encode(), hashlib.sha256).hexdigest()
    if protocol in {"vless", "vmess"}:
        data = {"id": str(uuid.UUID(hex=secret[:32], version=4)), "email": email}
        if protocol == "vless" and inbound.get("flow"):
            validate_user_inbound(inbound)
            data["flow"] = inbound["flow"]
        return data
    if protocol in {"mixed", "http"}:
        return {"user": email, "pass": secret, "email": email}
    if protocol == "shadowsocks":
        method = inbound["ss"]["method"]
        if method.startswith("2022-"):
            size = 16 if "128" in method else 32
            secret_bytes = hmac.new(key, f"ss-key:{method}:{identity}:{version}".encode(), hashlib.sha256).digest()
            return {"password": base64.b64encode(secret_bytes[:size]).decode(), "email": email}
        return {"method": method, "password": secret, "email": email}
    return {"password" if protocol == "trojan" else "auth": secret, "email": email}


def route_credential(key: bytes, cid: str, inbound: dict) -> dict:
    identity = f"{ROUTE_IDENTITY}:{cid}:{inbound['id']}"
    return client_credential(key, identity, inbound.get("routeGeneration", 1), ROUTE_IDENTITY, inbound)


def server_credential(credential: dict) -> dict:
    # UDP/443 is an outbound option; the inbound accepts only Vision.
    if credential.get("flow") == "xtls-rprx-vision-udp443":
        return {**credential, "flow": "xtls-rprx-vision"}
    return credential
