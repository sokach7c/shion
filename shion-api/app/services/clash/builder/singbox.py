"""把生成好的 Mihomo 配置翻译为 sing-box 完整配置（sing-box 1.14+，不输出旧版兼容字段）。

翻译以 `generate_clash_config` 的结果为唯一来源，分组与规则逻辑不在此重复：
- 代理 → 出站（`app.parsers.singbox`），无法表达的节点跳过并记录原因；
- select → selector；url-test / fallback / load-balance → urltest（后两者为近似）；
- REJECT 不能作为 sing-box 出站：从分组成员中移除，默认拒绝的分组（如广告拦截）改为 `reject` 规则动作；
- RULE-SET 中 MetaCubeX geosite / geoip 规则集换成同名 `.srs`；MATCH → `route.final`；
- DNS、入站与实验选项使用固定预设，不翻译 Mihomo DNS 细节。
"""

from __future__ import annotations

import re
from graphlib import CycleError, TopologicalSorter
from typing import Any

from app.parsers.singbox import UnsupportedProxy, to_outbound
from app.parsers.util import Json, is_record

DIRECT = "DIRECT"
_REJECT = "REJECT"
_MIN_VERSION_NOTE = "sing-box 1.14+"
# MetaCubeX 规则集：meta 分支为 .mrs，sing 分支为同名 .srs。
_RULE_SET_SRS = "https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/sing/geo/{kind}/{name}.srs"
_GEO_PATH = re.compile(r"/geo(?:-lite)?/(geosite|geoip)/([^/?#]+)\.(?:mrs|srs)$", re.IGNORECASE)
_DNS_LOCAL, _DNS_REMOTE, _DNS_FAKEIP = "dns-local", "dns-remote", "dns-fakeip"
_HTTP_CLIENT = "rule-set"
# 不应分配假 IP 的域名：局域网、NTP、连通性检测与 STUN。
_FAKEIP_EXCLUDE: Json = {
    "domain_suffix": [
        "lan",
        "local",
        "localhost",
        "home.arpa",
        "msftconnecttest.com",
        "msftncsi.com",
        "ntp.org",
        "time.edu.cn",
    ],
    "domain": ["time.apple.com", "time.windows.com", "time.google.com", "time.cloudflare.com"],
    "domain_regex": [r"^stun\..+"],
}
_DOMAIN_RULES = {
    "DOMAIN": "domain",
    "DOMAIN-SUFFIX": "domain_suffix",
    "DOMAIN-KEYWORD": "domain_keyword",
    "DOMAIN-REGEX": "domain_regex",
    "PROCESS-NAME": "process_name",
    "PROCESS-PATH": "process_path",
}
_IP_RULES = {"IP-CIDR": "ip_cidr", "IP-CIDR6": "ip_cidr", "SRC-IP-CIDR": "source_ip_cidr"}
_PORT_RULES = {"DST-PORT": "port", "SRC-PORT": "source_port"}


def _rule_set_source(provider: Any) -> tuple[str, str] | None:
    """返回 (kind, name)：只接受 MetaCubeX 布局的 geosite / geoip 规则集。"""
    if not is_record(provider) or not isinstance(provider.get("url"), str):
        return None
    match = _GEO_PATH.search(provider["url"])
    return (match.group(1).lower(), match.group(2)) if match else None


def _wildcard_rule(payload: str) -> Json:
    """DOMAIN-WILDCARD：`*` 匹配单段、`?` 匹配单字符，转换为等价正则。"""
    pattern = re.escape(payload).replace(r"\*", "[^.]+").replace(r"\?", ".")
    return {"domain_regex": [f"^{pattern}$"]}


def _ports(payload: str) -> Json | None:
    ports, ranges = [], []
    for part in payload.split("/"):
        low, sep, high = part.strip().partition("-")
        if not low.isdigit() or (sep and not high.isdigit()):
            return None
        if sep:
            ranges.append(f"{int(low)}:{int(high)}")
        else:
            ports.append(int(low))
    return {"ports": ports, "ranges": ranges}


