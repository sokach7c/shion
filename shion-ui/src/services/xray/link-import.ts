import {
  ALPNS,
  createOutbound,
  FINGERPRINTS,
  NETWORKS,
  SS_METHODS,
  securitiesFor,
  supportsFlow,
  uniqueTag,
  validateOutbound,
} from '@/services/xray/model';
import type {
  Alpn,
  Fingerprint,
  Flow,
  Network,
  OutboundProtocol,
  Security,
  SsMethod,
  XhttpMode,
  XrayOutbound,
} from '@/services/xray/types';
import { errorMessage } from '@/utils/errors';

/**
 * 分享链接 → 出站（参考原项目 outbound-link-parser）：
 * 支持 vless、vmess、trojan、ss、hysteria2 / hy2、socks / socks5、http / https 代理链接，
 * 每行一条；整段 Base64（订阅内容）会先解码。订阅地址本身需要后端拉取，这里只给出提示。
 */
export type ImportItem =
  | { key: string; line: string; ok: true; name: string; outbound: XrayOutbound }
  | { key: string; line: string; ok: false; error: string };

export type Draft = {
  protocol: OutboundProtocol;
  name: string;
  address: string;
  port: number;
  secret?: string;
  username?: string;
  method?: string;
  flow?: string;
  params?: URLSearchParams;
  /** 未写 security 时的默认值，如 trojan 默认 TLS */
  fallbackSecurity?: Security;
};

function decodeBase64(value: string) {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function validPort(value: unknown, fallback = 443) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : fallback;
}

/** 备注转为合法标签：仅保留字母、数字、下划线、点、@ 与 -。 */
function tagFrom(name: string, protocol: OutboundProtocol) {
  const slug = name
    .normalize('NFKD')
    .replace(/[^\w.@-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return slug || `${protocol}-out`;
}

function network(params: URLSearchParams): Network {
  const raw = params.get('type') || 'tcp';
  const value = raw === 'raw' || raw === 'http' ? 'tcp' : raw;
  if (!NETWORKS.includes(value as Network)) throw new Error(`不支持 ${raw} 传输。`);
  return value as Network;
}

function build(draft: Draft, taken: string[]): XrayOutbound {
  const params = draft.params ?? new URLSearchParams();
  const outbound = createOutbound(draft.protocol, []);
  outbound.tag = uniqueTag(tagFrom(draft.name, draft.protocol), taken);
  outbound.remark = draft.name;
  outbound.address = draft.address;
  outbound.port = draft.port;
  if (draft.secret !== undefined) outbound.secret = draft.secret;
  if (draft.username !== undefined) outbound.username = draft.username;
  if (draft.method) {
    if (!SS_METHODS.includes(draft.method as SsMethod))
      throw new Error(`不支持 Shadowsocks 加密方式 ${draft.method}。`);
    outbound.method = draft.method as SsMethod;
  }

  if (draft.protocol === 'hysteria') {
    outbound.security = 'tls';
  } else if (['vless', 'vmess', 'trojan'].includes(draft.protocol)) {
    const net = network(params);
    outbound.transport = {
      network: net,
      path: params.get('path') ?? (net === 'tcp' || net === 'grpc' ? '' : '/'),
      host: params.get('host') ?? '',
      serviceName: net === 'grpc' ? (params.get('serviceName') ?? params.get('path') ?? '') : '',
      mode: (net === 'xhttp' ? (params.get('mode') ?? 'auto') : 'auto') as XhttpMode,
    };
    const requested = params.get('security') || draft.fallbackSecurity || 'none';
    const security = (requested === 'xtls' ? 'tls' : requested) as Security;
    const allowed = securitiesFor(draft.protocol, net);
    if (!allowed.includes(security))
      throw new Error(`${draft.protocol.toUpperCase()} + ${net} 不支持 ${requested} 安全层。`);
    outbound.security = security;
  } else {
    outbound.security = 'none';
  }

  const fingerprint = params.get('fp') ?? '';
  const fp = (FINGERPRINTS.includes(fingerprint as Fingerprint) ? fingerprint : 'chrome') as Fingerprint;
  if (outbound.security === 'tls') {
    outbound.tls = {
      ...outbound.tls,
      serverName: params.get('sni') ?? params.get('peer') ?? '',
      alpn: (params.get('alpn') ?? (draft.protocol === 'hysteria' ? 'h3' : ''))
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is Alpn => ALPNS.includes(item as Alpn)),
      fingerprint: draft.protocol === 'hysteria' && !fingerprint ? '' : fp,
      allowInsecure: params.get('insecure') === '1' || params.get('allowInsecure') === '1',
    };
  }
  if (outbound.security === 'reality') {
    outbound.reality = {
      serverName: params.get('sni') ?? '',
      publicKey: params.get('pbk') ?? params.get('publicKey') ?? '',
      shortId: params.get('sid') ?? params.get('shortId') ?? '',
      fingerprint: fp,
      spiderX: params.get('spx') ?? '/',
    };
  }
  const flow = draft.flow ?? params.get('flow') ?? '';
  if (flow && flow !== 'xtls-rprx-vision' && flow !== 'xtls-rprx-vision-udp443')
    throw new Error(`不支持流控 ${flow}。`);
  outbound.flow = supportsFlow(outbound.protocol, outbound.transport.network, outbound.security) ? (flow as Flow) : '';
  return outbound;
}

function parseUrl(line: string) {
  try {
    return new URL(line);
  } catch {
    throw new Error('链接格式无效。');
  }
}

function parseVmess(line: string): Draft {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(decodeBase64(line.slice('vmess://'.length))) as Record<string, unknown>;
  } catch {
    throw new Error('VMess 链接内容无法解码。');
  }
  if (Number(json.aid ?? 0) > 0) throw new Error('不支持非零 alterId 的 VMess。');
  const params = new URLSearchParams();
  params.set('type', String(json.net ?? 'tcp'));
  params.set('security', json.tls === 'tls' ? 'tls' : 'none');
  for (const key of ['host', 'path', 'sni', 'fp', 'alpn', 'mode'])
    if (json[key] != null && json[key] !== '') params.set(key, String(json[key]));
  return {
    protocol: 'vmess',
    name: String(json.ps ?? ''),
    address: String(json.add ?? ''),
    port: validPort(json.port),
    secret: String(json.id ?? ''),
    params,
  };
}

