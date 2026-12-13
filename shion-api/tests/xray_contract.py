"""Generate a live cross-repository kernel fixture, with ephemeral TLS paths supplied by Go."""

import copy
import json
import sys
from pathlib import Path

from test_operations_integration import warp_report
from test_xray_editor import editor_payload, inbound_payload

from app.schemas.xray_editor import Editor
from app.services.xray.config import generate
from app.services.xray.policies import route_credential
from app.services.xray.resources import external_proxy, inbound_proxy
from app.services.xray.warp import validated_profiles


def sample(directory):
    payload = editor_payload()
    uuid = "550e8400-e29b-41d4-a716-446655440000"
    for port, protocol in enumerate(("vless", "vmess", "trojan", "shadowsocks", "http", "mixed", "hysteria"), 12001):
        item = inbound_payload(id=protocol, tag=protocol, protocol=protocol, port=port)
        if protocol in {"vless", "trojan", "hysteria"}:
            item["security"] = "tls"
            item["tls"].update(cert_file=str(directory / "server.pem"), key_file=str(directory / "server.key"))
        payload["inbounds"].append(item)
        outbound = copy.deepcopy(payload["outbounds"][0])
        outbound.update(
            id=protocol,
            tag="out-" + protocol,
            protocol="socks" if protocol == "mixed" else protocol,
            address="example.org",
            secret=uuid,
            username="example",
            method="aes-128-gcm",
            security=item["security"],
        )
        outbound["mux"]["enabled"] = protocol in {"vless", "vmess"}
        payload["outbounds"].append(outbound)
    editor, config = generate(Editor.model_validate(payload).model_dump(by_alias=True))
    for item in editor["inbounds"]:
        credential = route_credential(b"fixture", "42", item)
        config["outbounds"].append({**inbound_proxy(item, "example.org", credential), "tag": "route-" + item["tag"]})
    for kind in ("vless", "vmess", "trojan", "ss", "http", "socks5"):
        node = {
            "type": kind,
            "server": "example.org",
            "port": 443,
            "username": "example",
            "uuid": uuid,
            "password": "sample",
            "cipher": "aes-128-gcm",
            "tls": kind == "vless",
        }
        config["outbounds"].append({**external_proxy(node), "tag": "external-" + kind})
    config["outbounds"].extend(validated_profiles(warp_report()))
    return config


if __name__ == "__main__":
    print(json.dumps(sample(Path(sys.argv[1]))))
