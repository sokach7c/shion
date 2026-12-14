"""Versioned purpose-bound encryption; the root secret must accompany backups."""

import base64
import hashlib
import hmac
import os
from functools import lru_cache
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

PREFIX = b"shion:v1:"
VAULT_KEY_FILENAME = "vault.key"
_root: str | None = None


def configure(secret: str) -> None:
    global _root
    if len(secret) < 32:
        raise ValueError("Encryption root is invalid")
    _root = secret
    cipher.cache_clear()


def resolve_secret_key(data_dir: Path, configured_secret: str) -> str:
    """Use the restored vault root secret from data_dir when present, else configured env secret."""
    key_path = data_dir / VAULT_KEY_FILENAME
    if key_path.is_file() and not key_path.is_symlink():
        restored = key_path.read_bytes().decode("utf-8")
        if len(restored) < 32:
            raise ValueError("data 目录中的恢复密钥 vault.key 无效")
        return restored
    return configured_secret


def persist_secret_key(data_dir: Path, secret: str, configured_secret: str) -> None:
    """Persist a restored root secret inside data_dir so read-only config mounts still work."""
    if len(secret) < 32:
        raise ValueError("Encryption root is invalid")
    key_path = data_dir / VAULT_KEY_FILENAME
    if secret == configured_secret:
        if key_path.exists() and not key_path.is_symlink():
            key_path.unlink()
        return
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp_path = data_dir / f".{VAULT_KEY_FILENAME}.tmp"
    descriptor = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(secret.encode("utf-8"))
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp_path, key_path)


class StorageCipher:
    def __init__(self, secret: str, purpose: str):
        self.prefix = PREFIX + purpose.encode() + b":"
        key = hmac.new(secret.encode(), b"shion/storage/v1/" + purpose.encode(), hashlib.sha256).digest()
        self.cipher = Fernet(base64.urlsafe_b64encode(key))

    def encrypt(self, value: bytes) -> bytes:
        return self.prefix + self.cipher.encrypt(value)

    def decrypt(self, value: bytes) -> bytes:
        if not value.startswith(self.prefix):
            raise InvalidToken("Unsupported ciphertext format or purpose")
        return self.cipher.decrypt(value[len(self.prefix) :])


@lru_cache(maxsize=128)
def cipher(purpose: str) -> StorageCipher:
    if _root is None:
        raise RuntimeError("Persistent encryption is not initialized")
    return StorageCipher(_root, purpose)


def derive_key(purpose: str) -> bytes:
    if _root is None:
        raise RuntimeError("Persistent encryption is not initialized")
    return hmac.new(_root.encode(), b"shion/key/v1/" + purpose.encode(), hashlib.sha256).digest()
