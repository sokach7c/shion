"""默认配置：基础配置补丁、模板预设与 SubBoost 模板配置。"""

from __future__ import annotations

import copy

from app.parsers.util import Json
from app.services.clash.builder.names import MODULE_BY_ID
from app.services.clash.builder.rules import get_modules_for_template
from app.services.clash.common import DATA_DIR, load_data

DEFAULT_RULE_PROVIDER_BASE_URL = "https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta/geo"
DEFAULT_DNS_CONFIG: Json = load_data("default_dns.json")
TEMPLATE_CONFIG_SCHEMA = "subboost-template-config/v1"

DEFAULTS: Json = {
    "autoSelectStrategy": "url-test",
    "testUrl": "https://www.gstatic.com/generate_204",
    "testInterval": 300,
    "sharedHealthChecks": False,
    "ruleProviderBaseUrl": DEFAULT_RULE_PROVIDER_BASE_URL,
    "customRules": [],
    "ruleOrder": [],
    "cnIpNoResolve": True,
    "experimentalCnUseCnRuleSet": True,
    "dnsYaml": "",
    "mixedPort": 7897,
    "allowLan": True,
}

TEMPLATE_TYPES = ("minimal", "standard", "full")
TEMPLATE_PRESETS: dict[str, Json] = {
    "minimal": {"id": "minimal", "name": "精简版", "description": "基础代理组 + 国内外分流，适合轻度用户"},
    "standard": {"id": "standard", "name": "标准版", "description": "完整代理组 + 常用规则，满足大部分需求"},
    "full": {"id": "full", "name": "完整版", "description": "全部功能 + 扩展规则集，适合高级用户"},
}
BUILTIN_TEMPLATE_IDS = {key: f"builtin-{key}" for key in TEMPLATE_TYPES}


def template_list() -> list[Json]:
    out = []
    for key in TEMPLATE_TYPES:
        groups = get_modules_for_template(key)
        rule_count = sum(len(MODULE_BY_ID[g]["rules"]) for g in groups if g in MODULE_BY_ID)
        out.append({**TEMPLATE_PRESETS[key], "groupCount": len(groups), "ruleCount": rule_count})
    return out


def normalize_template_type(value: object) -> str:
    return value if value in TEMPLATE_TYPES else "standard"


def default_user_config(template: str) -> Json:
    groups = get_modules_for_template(template)
    return {"enabledGroups": groups, "enabledRules": groups, **copy.deepcopy(DEFAULTS)}


def default_base_config_patch(mixed_port: int | None = None, allow_lan: bool | None = None) -> Json:
    return {
        "mixed-port": DEFAULTS["mixedPort"] if mixed_port is None else mixed_port,
        "allow-lan": DEFAULTS["allowLan"] if allow_lan is None else allow_lan,
        "mode": "rule",
        "log-level": "info",
        "unified-delay": True,
        "tcp-concurrent": True,
        "find-process-mode": "strict",
        "dns": copy.deepcopy(DEFAULT_DNS_CONFIG),
        "profile": {"store-selected": True, "store-fake-ip": False},
        "sniffer": {
            "enable": True,
            "parse-pure-ip": True,
            "sniff": {
                "TLS": {"ports": [443, 8443]},
                "HTTP": {"ports": [80, "8080-8880"], "override-destination": True},
                "QUIC": {"ports": [443, 8443]},
            },
        },
        "geodata-mode": True,
        "geo-auto-update": True,
        "geodata-loader": "standard",
        "geo-update-interval": 24,
        "geox-url": {
            "geoip": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat",
            "geosite": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
            "mmdb": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb",
            "asn": "https://github.com/xishang0128/geoip/releases/download/latest/GeoLite2-ASN.mmdb",
        },
    }


def default_template_config(template: str) -> Json:
    return {
        "schema": TEMPLATE_CONFIG_SCHEMA,
        "template": template,
        "enabledProxyGroups": get_modules_for_template(template),
        "hiddenProxyGroups": [],
        "customProxyGroups": [],
        "proxyGroupAdvanced": {},
        "proxyGroupAdvancedModeEnabled": False,
        "customRuleSets": [],
        "builtinRuleEdits": {},
        "customRules": [],
        "ruleOrder": [],
        "cnIpNoResolve": DEFAULTS["cnIpNoResolve"],
        "experimentalCnUseCnRuleSet": DEFAULTS["experimentalCnUseCnRuleSet"],
        "dialerProxyGroups": [],
        "proxyGroupNameOverrides": {},
        "dnsYaml": DEFAULTS["dnsYaml"],
        "mixedPort": DEFAULTS["mixedPort"],
        "allowLan": DEFAULTS["allowLan"],
        "testUrl": DEFAULTS["testUrl"],
        "testInterval": DEFAULTS["testInterval"],
        "ruleProviderBaseUrl": DEFAULTS["ruleProviderBaseUrl"],
        "sharedHealthChecks": DEFAULTS["sharedHealthChecks"],
    }


# 编辑器“基础与 DNS 配置”的初始 YAML（新建配置时预填）
DEFAULT_BASE_CONFIG_YAML: str = (DATA_DIR / "default_base_config.yaml").read_text(encoding="utf-8")
