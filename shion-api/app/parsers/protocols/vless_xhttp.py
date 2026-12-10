"""VLESS XHTTP：Xray extra / downloadSettings 映射为 Mihomo xhttp-opts。"""

from __future__ import annotations

import math
import re
from typing import Any

from app.parsers.mihomo import (
    XHTTP_RANGE_FIELDS,
    XHTTP_REUSE_RANGE_FIELDS,
    is_reality_public_key,
    normalize_reality_short_id,
    normalize_string,
    normalize_xhttp_fields,
    normalize_xhttp_reuse,
)
from app.parsers.util import Json, ParseError, SearchParams, is_int, is_record, js_number_text, parse_json_object

EXTRA_FIELDS = {
    "headers": "headers", "noGRPCHeader": "no-grpc-header", "xPaddingBytes": "x-padding-bytes",
    "xPaddingObfsMode": "x-padding-obfs-mode", "xPaddingKey": "x-padding-key",
    "xPaddingHeader": "x-padding-header", "xPaddingPlacement": "x-padding-placement",
    "xPaddingMethod": "x-padding-method", "uplinkHTTPMethod": "uplink-http-method",
    "sessionIDPlacement": "session-placement", "sessionIDKey": "session-key",
    "sessionIDTable": "session-table", "sessionIDLength": "session-length",
    "seqPlacement": "seq-placement", "seqKey": "seq-key",
    "uplinkDataPlacement": "uplink-data-placement", "uplinkDataKey": "uplink-data-key",
    "uplinkChunkSize": "uplink-chunk-size", "scMaxEachPostBytes": "sc-max-each-post-bytes",
    "scMinPostsIntervalMs": "sc-min-posts-interval-ms",
}  # fmt: skip
REUSE_FIELDS = {
    "maxConcurrency": "max-concurrency", "maxConnections": "max-connections",
    "cMaxReuseTimes": "c-max-reuse-times", "hMaxRequestTimes": "h-max-request-times",
    "hMaxReusableSecs": "h-max-reusable-secs", "hKeepAlivePeriod": "h-keep-alive-period",
}  # fmt: skip
# 这些字段作用于下行 GET 请求，但 Mihomo 无法单独覆盖
DOWNLOAD_SHARED_DEFAULTS: Json = {
    "x-padding-bytes": "100-1000", "x-padding-obfs-mode": False,
    "x-padding-key": "x_padding", "x-padding-header": "X-Padding", "x-padding-placement": "queryInHeader",
    "x-padding-method": "repeat-x", "session-placement": "path",
    "session-key": "", "seq-placement": "path",
}  # fmt: skip
_TLS_UNSUPPORTED = (
    "echConfigList", "echForceQuery", "echServerKeys", "echSockopt", "mldsa65Verify", "pinnedPeerCertSha256",
    "verifyPeerCertByName", "pinnedPeerCertificateChainSha256", "certificates", "verifyPeerCertInNames",
    "disableSystemRoot", "useSystemCA", "minVersion", "maxVersion", "cipherSuites", "curvePreferences",
    "enableSessionResumption",
)  # fmt: skip


def _num(text: Any) -> float:
    try:
        return float(str(text).strip() or "0")
    except ValueError:
        return math.nan


def _object(value: Any, label: str) -> Json:
    if not is_record(value):
        raise ParseError(f"XHTTP {label} 需要 JSON 对象")
    return value


def _json_object(raw: str, label: str) -> Json:
    parsed = parse_json_object(raw)
    if parsed is None:
        raise ParseError(f"XHTTP {label} 需要有效 JSON 对象")
    return parsed


def _map_fields(source: Json, names: dict[str, str]) -> Json:
    return {target: source[key] for key, target in names.items() if source.get(key) is not None}


def _source_range(value: Any, field: str) -> str:
    raw = (
        js_number_text(value)
        if isinstance(value, (int, float)) and not isinstance(value, bool)
        else value
        if isinstance(value, str)
        else "invalid"
    )
    text = "-".join(part.strip() for part in raw.strip().split("-")) or "0"
    if not re.fullmatch(r"\+?\d+(?:-\+?\d+)?", text):
        raise ParseError(f"XHTTP {field} 需要非负整数或范围")
    values = sorted(int(part) for part in text.split("-"))
    low, high = values[0], values[-1]
    if high > 2147483647:
        raise ParseError(f"XHTTP {field} 范围无效")
    return str(low) if low == high else f"{low}-{high}"


def _map_reuse(value: Any) -> Json:
    mapped = _map_fields(_object(value if value is not None else {}, "xmux"), REUSE_FIELDS)
    for key in XHTTP_REUSE_RANGE_FIELDS:
        if mapped.get(key) is not None:
            mapped[key] = _source_range(mapped[key], key)
    return normalize_xhttp_reuse(mapped)