class _Translator:
    def __init__(self, clash: Json):
        self.clash = clash
        self.warnings: list[str] = []
        self.rule_sets: dict[str, Json] = {}
        providers = clash.get("rule-providers")
        self.providers: Json = providers if is_record(providers) else {}

    def warn(self, message: str) -> None:
        if message not in self.warnings:
            self.warnings.append(message)

    # ---- 出站与分组 ----

    def outbounds(self) -> tuple[list[Json], list[Json], set[str]]:
        proxies: list[Json] = []
        for proxy in self.clash.get("proxies") or []:
            if not is_record(proxy):
                continue
            name = str(proxy.get("name") or "")
            try:
                proxies.append(to_outbound(proxy, name))
            except UnsupportedProxy as error:
                self.warn(f"节点「{name}」未导出：{error}")
        groups = [g for g in self.clash.get("proxy-groups") or [] if is_record(g) and isinstance(g.get("name"), str)]
        # 默认（首个成员）为 REJECT 的分组只用于拦截，翻译为规则动作而非出站。
        self.reject_groups = {g["name"] for g in groups if (g.get("proxies") or [None])[0] == _REJECT}
        tags = [DIRECT, _REJECT, *(proxy["tag"] for proxy in proxies), *(group["name"] for group in groups)]
        if len(tags) != len(set(tags)):
            raise ValueError("sing-box 出站 tag 重复或与保留策略冲突")
        dependencies = {proxy["tag"]: [proxy["detour"]] if "detour" in proxy else [] for proxy in proxies}
        group_names = {group["name"] for group in groups} - self.reject_groups
        for group in groups:
            if group["name"] in group_names:
                dependencies[group["name"]] = [name for name in group.get("proxies") or [] if isinstance(name, str)]
        available = {DIRECT}
        resolved_members: dict[str, list[str]] = {}
        try:
            for name in TopologicalSorter(dependencies).static_order():
                if name not in dependencies:
                    continue
                targets = dependencies[name]
                if name in group_names:
                    members = list(dict.fromkeys(target for target in targets if target in available))
                    if members and members[0] == DIRECT and targets[0] != DIRECT:
                        members = members[1:]
                        if members:
                            members.append(DIRECT)
                    if not members:
                        self.warn(f"分组「{name}」没有可用成员，未导出")
                        continue
                    resolved_members[name] = members
                elif targets and targets[0] not in available:
                    self.warn(f"节点「{name}」中转「{targets[0]}」不可用，未导出")
                    continue
                available.add(name)
        except CycleError as error:
            raise ValueError(f"sing-box 中转或分组循环：{' → '.join(reversed(error.args[1]))}") from error
        proxies = [proxy for proxy in proxies if proxy["tag"] in available]
        self.removed = (
            group_names
            | {
                proxy["name"]
                for proxy in self.clash.get("proxies") or []
                if is_record(proxy) and isinstance(proxy.get("name"), str)
            }
        ) - available
        selectors: list[Json] = []
        for group in groups:
            if group["name"] not in available:
                continue
            for option in ("use", "filter", "include-all", "include-all-proxies"):
                if group.get(option):
                    self.warn(f"分组「{group['name']}」的 {option} 选项未导出")
            members = resolved_members[group["name"]]
            if group.get("type") == "select":
                selectors.append(
                    {
                        "type": "selector",
                        "tag": group["name"],
                        "outbounds": members,
                        "default": members[0],
                        "interrupt_exist_connections": True,
                    }
                )
            else:
                interval, tolerance = group.get("interval"), group.get("tolerance")
                interval = interval if isinstance(interval, int) else 300
                tolerance = tolerance if isinstance(tolerance, int) else 50
                selectors.append(
                    {
                        "type": "urltest",
                        "tag": group["name"],
                        "outbounds": members,
                        "url": group.get("url") or "https://www.gstatic.com/generate_204",
                        "interval": f"{max(interval, 30)}s",
                        "tolerance": tolerance,
                        "interrupt_exist_connections": True,
                    }
                )
        return selectors, proxies, available

    # ---- 规则 ----

    def rule_set_tag(self, name: str) -> str | None:
        source = _rule_set_source(self.providers.get(name))
        if source is None:
            self.warn(f"规则集「{name}」不是 MetaCubeX geosite / geoip 规则集，相关规则未导出")
            return None
        kind, file = source
        tag = name
        self.rule_sets.setdefault(
            tag,
            {
                "type": "remote",
                "tag": tag,
                "format": "binary",
                "url": _RULE_SET_SRS.format(kind=kind, name=file),
                "update_interval": "1d",
            },
        )
        return tag

    def geo_tag(self, kind: str, name: str) -> str:
        tag = f"{kind}-{name.lower()}"
        self.rule_sets.setdefault(
            tag,
            {
                "type": "remote",
                "tag": tag,
                "format": "binary",
                "url": _RULE_SET_SRS.format(kind=kind, name=name.lower()),
                "update_interval": "1d",
            },
        )
        return tag

    def match(self, kind: str, payload: str) -> tuple[Json, bool] | None:
        """返回 (匹配条件, 是否为 IP 类条件)；不支持的规则类型返回 None。"""
        if kind in _DOMAIN_RULES:
            return {_DOMAIN_RULES[kind]: [payload]}, False
        if kind == "DOMAIN-WILDCARD":
            return _wildcard_rule(payload), False
        if kind in _IP_RULES:
            return {_IP_RULES[kind]: [payload]}, kind != "SRC-IP-CIDR"
        if kind in _PORT_RULES:
            ports = _ports(payload)
            if ports is None:
                return None
            field = _PORT_RULES[kind]
            condition: Json = {}
            if ports["ports"]:
                condition[field] = ports["ports"]
            if ports["ranges"]:
                condition[f"{field}_range"] = ports["ranges"]
            return condition, False
        if kind == "NETWORK" and payload.lower() in ("tcp", "udp"):
            return {"network": [payload.lower()]}, False
        if kind == "GEOSITE":
            return {"rule_set": [self.geo_tag("geosite", payload)]}, False
        if kind == "GEOIP":
            return {"rule_set": [self.geo_tag("geoip", payload)]}, True
        if kind == "RULE-SET":
            tag = self.rule_set_tag(payload)
            if tag is None:
                return None
            behavior = (self.providers.get(payload) or {}).get("behavior")
            return {"rule_set": [tag]}, behavior == "ipcidr"
        return None

    def action(self, target: str, available: set[str]) -> Json | None:
        if target == _REJECT or target in self.reject_groups:
            return {"action": "reject"}
        if target in available:
            return {"action": "route", "outbound": target}
        if target in self.removed:
            raise ValueError(f"规则目标「{target}」转换后不可用，无法保留原策略")
        self.warn(f"规则目标「{target}」不存在，相关规则未导出")
        return None

    def rules(self, available: set[str]) -> tuple[list[Json], str]:
        rules: list[Json] = []
        final = DIRECT
        resolved = False
        for raw in self.clash.get("rules") or []:
            if not isinstance(raw, str):
                continue
            parts = [part.strip() for part in raw.split(",")]
            kind = parts[0].upper()
            if kind == "MATCH" and len(parts) >= 2:
                action = self.action(parts[1], available)
                if not action:
                    raise ValueError("最终规则目标不可用，无法保留原策略")
                if action and action["action"] == "route":
                    final = action["outbound"]
                elif action:
                    rules.append(action)
                break
            if len(parts) < 3:
                continue
            no_resolve = parts[3:].count("no-resolve") > 0
            matched = self.match(kind, parts[1])
            if matched is None:
                if kind not in ("RULE-SET",):
                    self.warn(f"{kind} 规则未导出")
                continue
            action = self.action(parts[2], available)
            if action is None:
                continue
            condition, is_ip = matched
            # Mihomo 的 IP 规则（无 no-resolve）会先解析域名；sing-box 需显式 resolve 动作。
            if is_ip and not no_resolve and not resolved:
                rules.append({"action": "resolve", "server": _DNS_LOCAL})
                resolved = True
            rules.append({**condition, **action})
        return rules, final


