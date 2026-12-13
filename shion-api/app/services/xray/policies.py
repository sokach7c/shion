"""Xray sync errors, authorization boundary, and protocol credentials."""

import base64
import hashlib
import hmac
import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import NotFound
from app.core.database import Database
from app.models import ClientRuntime
from app.schemas.authorization import AuthorizationReceipt
from app.services.xray.config import validate_user_inbound

TERMINAL_SYNC_ERRORS = {
    "ledger_generation_retired",
    "ledger_generation_changed",
    "ledger_sequence_rollback",
    "ledger_recovery_ack_mismatch",
    "ledger_recovery_storage_error",
    "ledger_recovery_limit",
    "ledger_recovery_history_limit",
    "agent_upgrade_required",
    "authorization_policy_limit",
    "authorization_payload_limit",
}

LEDGER_ERRORS = {
    "ledger_generation_retired": "旧账本代次已退役，强制同步无法绕过代次校验",
    "ledger_generation_changed": "账本代次已变更，强制同步无法绕过代次校验",
}
LEDGER_RECOVERY_HINT = (
    "确认没有多节点共用 Token 后，停止 Agent；备份并移走 "
    "/var/lib/shion-agent/xray/state.json 与 /var/lib/shion-agent/xray/usage.db*；"
    "再重启 Agent，由主控下发用量基线恢复。"
)


class AuthorizationProvider(Protocol):
    async def ingest(self, cid: str, data: dict) -> dict | None: ...
    async def compile(self, cid: str, revisions: set[str]) -> dict: ...
    async def receipt(self, session, cid: str) -> AuthorizationReceipt: ...


class AuthorizationState:
    def __init__(self, db: Database, provider: AuthorizationProvider):
        self.db, self.provider = db, provider


async def read_report(db: AsyncSession, cid):
    row = await db.get(ClientRuntime, cid)
    if row is None:
        raise NotFound("客户端运行状态不存在")
    return AuthorizationReceipt.model_validate(row.authorization_receipt)


async def authorization(state: AuthorizationState, cid, *, revisions=()):
    return await state.provider.compile(cid, set(revisions))


async def ingest(state: AuthorizationState, cid, data):
    return await state.provider.ingest(cid, data)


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