def _apply_source_defaults(value: Json) -> Json:
    out = normalize_xhttp_fields(value)
    reuse = normalize_xhttp_reuse(out.get("reuse-settings") if out.get("reuse-settings") is not None else {})

    def high(key: str) -> float:
        return _num(str(reuse.get(key) or "0").split("-")[-1])

    if high("max-concurrency") > 0 and high("max-connections") > 0:
        raise ParseError("XHTTP xmux maxConcurrency 与 maxConnections 不能同时大于零")
    if all(high(key) == 0 for key in XHTTP_REUSE_RANGE_FIELDS) and not reuse.get("h-keep-alive-period"):
        reuse.update({"max-connections": "3", "h-max-request-times": "600-900", "h-max-reusable-secs": "1800-3000"})
    out["reuse-settings"] = reuse
    out["session-table"] = out.get("session-table") or "uuid"
    if out["session-table"] != "uuid" and _num(str(out.get("session-length") or "0").split("-")[0]) == 0:
        raise ParseError("XHTTP sessionIDTable 需要正数 sessionIDLength")
    if out.get("uplink-http-method") is not None:
        out["uplink-http-method"] = str(out["uplink-http-method"]).upper() or "POST"
    placement = out.get("uplink-data-placement") or "auto"
    if not out.get("uplink-data-key") and placement != "body":
        out["uplink-data-key"] = "x_data" if placement == "cookie" else "X-Data"
    if placement == "header" and (not out.get("uplink-chunk-size") or out.get("uplink-chunk-size") == "0"):
        out["uplink-chunk-size"] = "3000-4000"
    if out.get("x-padding-obfs-mode") is True:
        for key in ("x-padding-key", "x-padding-header", "x-padding-placement", "x-padding-method"):
            out[key] = out.get(key) or DOWNLOAD_SHARED_DEFAULTS[key]
    return out


def _string_field(source: Json, key: str, fallback: str = "") -> str:
    if source.get(key) is None:
        return fallback
    if not isinstance(source[key], str):
        raise ParseError(f"XHTTP {key} 需要字符串")
    return source[key]


def _map_extra(source: Json, defaults: bool = True) -> Json:
    out = _map_fields(source, EXTRA_FIELDS)
    for field in XHTTP_RANGE_FIELDS:
        if out.get(field) is not None:
            out[field] = _source_range(out[field], field)
    for field, fallback in (
        ("x-padding-bytes", "100-1000"),
        ("sc-max-each-post-bytes", "1000000"),
        ("sc-min-posts-interval-ms", "30"),
    ):
        if out.get(field) == "0":
            out[field] = fallback
    if any(_num(part) == 0 for part in str(out.get("x-padding-bytes", "1")).split("-")):
        raise ParseError("XHTTP xPaddingBytes 不能包含零端点")
    out["reuse-settings"] = _map_reuse(source.get("xmux"))
    if _string_field(source, "sessionIDTable") == "uuid":
        raise ParseError("XHTTP sessionIDTable 字符表 uuid 无法由 Mihomo 同名保留字表达")
    if source.get("headers") is not None:
        headers = _object(source["headers"], "headers")
        if any(str(key).lower() == "host" for key in headers):
            raise ParseError("XHTTP Host 请使用 host 字段，不要放在 extra.headers 中")
    return _apply_source_defaults(out) if defaults else normalize_xhttp_fields(out)


def _effective_shared(options: Json, key: str, fallback: Any) -> Any:
    if (
        key.startswith("x-padding-")
        and key not in ("x-padding-bytes", "x-padding-obfs-mode")
        and not options.get("x-padding-obfs-mode")
    ):
        return fallback
    if key == "session-key":
        placement = options.get("session-placement")
        if not options.get(key) and placement == "header":
            return "X-Session"
        if not options.get(key) and placement in ("cookie", "query"):
            return "x_session"
    value = options.get(key)
    return fallback if value is None or value == "" else value


