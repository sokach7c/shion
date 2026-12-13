"""现有 Agent securechan-v1 的主控端实现。"""

import base64
import hashlib

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


def encoded(value: bytes) -> str:
    return base64.b64encode(value).decode()


# Agent 主动连接（WebSocket / HTTP 推送）的握手签名 v2 通道名，与 Agent securechan 常量一致。
HANDSHAKE_WEBSOCKET = "websocket"
HANDSHAKE_HTTP_PUSH = "http-push"


def handshake_message(channel: str, agent: bytes, master: bytes) -> bytes:
    """握手签名 v2 的签名内容：绑定 Agent 本次临时公钥与通道，签名只能用于这一次握手。"""
    return b"shion-kx-v2\n" + channel.encode() + b"\n" + agent + master


def push_identity(instance: str, machine: str) -> str:
    return hashlib.sha256(f"{instance}\n{machine}".encode()).hexdigest()


def push_aad(kind: str, identity: str, request: bytes | bytearray | None = None) -> bytes:
    if request is None:
        return f"push-req-v2\nPOST\n{kind}\n{identity}".encode()
    return f"push-resp-v2\nPOST\n{kind}\n{identity}".encode() + request[:9]


def raw(key) -> bytes:
    return key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


class Channel:
    def __init__(self, private, agent: bytes, master: bytes):
        material = HKDF(algorithm=hashes.SHA256(), length=88, salt=agent + master, info=b"securechan-v1").derive(
            private.exchange(X25519PublicKey.from_public_bytes(agent))
        )
        self.tx, self.rx = AESGCM(material[:32]), AESGCM(material[32:64])
        self.tx_nonce, self.rx_nonce = material[64:76], material[76:88]
        self.sequence = 0
        self.high = 0
        self.seen = set()

    @staticmethod
    def nonce(base, sequence):
        return bytes(a ^ b for a, b in zip(base, sequence.to_bytes(12, "big"), strict=True))

    def encrypt(self, data, aad: bytes = b""):
        self.sequence += 1
        return (
            b"\x01"
            + self.sequence.to_bytes(8, "big")
            + self.tx.encrypt(self.nonce(self.tx_nonce, self.sequence), data, aad)
        )

    def decrypt(self, data, aad: bytes = b""):
        if len(data) < 25 or data[0] != 1:
            raise ValueError("无效加密报文")
        seq = int.from_bytes(data[1:9], "big")
        if seq <= 0 or seq <= self.high - 64 or seq in self.seen:
            raise ValueError("重复或过期报文")
        result = self.rx.decrypt(self.nonce(self.rx_nonce, seq), data[9:], aad)
        self.high = max(seq, self.high)
        self.seen = {n for n in self.seen if n > self.high - 64} | {seq}
        return result

    @classmethod
    def exchange(cls, agent):
        private = X25519PrivateKey.generate()
        master = raw(private.public_key())
        return cls(private, agent, master), master
