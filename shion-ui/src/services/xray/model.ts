import { sourceIPError } from '@/services/plans/model';
import { isCloudflare, isPrivateAddress, realityTargetHost } from '@/services/xray/addresses';
import { listenerConflict } from '@/services/xray/diff';
import {
  generateRealityShortIds,
  generateShadowsocks2022Password,
  generateUuid,
  generateX25519KeyPair,
} from '@/services/xray/keys';
import type {
  FieldError,
  Flow,
  ForwardNetwork,
  InboundProtocol,
  Network,
  OutboundProtocol,
  PortForward,
  RoutingRule,
  Security,
  TlsSettings,
  Transport,
  XrayInbound,
  XrayOutbound,
  XraySettings,
} from '@/services/xray/types';

/**
 * Xray 配置模型（参考原项目 node-proxy-config，保留常用协议与字段）：
 * 入站、出站、路由规则与全局设置，最终由 generate.ts 生成 Xray config.json。
 */

export const INBOUND_PROTOCOLS = ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'mixed', 'http'] as const;

export const OUTBOUND_PROTOCOLS = [
  'freedom',
  'blackhole',
  'vless',
  'vmess',
  'trojan',
  'shadowsocks',
  'hysteria',
  'socks',
  'http',
  'wireguard',
] as const;

export const NETWORKS = ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp', 'kcp'] as const;

export const FINGERPRINTS = ['chrome', 'firefox', 'safari', 'ios', 'edge', 'random', 'randomized'] as const;

export const ALPNS = ['h3', 'h2', 'http/1.1'] as const;

export const flowLabels: Record<Flow, string> = {
  '': '无流控',
  'xtls-rprx-vision': 'Vision',
  'xtls-rprx-vision-udp443': 'Vision UDP443',
};
export const SS_METHODS = [
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  'aes-128-gcm',
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
] as const;

export const SNIFF_TARGETS = ['http', 'tls', 'quic', 'fakedns'] as const;

export const RULE_NETWORKS = ['tcp', 'udp'] as const;
export const RULE_PROTOCOLS = ['http', 'tls', 'quic', 'bittorrent'] as const;
export const FORWARD_NETWORKS: readonly ForwardNetwork[] = ['tcp,udp', 'tcp', 'udp'];
export const forwardNetworkLabels: Record<ForwardNetwork, string> = {
  'tcp,udp': 'TCP + UDP',
  tcp: '仅 TCP',
  udp: '仅 UDP',
};

export const protocolLabels: Record<InboundProtocol | OutboundProtocol, string> = {
  wireguard: 'WARP / WireGuard',
  vless: 'VLESS',
  vmess: 'VMess',
  trojan: 'Trojan',
  shadowsocks: 'Shadowsocks',
  hysteria: 'Hysteria2',
  mixed: 'Mixed',
  http: 'HTTP',
  socks: 'SOCKS',
  freedom: 'Freedom',
  blackhole: 'Blackhole',
};

export const protocolHints: Record<InboundProtocol | OutboundProtocol, string> = {
  wireguard: '由 WARP 账户生成，私钥只通过加密通道下发。',
  vless: '轻量无加密协议，推荐配合 REALITY 或 TLS',
  vmess: '协议自带加密。Xray 已标记为不推荐，新配置建议优先使用 VLESS。',
  trojan: '需要 TLS。Xray 已标记为不推荐，新配置建议优先使用 VLESS。',
  shadowsocks: '支持套餐多用户。Xray 已标记为不推荐，新配置建议优先使用 VLESS。',
  hysteria: '基于 QUIC，弱网下表现好，需要 TLS',
  mixed: '同端口提供 SOCKS5 与 HTTP 代理',
  http: '普通 HTTP 代理',
  socks: 'SOCKS5 上游代理',
  freedom: '直连出站，可设置解析策略',
  blackhole: '丢弃流量，用于阻断',
};