function parseShadowsocks(line: string): Draft {
  const hashIndex = line.indexOf('#');
  const name = hashIndex >= 0 ? safeDecode(line.slice(hashIndex + 1)) : '';
  const body = (hashIndex >= 0 ? line.slice(0, hashIndex) : line).slice('ss://'.length);
  const queryIndex = body.indexOf('?');
  const core = queryIndex >= 0 ? body.slice(0, queryIndex) : body;
  const query = new URLSearchParams(queryIndex >= 0 ? body.slice(queryIndex + 1) : '');
  if (query.get('plugin')) throw new Error('不支持带插件的 Shadowsocks。');
  let userInfo: string;
  let hostPort: string;
  try {
    const at = core.lastIndexOf('@');
    if (at >= 0) {
      const encoded = core.slice(0, at);
      userInfo = encoded.includes(':') ? safeDecode(encoded) : decodeBase64(safeDecode(encoded));
      hostPort = core.slice(at + 1).replace(/\/+$/, '');
    } else {
      const decoded = decodeBase64(core);
      const split = decoded.lastIndexOf('@');
      if (split < 0) throw new Error();
      userInfo = decoded.slice(0, split);
      hostPort = decoded.slice(split + 1);
    }
  } catch {
    throw new Error('Shadowsocks 链接内容无法解码。');
  }
  const separator = userInfo.indexOf(':');
  if (separator < 0) throw new Error('Shadowsocks 链接缺少加密方式或密码。');
  const endpoint = new URL(`tcp://${hostPort}`);
  return {
    protocol: 'shadowsocks',
    name,
    address: endpoint.hostname.replace(/^\[|\]$/g, ''),
    port: validPort(endpoint.port),
    method: userInfo.slice(0, separator),
    secret: userInfo.slice(separator + 1),
  };
}

