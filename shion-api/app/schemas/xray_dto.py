"""Public editor/resource DTOs use snake_case; native Xray JSON retains its wire spelling."""

from typing import Any

EDITOR_FIELDS = {
    "forbidDirectUse": "forbid_direct_use",
    "ipFilter": "ip_filter",
    "routeGeneration": "route_generation",
    "serviceName": "service_name",
    "serverName": "server_name",
    "certFile": "cert_file",
    "keyFile": "key_file",
    "allowInsecure": "allow_insecure",
    "requireMlkem": "require_mlkem",
    "serverNames": "server_names",
    "privateKey": "private_key",
    "publicKey": "public_key",
    "shortIds": "short_ids",
    "spiderX": "spider_x",
    "shortId": "short_id",
    "destOverride": "dest_override",
    "routeOnly": "route_only",
    "clientId": "client_id",
    "resourceId": "resource_id",
    "targetType": "target_type",
    "targetInbound": "target_inbound",
    "targetAddress": "target_address",
    "targetPort": "target_port",
    "domainStrategy": "domain_strategy",
    "sendThrough": "send_through",
    "outboundTag": "outbound_tag",
    "outboundTarget": "outbound_target",
    "sourceIps": "source_ips",
    "inboundTags": "inbound_tags",
    "userIds": "user_ids",
    "probeUrl": "probe_url",
    "probeInterval": "probe_interval",
    "routingStrategy": "routing_strategy",
    "freedomStrategy": "freedom_strategy",
    "logLevel": "log_level",
    "accessLog": "access_log",
    "maskAddress": "mask_address",
    "dnsLog": "dns_log",
    "dnsStrategy": "dns_strategy",
    "dnsServers": "dns_servers",
    "dnsHosts": "dns_hosts",
    "dnsDisableCache": "dns_disable_cache",
    "dnsDisableFallback": "dns_disable_fallback",
    "statsInbound": "stats_inbound",
    "statsOutbound": "stats_outbound",
    "statsUser": "stats_user",
    "connIdle": "conn_idle",
    "bufferSize": "buffer_size",
    "sniffingDefault": "sniffing_default",
    "defaultOutbound": "default_outbound",
    "blockTorrent": "block_torrent",
    "blockedIps": "blocked_ips",
    "blockedDomains": "blocked_domains",
    "directIps": "direct_ips",
    "directDomains": "direct_domains",
    "advancedJson": "advanced_json",
}


def editor_dto(value: Any) -> Any:
    if isinstance(value, dict):
        return {EDITOR_FIELDS.get(key, key): editor_dto(item) for key, item in value.items()}
    if isinstance(value, list):
        return [editor_dto(item) for item in value]
    return value