export const protocolTone: Record<InboundProtocol, 'violet' | 'sky' | 'amber' | 'teal' | 'rose' | 'neutral'> = {
  vless: 'violet',
  vmess: 'sky',
  trojan: 'amber',
  shadowsocks: 'teal',
  hysteria: 'rose',
  mixed: 'neutral',
  http: 'neutral',
};

export const networkLabels: Record<Network, string> = {
  tcp: 'TCP',
  ws: 'WebSocket',
  grpc: 'gRPC',
  httpupgrade: 'HTTPUpgrade',
  xhttp: 'XHTTP',
  kcp: 'mKCP',
};

const deprecatedTransportHint = 'Xray 已标记为不推荐，新配置建议优先使用 XHTTP。';
export const networkHints: Partial<Record<Network, string>> = {
  ws: deprecatedTransportHint,
  grpc: deprecatedTransportHint,
  httpupgrade: deprecatedTransportHint,
  kcp: 'mKCP 基于 UDP，抗丢包但流量开销更大。',
};

export const securityLabels: Record<Security, string> = { none: '无', tls: 'TLS', reality: 'REALITY' };

/** 有独立传输层（streamSettings）的协议。 */
export function hasTransport(protocol: InboundProtocol | OutboundProtocol) {
  return protocol === 'vless' || protocol === 'vmess' || protocol === 'trojan';
}

export function usesUserAuthorization(protocol: InboundProtocol) {
  return INBOUND_PROTOCOLS.includes(protocol);
}

export function userAuthorizedInbound(inbound: XrayInbound): XrayInbound {
  return {
    ...inbound,
    forbidDirectUse: inbound.forbidDirectUse ?? false,
    ipFilter: inbound.ipFilter ?? { mode: 'off', entries: [] },
    clients: [],
    accounts: [],
    flow: inbound.flow ?? '',
    ss: { ...inbound.ss, password: inbound.ss.method.startsWith('2022-') ? inbound.ss.password : '' },
  };
}

export function hasClients(protocol: InboundProtocol) {
  return protocol === 'vless' || protocol === 'vmess' || protocol === 'trojan' || protocol === 'hysteria';
}

/** 套餐能力独立于编辑器使用 clients、accounts 还是单密码字段。 */
export function supportsPlanAuthorization(protocol: InboundProtocol) {
  return hasClients(protocol) || protocol === 'shadowsocks' || hasAccounts(protocol);
}

export function hasAccounts(protocol: InboundProtocol) {
  return protocol === 'mixed' || protocol === 'http';
}

/** 各协议可用的安全层：REALITY 仅 VLESS 的 TCP / XHTTP / gRPC；Trojan 与 Hysteria2 必须 TLS。 */
export function securitiesFor(protocol: InboundProtocol | OutboundProtocol, network: Network): Security[] {
  if (protocol === 'hysteria') return ['tls'];
  if (protocol === 'trojan') return ['tls'];
  if (protocol === 'vless')
    return network === 'tcp' || network === 'xhttp' || network === 'grpc'
      ? ['none', 'tls', 'reality']
      : ['none', 'tls'];
  if (protocol === 'vmess') return ['none', 'tls'];
  return ['none'];
}

/** XTLS Vision 流控仅 VLESS + TCP + TLS / REALITY。 */
export function supportsFlow(protocol: InboundProtocol | OutboundProtocol, network: Network, security: Security) {
  return protocol === 'vless' && network === 'tcp' && security !== 'none';
}

export function clientSecretLabel(protocol: InboundProtocol | OutboundProtocol) {
  if (['trojan', 'shadowsocks', 'socks', 'http'].includes(protocol)) return '密码';
  if (protocol === 'hysteria') return '认证密码';
  return 'UUID';
}

export function newSecret(protocol: InboundProtocol | OutboundProtocol) {
  return protocol === 'vless' || protocol === 'vmess'
    ? generateUuid()
    : generateShadowsocks2022Password('2022-blake3-aes-128-gcm').replace(/[=+/]/g, '').slice(0, 20);
}