def to_singbox(clash: Json, *, mixed_port: int = 7897, allow_lan: bool = False) -> tuple[Json, list[str]]:
    """返回 (sing-box 配置, 未导出内容的说明)。没有任何可用节点时抛出 ValueError。"""
    translator = _Translator(clash)
    groups, proxies, available = translator.outbounds()
    if not proxies:
        raise ValueError("没有可转换为 sing-box 出站的节点")
    route_rules, final = translator.rules(available)
    # 主代理组：DNS 远程解析、规则集下载与全局模式的出口。
    primary = next((g["tag"] for g in groups if g["type"] == "selector"), groups[0]["tag"] if groups else DIRECT)
    cn_sets = [tag for tag, item in translator.rule_sets.items() if item["url"].endswith("/geosite/cn.srs")]
    if not cn_sets:
        cn_sets = [translator.geo_tag("geosite", "cn")]

    config: Json = {
        "log": {"level": "info", "timestamp": True},
        "dns": {
            "servers": [
                {"type": "https", "tag": _DNS_REMOTE, "server": "1.1.1.1", "detour": primary},
                {"type": "udp", "tag": _DNS_LOCAL, "server": "223.5.5.5"},
                {"type": "fakeip", "tag": _DNS_FAKEIP, "inet4_range": "198.18.0.0/15", "inet6_range": "fc00::/18"},
            ],
            "rules": [
                {"clash_mode": "Direct", "action": "route", "server": _DNS_LOCAL},
                {"rule_set": cn_sets, "action": "route", "server": _DNS_LOCAL},
                {**_FAKEIP_EXCLUDE, "action": "route", "server": _DNS_LOCAL},
                {"query_type": ["A", "AAAA"], "action": "route", "server": _DNS_FAKEIP},
            ],
            "final": _DNS_REMOTE,
        },
        "inbounds": [
            {
                "type": "tun",
                "tag": "tun-in",
                "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
                "auto_route": True,
                "strict_route": True,
                "stack": "mixed",
            },
            {
                "type": "mixed",
                "tag": "mixed-in",
                "listen": "0.0.0.0" if allow_lan else "127.0.0.1",
                "listen_port": mixed_port,
            },
        ],
        "outbounds": [*groups, *proxies, {"type": "direct", "tag": DIRECT}],
        "route": {
            "rules": [
                {"action": "sniff"},
                {"protocol": "dns", "action": "hijack-dns"},
                {"clash_mode": "Direct", "action": "route", "outbound": DIRECT},
                {"clash_mode": "Global", "action": "route", "outbound": primary},
                *route_rules,
            ],
            "rule_set": list(translator.rule_sets.values()),
            "final": final,
            "auto_detect_interface": True,
            "default_domain_resolver": _DNS_LOCAL,
            "default_http_client": _HTTP_CLIENT,
        },
        "http_clients": [{"tag": _HTTP_CLIENT, "detour": primary}],
        "experimental": {
            "cache_file": {"enabled": True},
            "clash_api": {"external_controller": "127.0.0.1:9090", "default_mode": "Rule"},
        },
    }
    return config, translator.warnings
