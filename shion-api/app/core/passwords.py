from __future__ import annotations

import hashlib
import hmac
import secrets


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt:16384:8:1:{salt.hex()}:{digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    algorithm, n, r, p, salt, digest = stored.split(":")
    if (algorithm, n, r, p) != ("scrypt", "16384", "8", "1"):
        raise ValueError("密码散列格式无效")
    expected = bytes.fromhex(digest)
    provided = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
    return hmac.compare_digest(provided, expected)
