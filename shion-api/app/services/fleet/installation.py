"""生成脚本短链及 S3 临时安装参数，不把凭据写入公开脚本。"""

from __future__ import annotations

import base64
import binascii
import json
import re
import shlex
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

import yaml
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

import app.services.system.storage as _system_storage
from app.common.errors import Conflict, Invalid
from app.services.fleet import clients as clients_service
from app.services.system.storage import StorageError

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.system.storage import StorageState

PUBLIC_RELEASE_KEY = "sdwX0vwQeuhrVmD5d7b6asbGus5i4QDlC0uQCH/Iqhw="
SCRIPT_PATH = "/api/v1/remote/agent.sh"


async def release(state: StorageState):
    try:
        options = await _system_storage.client_options(state)
        prefix = options["config"].prefix
        content = await _system_storage.read_object(
            state, options, "/".join(filter(None, [prefix, "latest.json"])), 32768
        )
    except (ValueError, StorageError) as exc:
        raise Conflict(str(exc)) from exc
    try:
        signed = json.loads(content)
        payload = base64.b64decode(signed["payload"], validate=True)
        signature = base64.b64decode(signed["signature"], validate=True)
        Ed25519PublicKey.from_public_bytes(base64.b64decode(PUBLIC_RELEASE_KEY)).verify(
            signature, b"shion-agent-release\n" + payload
        )
        manifest = json.loads(payload)
        if not isinstance(manifest["version"], str) or not re.fullmatch(r"v?\d+\.\d+\.\d+", manifest["version"]):
            raise ValueError("版本无效")
        for arch in ("amd64", "arm64"):
            item = manifest["files"][arch]
            if not isinstance(item["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
                raise ValueError("摘要无效")
            if type(item["size"]) is not int or not 0 < item["size"] <= 1024**3:
                raise ValueError("大小无效")
            key = item["key"]
            if (
                not isinstance(key, str)
                or not key
                or key.startswith("/")
                or "\\" in key
                or any(part in {"", ".", ".."} for part in key.split("/"))
                or any(ord(c) < 32 for c in key)
            ):
                raise ValueError("路径无效")
        return options, signed, manifest
    except InvalidSignature as exc:
        raise Conflict("Agent 发布清单签名校验失败，请确认发布签名密钥与 Agent 内置公钥配套") from exc
    except (ValueError, KeyError, TypeError, binascii.Error) as exc:
        raise Conflict("Agent latest.json 格式或内容无效，请使用 scripts/build.sh 发布签名安装包") from exc


async def installation(state: ClientState, storage, server_id: str, origin: str):

    row = await clients_service.get(state, server_id)
    config = await _system_storage.configuration(storage)
    if not _system_storage.configured(config):
        raise Conflict("请先配置 Agent 安装包的 S3 发布源")
    if not row.enabled:
        raise Conflict("服务器接入已停用，请先启用再生成安装命令")
    url = origin + SCRIPT_PATH
    token = clients_service.agent_token(state, row)
    args = shlex.join(["-I", f"--token={token}"])
    return {"command": f"curl -fsSL {shlex.quote(url)} | bash -s -- {args}", "script_url": url}


async def bootstrap(state: ClientState, storage, master_public_key, token, origin, arch):
    row = await clients_service.authenticate(state, token)
    if arch not in {"amd64", "arm64"}:
        raise Invalid("仅支持 amd64 / arm64 架构")
    options, signed, manifest = await release(storage)
    key = "/".join(filter(None, [options["config"].prefix, manifest["files"][arch]["key"]]))
    try:
        download_url = await _system_storage.download_url(storage, options, key)
    except StorageError as exc:
        raise Conflict(str(exc)) from exc
    config = {
        "master_url": origin,
        "master_public_key": master_public_key,
        "token": token,
        "connection_mode": row.connection_mode,
        "listen_port": "23889",
        "hide_port_on_ws": True,
    }
    return {
        "release": signed,
        "config": yaml.safe_dump(config, allow_unicode=True, sort_keys=False),
        "arch": arch,
        "download_url": download_url,
        "expires_at": (datetime.now(UTC) + timedelta(seconds=1800)).isoformat(),
    }


def shell_bootstrap(data):
    """Fixed, non-executable line protocol; arbitrary strings are Base64 encoded."""

    def encode(value):
        return base64.b64encode(value.encode()).decode()

    return "\n".join(
        (
            "shion-bootstrap-v1",
            data["arch"],
            data["release"]["payload"],
            data["release"]["signature"],
            encode(data["config"]),
            encode(data["download_url"]),
            "",
        )
    )


def script(origin):
    body = Path(__file__).resolve().parents[2].joinpath("resources/agent-bootstrap.sh").read_text()
    return (
        "#!/usr/bin/env bash\nset +x\n"
        + f"SHION_ORIGIN={shlex.quote(origin)}\nSHION_RELEASE_KEY={shlex.quote(PUBLIC_RELEASE_KEY)}\n"
        + body
    )