let seq = 0;
export function newId(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}${seq.toString(36)}`;
}

const emptyTransport = (): Transport => ({ network: 'tcp', path: '', host: '', serviceName: '', mode: 'auto' });
const emptyTls = (): TlsSettings => ({
  serverName: '',
  alpn: [],
  certFile: '/etc/ssl/shion/fullchain.pem',
  keyFile: '/etc/ssl/shion/privkey.pem',
  fingerprint: '',
  allowInsecure: false,
});

type NamedEndpoint =
  | Pick<XrayOutbound, 'id' | 'protocol' | 'port' | 'tag' | 'remark'>
  | Pick<XrayInbound, 'id' | 'protocol' | 'port' | 'tag' | 'remark'>;

export type InboundNameContext = {
  country?: string;
  provider?: string;
  name?: string;
};

const shortInboundProtocols: Partial<Record<InboundProtocol | OutboundProtocol, string>> = {
  shadowsocks: 'SS',
  hysteria: 'Hy2',
};

function inboundDefaultRemark(value: NamedEndpoint, existing: NamedEndpoint[], context?: InboundNameContext) {
  const country = context?.country?.trim() ?? '';
  const provider = context?.provider?.trim() ?? '';
  const node = context?.name?.trim() ?? '';
  const proto = shortInboundProtocols[value.protocol] ?? protocolLabels[value.protocol];
  const prefix = country ? `[${country}]` : '';
  const body = [provider, node, proto].filter(Boolean).join('·');
  const base = `${prefix}${body}`;
  const taken = new Set(existing.filter((item) => item.id !== value.id).map((item) => item.remark));
  for (let n = 1; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 自动标签保留端口后缀；重名序号放在端口之前。 */
export function configurationNames(
  value: NamedEndpoint,
  existing: NamedEndpoint[],
  direction: 'in' | 'out',
  context?: InboundNameContext,
) {
  const builtin = value.protocol === 'freedom' || value.protocol === 'blackhole' || value.protocol === 'wireguard';
  const port =
    !builtin && value.port !== null && Number.isInteger(value.port) && value.port > 0 ? `-${value.port}` : '';
  const base =
    value.protocol === 'freedom'
      ? 'direct'
      : value.protocol === 'blackhole'
        ? 'block'
        : `${value.protocol}-${direction}`;
  const taken = new Set(existing.filter((item) => item.id !== value.id).map((item) => item.tag));
  let tag = `${base}${port}`;
  for (let n = 2; taken.has(tag); n++) tag = `${base}-${n}${port}`;
  if (direction === 'in') {
    return { tag, remark: inboundDefaultRemark(value, existing, context) };
  }
  const name =
    value.protocol === 'freedom' ? '直连' : value.protocol === 'blackhole' ? '阻断' : protocolLabels[value.protocol];
  return { tag, remark: `${name}出站${port ? `[${value.port}]` : ''}` };
}

/** 仅联动尚未被用户修改的默认名称。 */
export function withAutomaticNames<T extends NamedEndpoint>(
  previous: T,
  next: T,
  existing: NamedEndpoint[],
  direction: 'in' | 'out',
  context?: InboundNameContext,
): T {
  const before = configurationNames(previous, existing, direction, context);
  const after = configurationNames(next, existing, direction, context);
  return {
    ...next,
    tag: next.tag === previous.tag && (previous.tag === before.tag || !previous.tag) ? after.tag : next.tag,
    remark:
      next.remark === previous.remark && (previous.remark === before.remark || !previous.remark)
        ? after.remark
        : next.remark,
  };
}

/** 新建入站：端口和 REALITY 站点由用户选择，VLESS 默认 REALITY + Vision。 */
export function createInbound(
  protocol: InboundProtocol,
  existing: XrayInbound[],
  sniffing: boolean,
  context?: InboundNameContext,
): XrayInbound {
  const keys = generateX25519KeyPair();
  const base: XrayInbound = {
    id: newId('in'),
    forbidDirectUse: false,
    ipFilter: { mode: 'off', entries: [] },
    tag: uniqueTag(
      `${protocol}-in`,
      existing.map((item) => item.tag),
    ),
    remark: '',
    enable: true,
    listen: '',
    port: null,
    protocol,
    clients: [],
    flow: '',
    ss: {
      method: '2022-blake3-aes-128-gcm',
      password: generateShadowsocks2022Password('2022-blake3-aes-128-gcm'),
      network: 'tcp,udp',
    },
    accounts: [],
    udp: true,
    transport: emptyTransport(),
    security: securitiesFor(protocol, 'tcp')[0],
    tls: emptyTls(),
    reality: {
      target: '',
      serverNames: [],
      requireMlkem: false,
      privateKey: keys.privateKey,
      publicKey: keys.publicKey,
      shortIds: generateRealityShortIds().slice(0, 3),
      fingerprint: 'chrome',
      spiderX: '/',
    },
    sniffing: { enabled: sniffing, destOverride: ['http', 'tls', 'quic'], routeOnly: true },
  };
  if (protocol === 'vless') {
    base.security = 'reality';
    base.flow = 'xtls-rprx-vision';
  }
  return { ...base, ...configurationNames(base, existing, 'in', context) };
}

export function createOutbound(protocol: OutboundProtocol, existing: XrayOutbound[]): XrayOutbound {
  const tagBase = protocol === 'freedom' ? 'direct' : protocol === 'blackhole' ? 'block' : `${protocol}-out`;
  const base: XrayOutbound = {
    id: newId('out'),
    tag: uniqueTag(
      tagBase,
      existing.map((item) => item.tag),
    ),
    remark: '',
    enabled: true,
    protocol,
    address: '',
    port: 443,
    secret: hasTransport(protocol) || protocol === 'hysteria' || protocol === 'shadowsocks' ? newSecret(protocol) : '',
    username: '',
    method: '2022-blake3-aes-128-gcm',
    flow: '',
    transport: emptyTransport(),
    security: securitiesFor(protocol, 'tcp')[0],
    tls: { ...emptyTls(), certFile: '', keyFile: '', fingerprint: 'chrome' },
    reality: { serverName: '', publicKey: '', shortId: '', fingerprint: 'chrome', spiderX: '/' },
    mux: { enabled: false, concurrency: 8 },
    domainStrategy: 'AsIs',
    sendThrough: '',
  };
  return { ...base, ...configurationNames(base, existing, 'out') };
}

export function createRule(outboundTag: string): RoutingRule {
  return {
    id: newId('rule'),
    name: '',
    enabled: true,
    domains: [],
    ips: [],
    ports: '',
    sourceIps: [],
    networks: [],
    protocols: [],
    inboundTags: [],
    outboundTag,
  };
}

export function createForward(): PortForward {
  return {
    id: newId('fwd'),
    remark: '',
    enable: true,
    listen: '',
    port: null,
    network: 'tcp,udp',
    targetType: 'inbound',
    targetInbound: null,
    targetAddress: '',
    targetPort: null,
  };
}

export function uniqueTag(base: string, tags: string[]) {
  if (!tags.includes(base)) return base;
  let index = 2;
  while (tags.includes(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tagPattern = /^[\w.@-]+$/;

export function validatePortExpression(value: string) {
  if (!value.trim()) return null;
  for (const token of value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const match = token.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) return '请使用端口或范围，例如 80,443,1000-2000。';
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end > 65_535 || start > end) return '端口范围必须在 1–65535 之间，且起始不大于结束。';
  }
  return null;
}

export function validateInbound(
  inbound: XrayInbound,
  others: XrayInbound[],
  forwards: PortForward[] = [],
): FieldError | null {
  if (!inbound.tag.trim() || !tagPattern.test(inbound.tag))
    return { field: 'tag', message: '标签只能包含字母、数字、下划线、点、@ 和 -。' };
  if (others.some((item) => item.tag === inbound.tag))
    return { field: 'tag', message: `标签 ${inbound.tag} 已被其他入站使用。` };
  if (inbound.port === null || !Number.isInteger(inbound.port) || inbound.port < 1 || inbound.port > 65_535)
    return { field: 'port', message: '端口必须是 1–65535 的整数。' };
  if (inbound.enable) {
    const conflict = listenerConflict(inbound, [...others, ...forwards]);
    if (conflict) return { field: 'port', message: conflict };
  }
  const filterError = inbound.ipFilter && sourceIPError(0, inbound.ipFilter);
  if (filterError) return { field: 'ipFilter', message: filterError };
  if (usesUserAuthorization(inbound.protocol) && (inbound.clients.length || inbound.accounts.length))
    return { field: 'clients', message: '此协议仅支持套餐用户授权。' };
  if (inbound.flow && !supportsFlow(inbound.protocol, inbound.transport.network, inbound.security))
    return { field: 'flow', message: 'Vision 仅支持 VLESS TCP TLS/REALITY。' };
  if (inbound.protocol === 'shadowsocks' && inbound.ss.method.startsWith('2022-') && inbound.ss.password.includes(':'))
    return { field: 'ss', message: 'SS 2022 入站只填写一个服务端主密钥。' };
  if (inbound.protocol === 'shadowsocks' && inbound.ss.method.startsWith('2022-') && !inbound.ss.password.trim())
    return { field: 'ss', message: 'Shadowsocks 密码不能为空。' };
  if (hasTransport(inbound.protocol)) {
    const { network, path, serviceName } = inbound.transport;
    if ((network === 'ws' || network === 'httpupgrade' || network === 'xhttp') && path && !path.startsWith('/')) {
      return { field: 'transport', message: '路径必须以 / 开头。' };
    }
    if (network === 'grpc' && !serviceName.trim())
      return { field: 'transport', message: 'gRPC 需要填写 serviceName。' };
  }
  if (inbound.security === 'tls' && (!inbound.tls.certFile.trim() || !inbound.tls.keyFile.trim())) {
    return { field: 'security', message: 'TLS 需要证书与私钥文件路径。' };
  }
  if (inbound.security === 'reality') {
    const reality = inbound.reality;
    const host = realityTargetHost(reality.target);
    if (!host)
      return { field: 'security', message: 'REALITY 目标需为 host:port 或 [IPv6]:port，例如 www.nvidia.com:443。' };
    if (isCloudflare(host)) return { field: 'security', message: 'REALITY 目标禁止使用 Cloudflare 地址。' };
    if (reality.serverNames.some(isCloudflare))
      return { field: 'security', message: 'REALITY serverNames 禁止使用 Cloudflare 地址。' };
    if (!reality.serverNames.length) return { field: 'security', message: 'REALITY 至少需要一个 serverName。' };
    if (!reality.privateKey) return { field: 'security', message: '请生成 REALITY 密钥对。' };
    if (!reality.shortIds.length) return { field: 'security', message: '请填写 short ID 或启用允许空 short ID。' };
    if (reality.shortIds.some((id) => !/^[0-9a-f]{0,16}$/i.test(id) || id.length % 2)) {
      return { field: 'security', message: 'shortId 必须是偶数位十六进制，最长 16 位。' };
    }
  }
  return null;
}

export function validateOutbound(outbound: XrayOutbound, others: XrayOutbound[]): FieldError | null {
  if (!outbound.tag.trim() || !tagPattern.test(outbound.tag))
    return { field: 'tag', message: '标签只能包含字母、数字、下划线、点、@ 和 -。' };
  if (others.some((item) => item.tag === outbound.tag))
    return { field: 'tag', message: `标签 ${outbound.tag} 已被其他出站使用。` };
  if (outbound.target) return null;
  if (outbound.tls.allowInsecure) return { field: 'security', message: '当前内核不支持跳过证书校验。' };
  if (outbound.protocol === 'vless' && outbound.flow && outbound.mux.enabled)
    return { field: 'mux', message: 'VLESS Vision 与 Mux 不能同时启用。' };
  if (outbound.mux.enabled && !['vless', 'vmess'].includes(outbound.protocol))
    return { field: 'mux', message: '仅 VLESS/VMess 支持 Mux。' };
  if (outbound.protocol === 'wireguard')
    return outbound.warp ? null : { field: 'protocol', message: '请通过 WARP 管理生成出站。' };
  if (outbound.protocol === 'freedom' || outbound.protocol === 'blackhole') return null;
  if (!outbound.address.trim()) return { field: 'address', message: '请填写服务器地址。' };
  if (outbound.protocol === 'vless' && outbound.security === 'none' && !isPrivateAddress(outbound.address))
    return { field: 'security', message: '公网 VLESS 出站需要启用 TLS 或 REALITY。' };
  if (outbound.port === null || !Number.isInteger(outbound.port) || outbound.port < 1 || outbound.port > 65_535)
    return { field: 'port', message: '端口必须是 1–65535 的整数。' };
  if ((outbound.protocol === 'vless' || outbound.protocol === 'vmess') && !uuidPattern.test(outbound.secret)) {
    return { field: 'secret', message: 'UUID 格式无效。' };
  }
  if (
    (outbound.protocol === 'trojan' || outbound.protocol === 'shadowsocks' || outbound.protocol === 'hysteria') &&
    !outbound.secret
  ) {
    return { field: 'secret', message: `${clientSecretLabel(outbound.protocol)}不能为空。` };
  }
  if (
    outbound.mux.enabled &&
    (outbound.mux.concurrency === null ||
      !Number.isInteger(outbound.mux.concurrency) ||
      outbound.mux.concurrency < 1 ||
      outbound.mux.concurrency > 1024)
  )
    return { field: 'mux', message: '并发数必须是 1–1024 的整数。' };
  if (outbound.security === 'reality' && !/^[\w-]{43}$/.test(outbound.reality.publicKey))
    return { field: 'security', message: 'REALITY 需要无填充的 URL-safe 公钥。' };
  return null;
}

export const emptyRuleMessage = '请添加匹配条件；未匹配流量请设置默认出站。';
export const conditionValues = (values: string[]) => values.map((value) => value.trim()).filter(Boolean);

export function hasRuleCondition(rule: RoutingRule) {
  return [
    rule.domains,
    rule.ips,
    rule.sourceIps,
    rule.networks,
    rule.protocols,
    rule.inboundTags,
    rule.userIds ?? [],
    rule.ports.split(','),
  ].some((values) => values.some((value) => value.trim()));
}

function validIpv4(value: string) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return false;
  return value.split('.').every((part) => {
    const num = Number(part);
    return num >= 0 && num <= 255 && String(num) === part;
  });
}

function validBareIpv6(value: string) {
  if (!value.includes(':') || value.includes('%') || value.includes('[') || value.includes(']') || /\s/.test(value))
    return false;
  try {
    const parsed = new URL(`http://[${value}]/`);
    return parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']');
  } catch {
    return false;
  }
}