function parseLine(line: string): Draft {
  const scheme = line.slice(0, line.indexOf('://')).toLowerCase();
  switch (scheme) {
    case 'vmess':
      return parseVmess(line);
    case 'ss':
      return parseShadowsocks(line);
    case 'vless':
    case 'trojan': {
      const url = parseUrl(line);
      return {
        protocol: scheme,
        name: safeDecode(url.hash.slice(1)),
        address: url.hostname.replace(/^\[|\]$/g, ''),
        port: validPort(url.port),
        secret: safeDecode(url.username),
        params: url.searchParams,
        fallbackSecurity: scheme === 'trojan' ? 'tls' : 'none',
      };
    }
    case 'hysteria2':
    case 'hy2': {
      const url = parseUrl(line);
      if (url.searchParams.get('obfs')) throw new Error('暂不支持 Hysteria2 混淆（obfs），请手动配置。');
      const auth = url.password ? `${safeDecode(url.username)}:${safeDecode(url.password)}` : safeDecode(url.username);
      return {
        protocol: 'hysteria',
        name: safeDecode(url.hash.slice(1)),
        address: url.hostname.replace(/^\[|\]$/g, ''),
        port: validPort(url.port),
        secret: auth,
        params: url.searchParams,
      };
    }
    case 'socks':
    case 'socks5':
    case 'http':
    case 'https': {
      const url = parseUrl(line);
      // 带路径或查询参数的 http(s) 地址视为订阅地址
      if ((scheme === 'http' || scheme === 'https') && ((url.pathname && url.pathname !== '/') || url.search)) {
        throw new Error('这是订阅地址：需要后端拉取，当前没有服务器接口。请在浏览器打开该地址，复制内容后粘贴到这里。');
      }
      if (scheme === 'https') throw new Error('暂不支持 HTTPS 代理出站。');
      return {
        protocol: scheme === 'http' ? 'http' : 'socks',
        name: safeDecode(url.hash.slice(1)),
        address: url.hostname.replace(/^\[|\]$/g, ''),
        port: validPort(url.port, scheme === 'http' ? 8080 : 1080),
        username: safeDecode(url.username),
        secret: safeDecode(url.password),
      };
    }
    default:
      throw new Error(scheme ? `不支持 ${scheme}:// 链接。` : '不是分享链接。');
  }
}

/** 把粘贴的文本拆成链接：整段 Base64 的订阅内容先解码。 */
export function splitLinks(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let source = trimmed;
  if (!trimmed.includes('://') && /^[\w+/=\s-]+$/.test(trimmed)) {
    try {
      const decoded = decodeBase64(trimmed.replace(/\s+/g, ''));
      if (decoded.includes('://')) source = decoded;
    } catch {
      // 不是 Base64，按原文逐行解析
    }
  }
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 逐行解析；标签在已有出站与本批之间去重，并按出站规则校验。 */
export function parseShareLinks(text: string, existing: XrayOutbound[]): ImportItem[] {
  const taken = existing.map((item) => item.tag);
  const accepted: XrayOutbound[] = [];
  return splitLinks(text).map((line, index) => {
    const key = `${index}-${line.slice(0, 24)}`;
    try {
      const draft = parseLine(line);
      if (!draft.address) throw new Error('缺少服务器地址。');
      const outbound = build(draft, taken);
      const invalid = validateOutbound(outbound, [...existing, ...accepted]);
      if (invalid) throw new Error(invalid.message);
      taken.push(outbound.tag);
      accepted.push(outbound);
      return { key, line, ok: true, name: draft.name || outbound.tag, outbound };
    } catch (error) {
      return { key, line, ok: false, error: errorMessage(error, '无法解析。') };
    }
  });
}
