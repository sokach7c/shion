"""Pull handshake and HTTP proof contracts shared with the Go Agent."""

import base64
import copy
import hashlib
import time

import httpx
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from sqlalchemy.orm import Session

from app.common.errors import Unauthorized
from app.models import Client
from app.services.fleet import clients
from app.services.fleet.channel import Channel, encoded, raw
from app.services.fleet.transport import PULL_PROOF_AGENT, PULL_PROOF_MASTER, pull_proof
from tests.support import MemoryCase, http_proof, required_row
from tests.test_probe_api import agent_channel as reciprocal


class AgentTransportSecurityTests(MemoryCase):
    async def test_pull_handshake_binds_timestamp_and_route_with_query(self):
        token = "protocol-test-token"
        agent_channel = None
        handshakes = 0

        def handle(request):
            nonlocal agent_channel, handshakes
            if exchange := request.headers.get("X-Key-Exchange"):
                master_text, signature_text, stamp = exchange.split("|")
                master = base64.b64decode(master_text)
                self.assertLess(abs(time.time() - int(stamp)), 5)
                self.transport.identity.public_key().verify(
                    base64.b64decode(signature_text), b"shion-pull-kx-v1\n" + stamp.encode() + b"\n" + master
                )
                self.assertEqual(
                    request.headers["Authorization"],
                    "Shion-Proof " + encoded(pull_proof(token, PULL_PROOF_MASTER, master, stamp.encode())),
                )
                private = X25519PrivateKey.generate()
                agent = raw(private.public_key())
                agent_channel = reciprocal(private, master)
                # The Push helper uses agent=private.public_key, master=peer, as Pull does.
                handshakes += 1
                return httpx.Response(
                    200,
                    json={"ok": True},
                    headers={
                        "X-Key-Exchange": encoded(agent)
                        + "|"
                        + encoded(pull_proof(token, PULL_PROOF_AGENT, master, agent))
                    },
                )
            assert agent_channel is not None
            route = request.method.encode() + b"\n" + request.url.raw_path
            self.assertEqual(agent_channel.decrypt(request.content, b"pull-req-v1\n" + route), b"")
            self.assertEqual(request.url.raw_path, b"/api/v1/agent/info?q=a%2Fb+x")
            return httpx.Response(
                200,
                headers={"X-Encrypted": "1"},
                content=agent_channel.encrypt(b'{"ok":true}', b"pull-resp-v1\n" + route),
            )

        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.agent_address, row.connection_mode, row.token_ciphertext = "https://agent.example", "auto", token
            session.commit()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            self.transport.http = http
            for _ in range(2):
                self.assertEqual(
                    await self.transport.call("1", "GET", "/api/v1/agent/info", query={"q": "a/b x"}), {"ok": True}
                )
        self.assertEqual(handshakes, 1)

    async def test_http_proof_rejects_bearer_wrong_domain_and_key_substitution(self):
        token = "protocol-test-token"
        with Session(self.engine) as session:
            row = required_row(session, Client, "1")
            row.token_ciphertext, row.token_hash = token, hashlib.sha256(token.encode()).hexdigest()
            session.commit()
        binding = bytes(range(32))
        proof = http_proof(token, binding)
        row = await clients.authenticate(self.clients, proof, proof_label=b"shion-http-push-v1", proof_binding=binding)
        self.assertEqual(row.id, "1")
        for credential, purpose, key in (
            ("Bearer " + token, b"shion-http-push-v1", binding),
            (proof, b"shion-master-probe-v1", binding),
            (proof, b"shion-http-push-v1", bytes(reversed(binding))),
        ):
            with self.assertRaises(Unauthorized):
                await clients.authenticate(self.clients, credential, proof_label=purpose, proof_binding=key)

    async def test_channel_matches_go_aad_vector(self):
        private = X25519PrivateKey.from_private_bytes(bytes(range(32)))
        agent = X25519PrivateKey.from_private_bytes(bytes(range(32, 64)))
        channel = Channel(private, raw(agent.public_key()), raw(private.public_key()))
        aad = b"pull-req-v1\nGET\n/api/v1/agent/info?q=a%2Fb+x"
        self.assertEqual(channel.encrypt(b"", aad).hex(), "010000000000000001bf93aef8a248d3fab9442c0e77941640")
        peer = copy.copy(channel)
        peer.tx, peer.rx = channel.rx, channel.tx
        peer.tx_nonce, peer.rx_nonce = channel.rx_nonce, channel.tx_nonce
        encrypted = channel.encrypt(b"payload", aad)
        with self.assertRaises(InvalidTag):
            peer.decrypt(encrypted, b"pull-resp-v1\nGET\n/api/v1/agent/info?q=a%2Fb+x")
        self.assertEqual(peer.decrypt(encrypted, aad), b"payload")
