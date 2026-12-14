"""Resolve user-selected resources into immutable, local Xray configuration snapshots."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.fleet.clients import ClientState
    from app.services.xray.external_nodes import NodeState


import base64
import copy
import hashlib
import ipaddress
import json
import re
from types import SimpleNamespace

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.xray.external_nodes as _nodes_service
from app.common.errors import Conflict, Invalid, NotFound, ServiceError
from app.core.vault import derive_key
from app.models import Client, ExternalInbound, XrayPublication
from app.schemas.xray_dto import editor_dto
from app.services.subscription.settings import client_host
from app.services.xray import queries
from app.services.xray.addresses import validate_vless_security
from app.services.xray.config import (
    CONFIG_LIMIT,
    USER_PROTOCOLS,
    config_size,
    listening_networks,
    outbound,
    target_key,
    validate_item,
)
from app.services.xray.policies import route_credential


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()


def requested(editor):
    for item in editor.get("forwards", []):
        if item.get("enable") and item.get("targetType") == "inbound" and item.get("targetInbound"):
            yield "forward", item["targetInbound"]
    for item in editor.get("outbounds", []):
        if item["enabled"] and item.get("target"):
            yield "proxy", item["target"]
    for item in editor.get("rules", []):
        if item["enabled"] and item.get("outboundTarget"):
            yield "proxy", item["outboundTarget"]


def external_proxy(node):
    if node.get("skip-cert-verify") or config_size(node) > 65536:
        raise ValueError("unsupported external options")
    string_fields = {
        "type",
        "server",
        "uuid",
        "password",
        "cipher",
        "username",
        "servername",
        "sni",
        "client-fingerprint",
        "network",
        "flow",
    }
    if any(k in node and not isinstance(node[k], str) for k in string_fields):
        raise ValueError("invalid external text option")
    if any(k in node and not isinstance(node[k], bool) for k in ("tls", "skip-cert-verify", "udp")):
        raise ValueError("invalid external boolean option")
    if any(k in node and not isinstance(node[k], dict) for k in ("ws-opts", "grpc-opts", "reality-opts")):
        raise ValueError("invalid external transport options")
    if "alpn" in node and (not isinstance(node["alpn"], list) or any(not isinstance(v, str) for v in node["alpn"])):
        raise ValueError("invalid external ALPN")
    if node.get("alterId", 0) != 0:
        raise ValueError("legacy VMess alterId is not supported")
    allowed = {
        "name",
        "type",
        "server",
        "port",
        "udp",
        "uuid",
        "password",
        "cipher",
        "alterId",
        "username",
        "tls",
        "servername",
        "sni",
        "skip-cert-verify",
        "client-fingerprint",
        "alpn",
        "network",
        "ws-opts",
        "grpc-opts",
        "reality-opts",
        "flow",
    }
    if any(k not in allowed and v not in (None, "", False, [], {}) for k, v in node.items()):
        raise ValueError("unsupported external option")
    kind = node["type"]
    host = {"address": node["server"], "port": node["port"]}
    stream = {"network": node.get("network", "tcp"), "security": "none"}
    if stream["network"] not in {"tcp", "ws", "grpc"}:
        raise ValueError("unsupported external transport")
    if stream["network"] == "ws":
        opts = node.get("ws-opts") or {}
        if set(opts) - {"path", "headers"}:
            raise ValueError("unsupported websocket option")
        if (
            not isinstance(opts.get("path", "/"), str)
            or not isinstance(opts.get("headers", {}), dict)
            or any(not isinstance(k, str) or not isinstance(v, str) for k, v in opts.get("headers", {}).items())
        ):
            raise ValueError("invalid websocket option")
        ws = {"path": opts.get("path", "/")}
        headers = {}
        for key, value in opts.get("headers", {}).items():
            if key.lower() == "host":
                if value:
                    ws["host"] = value
            else:
                headers[key] = value
        if headers:
            ws["headers"] = headers
        stream["wsSettings"] = ws
    if stream["network"] == "grpc":
        opts = node.get("grpc-opts") or {}
        if set(opts) - {"grpc-service-name"}:
            raise ValueError("unsupported grpc option")
        if not isinstance(opts.get("grpc-service-name", ""), str):
            raise ValueError("invalid grpc service name")
        stream["grpcSettings"] = {"serviceName": opts.get("grpc-service-name", "")}
    if node.get("tls") or kind == "trojan":
        stream["security"] = "tls"
        stream["tlsSettings"] = {
            "serverName": node.get("servername") or node.get("sni") or node["server"],
            "fingerprint": node.get("client-fingerprint", "chrome"),
        }
        if node.get("alpn"):
            stream["tlsSettings"]["alpn"] = node["alpn"]
    if node.get("reality-opts"):
        opts = node["reality-opts"]
        if kind != "vless" or set(opts) - {"public-key", "short-id"} or not opts.get("public-key"):
            raise ValueError("unsupported reality option")
        if any(not isinstance(v, str) for v in opts.values()) or not re.fullmatch(
            r"(?:[0-9a-fA-F]{2}){0,8}", opts.get("short-id", "")
        ):
            raise ValueError("invalid reality parameter")
        key = opts["public-key"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
            raise ValueError("invalid reality key")
        stream.pop("tlsSettings", None)
        stream["security"] = "reality"
        stream["realitySettings"] = {
            "serverName": node.get("servername") or node.get("sni") or "",
            "publicKey": opts["public-key"],
            "shortId": opts.get("short-id", ""),
            "fingerprint": node.get("client-fingerprint", "chrome"),
        }
    if kind == "vless":
        validate_vless_security(node["server"], stream["security"])
    if node.get("flow") and not (
        node["flow"] in {"xtls-rprx-vision", "xtls-rprx-vision-udp443"}
        and kind == "vless"
        and stream["network"] == "tcp"
        and stream["security"] in {"tls", "reality"}
    ):
        raise ValueError("invalid flow")
    if kind == "vmess" and node.get("cipher", "auto") not in {
        "auto",
        "aes-128-gcm",
        "chacha20-poly1305",
    }:
        raise ValueError("unsupported VMess cipher")
    if kind in {"vless", "vmess"} and node.get("uuid"):
        import uuid

        uuid.UUID(node["uuid"])
        user = {"id": node["uuid"]}
        user.update(
            {"encryption": "none", "flow": node.get("flow", "")}
            if kind == "vless"
            else {"security": node.get("cipher", "auto")}
        )
        settings = {**host, **user}
    elif kind in {"trojan", "ss"} and node.get("password"):
        server = {**host, "password": node["password"]}
        if kind == "ss":
            method = node["cipher"]
            if method not in {
                "2022-blake3-aes-128-gcm",
                "2022-blake3-aes-256-gcm",
                "aes-128-gcm",
                "aes-256-gcm",
                "chacha20-ietf-poly1305",
            }:
                raise ValueError("unsupported Shadowsocks method")
            if method.startswith("2022-") and any(
                len(base64.b64decode(v, validate=True)) != (16 if "128" in method else 32)
                for v in node["password"].split(":")
            ):
                raise ValueError("invalid Shadowsocks key")
            server["method"] = method
        settings = server
    elif kind in {"http", "socks5"}:
        settings = dict(host)
        if node.get("username"):
            settings.update({"user": node["username"], "pass": node.get("password", "")})
    else:
        raise ValueError("unsupported external protocol")
    return {
        "protocol": {"ss": "shadowsocks", "socks5": "socks"}.get(kind, kind),
        "settings": settings,
        "streamSettings": stream,
    }


def inbound_proxy(item, address, credential):
    p = item["protocol"]
    if p not in {"vless", "vmess", "trojan", "hysteria", "shadowsocks", "mixed", "http"}:
        raise ValueError("unsupported inbound")
    secret = credential.get("id", credential.get("password", credential.get("auth", credential.get("pass", ""))))
    if p == "shadowsocks" and item["ss"]["method"].startswith("2022-"):
        secret = item["ss"]["password"] + ":" + secret
    selected = {"secret": secret, "user": credential.get("user", ""), "flow": credential.get("flow", "")}
    client = copy.deepcopy(item)
    client.update(
        protocol="socks" if p == "mixed" else p,
        tag="",
        address=address,
        secret=selected.get("secret", selected.get("pass", "")),
        username=selected.get("user", ""),
        flow=selected.get("flow", ""),
        method=item["ss"]["method"],
        mux={"enabled": False, "concurrency": 8},
        domainStrategy="AsIs",
        sendThrough="",
    )
    if not client["secret"] and p not in {"mixed", "http"}:
        raise ValueError("authorized credential unavailable")
    client["tls"]["serverName"] = item["tls"]["serverName"] or address
    client["tls"]["allowInsecure"] = False
    if item["security"] == "reality":
        r = item["reality"]
        if not r["publicKey"] or not r["serverNames"] or not r["shortIds"]:
            raise ValueError("reality client parameters unavailable")
        client["reality"] = {
            "serverName": r["serverNames"][0],
            "publicKey": r["publicKey"],
            "shortId": r["shortIds"][0],
            "fingerprint": r["fingerprint"],
            "spiderX": r["spiderX"],
        }
    validate_item(client, False)
    result = outbound(client, "")
    result.pop("tag", None)
    return result


class ResourceState:
    def __init__(self, db, clients: ClientState, external_nodes: NodeState):
        self.db = db
        self.clients = clients
        self.external = external_nodes
        self.credential_key = derive_key("route-credential")


async def choices(state: ResourceState, cid, configurations):
    sources = {}
    async with state.db.session() as session:
        client_ids = {item.client_id for item in configurations}
        clients = (
            {client.id: client for client in await session.scalars(select(Client).where(Client.id.in_(client_ids)))}
            if client_ids
            else {}
        )
        for item in configurations:
            client = clients.get(item.client_id)
            if client and client.enabled:
                sources[item.client_id] = (client, SimpleNamespace(editor=item.editor.model_dump(by_alias=True)))
    return await directory(state, cid, sources=sources)


async def target(state: ResourceState, session: AsyncSession, cid, ref, mode, source=None):
    proxy = mode == "proxy"
    if ref["kind"] == "external":
        row = await session.get(ExternalInbound, ref["resourceId"])
        if not row:
            raise Conflict("引用的外部节点已删除，请重新选择")
        node = _nodes_service.public(state.external, row)["config"]
        result = {"address": row.server, "port": row.port, "label": row.name}
        if proxy:
            try:
                result["proxy"] = external_proxy(node)
            except (ValueError, KeyError, TypeError):
                raise Invalid("此外部节点不能无损转换为 Xray 出站") from None
        return result
    if ref["clientId"] == cid and proxy:
        raise Invalid("请选择其他客户端的入站，避免本机路由循环")
    if ref["clientId"] == cid and mode == "forward":
        raise Invalid("端口转发不能指向当前客户端自身")
    if source is None:
        client = await session.get(Client, ref["clientId"])
        publication = await queries.latest(session, XrayPublication, ref["clientId"])
        if (
            not client
            or not client.enabled
            or not publication
            or ((proxy or mode == "forward") and publication.status != "applied")
        ):
            raise Conflict("目标客户端停用或配置尚未确认生效")
        version = await queries.version(session, client.id, publication.version)
    else:
        client, version = source
    item = next((i for i in version.editor["inbounds"] if i["id"] == ref["resourceId"] and i["enable"]), None)
    address = client_host(client)
    if mode == "forward" and not address:
        raise Conflict("目标客户端缺少连接域名或可用 IP")
    if not item or not address and ref["clientId"] != cid:
        raise Invalid("目标入站不存在、停用或缺少可用地址")
    try:
        loopback = ipaddress.ip_address(item.get("listen", "")).is_loopback
    except ValueError:
        loopback = item.get("listen", "").lower() == "localhost"
    if loopback and ref["clientId"] != cid:
        raise Invalid("目标入站仅监听回环地址，不能跨客户端访问")
    if mode == "forward":
        return {"address": address, "port": item["port"], "label": f"{client.name}[{item['tag']}]"}
    if ref["clientId"] == cid:
        address = item["listen"] if item["listen"] not in {"", "::", "0.0.0.0"} else "127.0.0.1"
    networks = sorted(listening_networks(item))
    result = {
        "address": address,
        "port": item["port"],
        "label": f"{client.name} / {item['tag']}",
        "networks": networks,
    }
    if proxy:
        credential = route_credential(state.credential_key, client.id, item)
        try:
            result["proxy"] = inbound_proxy(item, address, credential)
        except (ValueError, KeyError, TypeError):
            raise Invalid("目标入站缺少可用凭据或客户端连接参数") from None
    return result


async def resolve(state: ResourceState, session, cid, editor, sources=None):
    sources = dict(sources or {})
    sources[cid] = (await session.get(Client, cid), SimpleNamespace(editor=editor))
    remaining = CONFIG_LIMIT
    result = {
        "targets": {},
        "users": {},
        "hashes": {},
    }
    for mode, ref in requested(editor):
        key = mode + ":" + target_key(ref)
        if key not in result["targets"]:
            value = await target(
                state,
                session,
                cid,
                ref,
                mode,
                source=sources.get(ref.get("clientId")),
            )
            if mode == "proxy":
                remaining -= config_size(value["proxy"])
                if remaining < 0:
                    raise Invalid("配置超过 2 MiB")
            result["targets"][key] = value
            result["hashes"][key] = fingerprint({k: v for k, v in value.items() if k != "label"})
    ids = {uid for rule in editor["rules"] if rule["enabled"] for uid in rule.get("userIds", [])}
    if ids:
        raise Invalid("用户路由授权尚未开放", code="user_authorization_unavailable")
    return result


async def directory(state: ResourceState, cid, sources=None):
    async with state.db.session() as s:
        if await s.get(Client, cid) is None:
            raise NotFound("客户端不存在")
        result = []
        clients = list(await s.scalars(select(Client).where(Client.enabled.is_(True), Client.id != cid)))
        publications = (
            await queries.latest_many(s, XrayPublication, client_ids=[c.id for c in clients]) if clients else {}
        )
        # Preserve latest-target semantics: a newer pending/failed target excludes
        # an older applied publication. Draft sources still override this check.
        keys = {
            (client.id, publication.version)
            for client in clients
            if (publication := publications.get(client.id))
            and publication.status == "applied"
            and client.id not in (sources or {})
        }
        versions = await queries.versions_by_pair(s, keys)
        for client in clients:
            if sources and client.id in sources:
                version = sources[client.id][1]
            else:
                publication = publications.get(client.id)
                if not publication or publication.status != "applied":
                    continue
                version = versions.get((client.id, publication.version))
                if version is None:
                    raise NotFound("配置版本不存在")
            for item in version.editor["inbounds"]:
                if not item["enable"]:
                    continue
                ref = {"kind": "inbound", "clientId": client.id, "resourceId": item["id"]}
                try:
                    endpoint = await target(state, s, cid, ref, "directory", source=(client, version))
                except ServiceError:
                    continue
                if item["protocol"] in USER_PROTOCOLS:
                    reason = ""
                    try:
                        inbound_proxy(
                            item, endpoint["address"], route_credential(state.credential_key, client.id, item)
                        )
                    except Invalid as exc:
                        reason = exc.detail
                    except (ValueError, KeyError, TypeError, ServiceError):
                        reason = "目标入站缺少可用的客户端连接参数"
                    result.append({**ref, **endpoint, "proxy_available": not reason, "proxy_reason": reason})
                    continue
        for row in await s.scalars(select(ExternalInbound)):
            try:
                external_proxy(_nodes_service.public(state.external, row)["config"])
                reason = ""
            except Invalid as exc:
                reason = exc.detail
            except (ValueError, KeyError, TypeError):
                reason = "协议或选项无法无损转换为 Xray 出站"
            result.append(
                {
                    "kind": "external",
                    "clientId": None,
                    "resourceId": row.id,
                    "address": row.server,
                    "port": row.port,
                    "label": row.name,
                    "protocol": row.protocol,
                    "proxy_available": not reason,
                    "proxy_reason": reason,
                }
            )
        return {"targets": editor_dto(result), "users": []}