def _map_download(value: Any, main: Json) -> Json:
    source = _object(value, "downloadSettings")
    network = _string_field(source, "network", "xhttp")
    if network not in ("xhttp", "splithttp"):
        raise ParseError("XHTTP 下行仅支持 xhttp/splithttp 网络")
    server = _string_field(source, "address").strip()
    port = (
        int(source["port"]) if isinstance(source.get("port"), str) and source["port"].isdigit() else source.get("port")
    )
    if not server or not is_int(port) or not 1 <= port <= 65535:
        raise ParseError("XHTTP downloadSettings 需要有效 address 和 port")
    security = _string_field(source, "security", "none")
    if security not in ("", "none", "tls", "reality"):
        raise ParseError("XHTTP 下行 security 不受支持")
    for key in ("sockopt", "finalmask"):
        if source.get(key) is not None:
            raise ParseError(f"XHTTP 下行 {key} 无法转换为 Mihomo 设置")
    transport_raw = (
        source.get("xhttpSettings") if source.get("xhttpSettings") is not None else source.get("splithttpSettings")
    )
    transport = _object(transport_raw if transport_raw is not None else {}, "下行 xhttpSettings")
    effective = transport if transport.get("extra") is None else _object(transport["extra"], "下行 extra")
    mapped = _map_extra(effective)
    for key, fallback in DOWNLOAD_SHARED_DEFAULTS.items():
        if _effective_shared(mapped, key, fallback) != _effective_shared(main, key, fallback):
            raise ParseError(f"XHTTP 下行独立 {key} 无法由 Mihomo 表达")
    if effective.get("downloadSettings") is not None:
        raise ParseError("XHTTP 不支持嵌套 downloadSettings")
    tls_raw = source.get("realitySettings") if security == "reality" else source.get("tlsSettings")
    tls = _object(tls_raw if tls_raw is not None else {}, "下行安全设置")
    for key in _TLS_UNSUPPORTED:
        item = tls.get(key)
        if item is not None and item is not False and item != "" and item != []:
            raise ParseError(f"XHTTP 下行 {key} 无法转换为 Mihomo 设置")
    path = _string_field(transport, "path", "/") or "/"
    if "?" in path:
        raise ParseError("XHTTP 下行 path 查询参数无法由 Mihomo 表达")
    alpn = tls.get("alpn") if tls.get("alpn") is not None else []
    if not isinstance(alpn, list) or any(not isinstance(v, str) for v in alpn):
        raise ParseError("XHTTP 下行 alpn 需要字符串数组")
    if tls.get("allowInsecure") is not None and not isinstance(tls["allowInsecure"], bool):
        raise ParseError("XHTTP 下行 allowInsecure 需要布尔值")
    result: Json = {
        "server": server,
        "port": port,
        "tls": security in ("tls", "reality"),
        "servername": _string_field(tls, "serverName"),
        "client-fingerprint": _string_field(tls, "fingerprint", "chrome" if security == "reality" else ""),
        "skip-cert-verify": tls.get("allowInsecure") is True,
        "alpn": alpn,
        "ech-opts": {"enable": False},
        "path": path,
        "host": _string_field(transport, "host"),
        "headers": mapped.get("headers") or {},
        "reuse-settings": mapped.get("reuse-settings") or {},
        "reality-opts": {"public-key": ""},
    }
    if security == "reality":
        key = normalize_string(tls.get("password") or tls.get("publicKey"))
        if not key or not is_reality_public_key(key):
            raise ParseError("XHTTP 下行 Reality 缺少有效 publicKey/password")
        reality: Json = {"public-key": key}
        if short_id := normalize_reality_short_id(tls.get("shortId")):
            reality["short-id"] = short_id
        support = tls.get("support-x25519mlkem768")
        if support is not None:
            if not isinstance(support, bool):
                raise ParseError("XHTTP 下行 Reality support-x25519mlkem768 需要布尔值")
            reality["support-x25519mlkem768"] = support
        result["reality-opts"] = reality
    return result


def merge_xhttp_extra(params: SearchParams, legacy: Json) -> Json:
    """标准 extra 加上历史扁平别名；显式查询字段优先。"""
    extra = _json_object(params.get("extra") or "", "extra") if params.has("extra") else {}
    is_source = params.has("extra") or params.has("downloadSettings")
    mapped = _map_extra(extra, False) if is_source else {}
    result: Json = {**mapped, **legacy}
    if mapped.get("headers") or legacy.get("headers"):
        result["headers"] = {**(mapped.get("headers") or {}), **(legacy.get("headers") or {})}
    if mapped.get("reuse-settings") or legacy.get("reuse-settings"):
        result["reuse-settings"] = {**(mapped.get("reuse-settings") or {}), **(legacy.get("reuse-settings") or {})}
    for source, target in {**EXTRA_FIELDS, **REUSE_FIELDS}.items():
        if target in ("headers", "no-grpc-header"):
            continue
        raw = next(
            (v for v in (params.get(k) for k in (target, target.replace("-", "_"), source)) if v not in (None, "")),
            None,
        )
        if raw is None:
            continue
        if source in REUSE_FIELDS:
            result["reuse-settings"] = {**(result.get("reuse-settings") or {}), target: raw}
        else:
            result[target] = raw
    if params.has("noGRPCHeader"):
        result["no-grpc-header"] = params.get("noGRPCHeader")
    if is_source:
        result = _apply_source_defaults(result)
    if params.has("extra") and "?" in str(result.get("path") or ""):
        raise ParseError("XHTTP path 查询参数无法由 Mihomo 表达")
    if (
        params.has("extra")
        and result.get("mode") != "packet-up"
        and (
            str(result.get("uplink-data-placement")) in ("header", "cookie")
            or result.get("uplink-http-method") == "GET"
        )
    ):
        raise ParseError("XHTTP header/cookie 上传及 GET 需要显式 packet-up 模式")
    download = extra.get("downloadSettings")
    if params.has("downloadSettings"):
        download = _json_object(params.get("downloadSettings") or "", "downloadSettings")
    if download is not None:
        result["download-settings"] = {
            **_map_download(download, normalize_xhttp_fields(result)),
            **(legacy.get("download-settings") or {}),
        }
    if result.get("mode") == "stream-one" and result.get("download-settings"):
        raise ParseError("XHTTP stream-one 不支持 downloadSettings")
    return normalize_xhttp_fields(result)