function validListenAddress(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'localhost') return true;
  return validIpv4(trimmed) || validBareIpv6(trimmed);
}

const domainLabelPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function validForwardHost(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (validIpv4(trimmed) || validBareIpv6(trimmed)) return true;
  if (/^[0-9.]+$/.test(trimmed)) return false;
  const bare = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  if (!bare) return false;
  return bare.split('.').every((label) => domainLabelPattern.test(label));
}

export function validateForward(
  forward: PortForward,
  others: PortForward[],
  inbounds: XrayInbound[],
  currentClientId: string,
): FieldError | null {
  if (!validListenAddress(forward.listen)) {
    return { field: 'listen', message: '监听地址须留空、为 localhost 或有效 IP 地址。' };
  }
  if (forward.port === null || !Number.isInteger(forward.port) || forward.port < 1 || forward.port > 65_535) {
    return { field: 'port', message: '监听端口必须是 1–65535 的整数。' };
  }
  if (forward.enable) {
    const conflict = listenerConflict(forward, [...inbounds, ...others]);
    if (conflict) return { field: 'port', message: conflict };
  }
  if (forward.targetType === 'inbound') {
    const target = forward.targetInbound;
    if (target?.kind !== 'inbound' || !target.clientId || !target.resourceId) {
      return { field: 'targetInbound', message: '请选择目标客户端的入站。' };
    }
    if (target.clientId === currentClientId) {
      return { field: 'targetInbound', message: '端口转发不能指向当前客户端自身。' };
    }
  } else {
    if (!validForwardHost(forward.targetAddress)) {
      return { field: 'targetAddress', message: '请填写纯 IP 或域名，不含协议、端口、路径或方括号。' };
    }
    if (
      forward.targetPort === null ||
      !Number.isInteger(forward.targetPort) ||
      forward.targetPort < 1 ||
      forward.targetPort > 65_535
    ) {
      return { field: 'targetPort', message: '目标端口必须是 1–65535 的整数。' };
    }
  }
  return null;
}

