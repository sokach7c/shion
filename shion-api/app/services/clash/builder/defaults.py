"""默认配置：基础配置补丁、模板预设与 SubBoost 模板配置。"""

from __future__ import annotations

import copy

from app.parsers.util import Json
from app.services.clash.builder.names import MODULE_BY_ID
from app.services.clash.builder.rules import get_modules_for_template, module_rule_key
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
    "mixedPort": 7897,
    "allowLan": False,
}

DEFAULT_TEMPLATE_TYPE = "personal"
TEMPLATE_TYPES = ("minimal", "standard", "personal", "full")
TEMPLATE_PRESETS: dict[str, Json] = {
    "minimal": {"id": "minimal", "name": "精简版", "description": "基础代理组 + 国内外分流，适合轻度用户"},
    "standard": {"id": "standard", "name": "标准版", "description": "完整代理组 + 常用规则，满足大部分需求"},
    "personal": {
        "id": "personal",
        "name": "个人版",
        "description": "标准版 + 独立 AI 分组 + Spotify、推特、云服务、支付平台与加密货币",
    },
    "full": {"id": "full", "name": "完整版", "description": "全部功能 + 扩展规则集，适合高级用户"},
}
BUILTIN_TEMPLATE_IDS = {key: f"builtin-{key}" for key in TEMPLATE_TYPES}


def default_builtin_rule_edits(template: str, enabled_groups: list[str] | None = None) -> Json:
    if template != "personal":
        return {}
    groups = get_modules_for_template(template) if enabled_groups is None else enabled_groups
    return {
        module_rule_key("ai", rule): {"enabled": False}
        for group, rule in (("chatgpt", "openai"), ("anthropic", "anthropic"))
        if group in groups
    }


def template_list() -> list[Json]:
    out = []
    for key in TEMPLATE_TYPES:
        groups = get_modules_for_template(key)
        edits = default_builtin_rule_edits(key, groups)
        rule_count = sum(
            1
            for g in groups
            if g in MODULE_BY_ID
            for rule in MODULE_BY_ID[g]["rules"]
            if (edits.get(module_rule_key(g, rule["id"])) or {}).get("enabled") is not False
        )
        out.append({**TEMPLATE_PRESETS[key], "groupCount": len(groups), "ruleCount": rule_count})
    return out


def normalize_template_type(value: object) -> str:
    return value if value in TEMPLATE_TYPES else DEFAULT_TEMPLATE_TYPE


def default_user_config(template: str, enabled_groups: list[str] | None = None) -> Json:
    groups = get_modules_for_template(template) if enabled_groups is None else enabled_groups
    return {
        "enabledGroups": groups,
        "enabledRules": groups,
        "builtinRuleEdits": default_builtin_rule_edits(template, groups),
        **copy.deepcopy(DEFAULTS),
    }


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
        "builtinRuleEdits": default_builtin_rule_edits(template),
        "customRules": [],
        "ruleOrder": [],
        "cnIpNoResolve": DEFAULTS["cnIpNoResolve"],
        "experimentalCnUseCnRuleSet": DEFAULTS["experimentalCnUseCnRuleSet"],
        "dialerProxyGroups": [],
        "proxyGroupNameOverrides": {},
        "dnsYaml": DEFAULT_BASE_CONFIG_YAML,
        "mixedPort": DEFAULTS["mixedPort"],
        "allowLan": DEFAULTS["allowLan"],
        "testUrl": DEFAULTS["testUrl"],
        "testInterval": DEFAULTS["testInterval"],
        "ruleProviderBaseUrl": DEFAULTS["ruleProviderBaseUrl"],
        "sharedHealthChecks": DEFAULTS["sharedHealthChecks"],
    }


# 编辑器“基础与 DNS 配置”的初始 YAML（新建配置时预填）
DEFAULT_BASE_CONFIG_YAML: str = (DATA_DIR / "default_base_config.yaml").read_text(encoding="utf-8")
