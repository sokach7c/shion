"""Serialize only a selected user's credential, never the inbound snapshot."""

import base64
import json
from urllib.parse import quote, urlencode


def export_protocols(inbound):
    protocol = inbound["protocol"]
    if protocol == "mixed":
        return ("socks5", "http")
    return ("hysteria2" if protocol == "hysteria" else protocol,)


def share_links(inbound, credential, host, names, *, port=None, sni_fallback=None):
    name = names[export_protocols(inbound)[0]]
    protocol = inbound["protocol"]
    address = f"[{host}]" if ":" in host else host
    port = inbound["port"] if port is None else port
    endpoint = f"{address}:{port}"
    transport = inbound.get("transport", {})
    tls = inbound.get("tls", {})
    tls_sni = tls.get("serverName") or (sni_fallback or "")
    reality = inbound.get("reality", {})
    security = inbound.get("security", "none")
    stream = {"type": transport.get("network", "tcp"), "path": transport.get("path"), "host": transport.get("host")}
    if stream["type"] == "grpc":
        stream["serviceName"] = transport.get("serviceName")
    if stream["type"] == "xhttp":
        stream["mode"] = transport.get("mode")
    secure = {"security": security}
    if security == "tls":
        secure.update(sni=tls_sni, alpn=",".join(tls.get("alpn", [])))
    elif security == "reality":
        if not reality.get("publicKey") or not reality.get("serverNames") or not reality["serverNames"][0]:
            raise ValueError("REALITY 缺少客户端公钥或服务名")
        secure.update(
            sni=next(iter(reality.get("serverNames", [])), ""),
            fp=reality.get("fingerprint"),
            pbk=reality.get("publicKey"),
            sid=next(iter(reality.get("shortIds", [])), ""),
            spx=reality.get("spiderX"),
        )

    def url(scheme, auth, params, label=name):
        query = urlencode({k: v for k, v in params.items() if v is not None and v != ""})
        return f"{scheme}://{auth}@{endpoint}" + (f"?{query}" if query else "") + "#" + quote(label, safe="")

    def b64(value):
        return base64.b64encode(value.encode()).decode()

    if protocol == "vless":
        return [
            (
                protocol,
                name,
                url(
                    protocol,
                    quote(credential["id"], safe=""),
                    {"encryption": "none", "flow": credential.get("flow"), **stream, **secure},
                ),
            )
        ]
    if protocol == "vmess":
        if security == "reality":
            raise ValueError("VMess Reality cannot be represented")
        value = {
            "v": "2",
            "ps": name,
            "add": host,
            "port": str(port),
            "id": credential["id"],
            "aid": "0",
            "scy": "auto",
            "net": stream["type"],
            "type": "none",
            "host": transport.get("host", ""),
            "path": transport.get("serviceName" if stream["type"] == "grpc" else "path", ""),
            "tls": "tls" if security == "tls" else "",
            "sni": tls_sni if security == "tls" else "",
            "alpn": ",".join(tls.get("alpn", [])),
        }
        return [(protocol, name, "vmess://" + b64(json.dumps(value, ensure_ascii=False, separators=(",", ":"))))]
    if protocol == "trojan":
        return [(protocol, name, url(protocol, quote(credential["password"], safe=""), {**stream, **secure}))]
    if protocol == "hysteria":
        return [("hysteria2", name, url("hysteria2", quote(credential["auth"], safe=""), {"sni": tls_sni}))]
    if protocol == "shadowsocks":
        method = inbound["ss"]["method"]
        password = credential["password"]
        if method.startswith("2022-"):
            password = inbound["ss"]["password"] + ":" + password
            auth = method + ":" + quote(password, safe="")
        else:
            auth = b64(method + ":" + password).rstrip("=").replace("+", "-").replace("/", "_")
        return [(protocol, name, url("ss", auth, {}))]
    if protocol in {"mixed", "http"}:
        schemes = ["socks5", "http"] if protocol == "mixed" else ["http"]
        auth = quote(credential["user"], safe="") + ":" + quote(credential["pass"], safe="")
        return [
            (
                scheme,
                names[scheme],
                url(
                    scheme,
                    auth,
                    {"udp": "1" if inbound.get("udp") else "0"} if scheme == "socks5" else {},
                    names[scheme],
                ),
            )
            for scheme in schemes
        ]
    raise ValueError("Unsupported protocol")