export function validateRule(rule: RoutingRule, outboundTags: string[]): FieldError | null {
  if (!rule.outboundTarget && (!rule.outboundTag || !outboundTags.includes(rule.outboundTag)))
    return { field: 'outboundTag', message: '请选择有效的出站。' };
  const portError = validatePortExpression(rule.ports);
  if (portError) return { field: 'ports', message: portError };
  if (rule.enabled && !hasRuleCondition(rule)) return { field: 'conditions', message: emptyRuleMessage };
  return null;
}

/** 校验 JSON 文本类型，返回错误信息或 null。 */
export function jsonError(text: string, type: 'array' | 'object') {
  try {
    const value = JSON.parse(text || (type === 'array' ? '[]' : '{}')) as unknown;
    if (type === 'array' && !Array.isArray(value)) return '必须是 JSON 数组。';
    if (type === 'object' && (value === null || typeof value !== 'object' || Array.isArray(value)))
      return '必须是 JSON 对象。';
    return null;
  } catch {
    return 'JSON 格式无效。';
  }
}

export type SettingsSectionKey = 'general' | 'connection' | 'logs' | 'dns' | 'observatory' | 'advanced';

/** 校验高级设置中的数值、JSON 与探测参数，供设置页实时提示及发布前拦截共用。 */
export function validateXraySettings(settings: XraySettings): { section: SettingsSectionKey; message: string } | null {
  if (settings.connIdle === null || !Number.isInteger(settings.connIdle) || settings.connIdle < 0)
    return { section: 'connection', message: '空闲时限必须是非负整数。' };
  if (settings.bufferSize === null || !Number.isInteger(settings.bufferSize) || settings.bufferSize < 0)
    return { section: 'connection', message: '缓冲区必须是非负整数。' };
  const servers = jsonError(settings.dnsServers, 'array');
  if (servers) return { section: 'dns', message: `DNS 服务器：${servers}` };
  const hosts = jsonError(settings.dnsHosts, 'object');
  if (hosts) return { section: 'dns', message: `Hosts：${hosts}` };
  if (settings.observatory.enabled) {
    if (!/^\d+(?:\.\d+)?(?:ms|s|m|h)$/.test(settings.observatory.probeInterval.trim()))
      return { section: 'observatory', message: '探测间隔格式如 30s、1m。' };
    if (!/^https?:\/\//.test(settings.observatory.probeUrl))
      return { section: 'observatory', message: '探测 URL 必须是 HTTP(S) 地址。' };
  }
  const advanced = jsonError(settings.advancedJson, 'object');
  if (advanced) return { section: 'advanced', message: `高级 JSON：${advanced}` };
  return null;
}
