import type { XrayVersionState } from '@/apis/xray';
import { type ClientAsset, clientLinkHost } from '@/services/clients/model';
import { listenerConflict } from '@/services/xray/diff';
import {
  conditionValues,
  emptyRuleMessage,
  hasRuleCondition,
  hasTransport,
  protocolLabels,
  supportsPlanAuthorization,
} from '@/services/xray/model';
import type {
  InboundProtocol,
  PortForward,
  RoutingRule,
  Transport,
  XrayConfig,
  XrayInbound,
  XrayOutbound,
} from '@/services/xray/types';

/** 服务器 Xray 入站的扁平视图：套餐授权、节点管理等跨页面功能共用。 */

/** 入站选项：以 `${serverId}:${inboundId}` 作为跨页面引用的键。 */
export type InboundOption = {
  key: string;
  serverId: string;
  serverName: string;
  country: string;
  host: string;
  inbound: XrayInbound;
  tag: string;
  protocol: InboundProtocol;
  port: number | null;
  enabled: boolean;
  serverEnabled: boolean;
  /** null 表示探针尚未接入 */
  online: boolean | null;
  /** 不支持按用户授权的原因，空字符串表示可用 */
  authError: string;
  syncReason?: string;
  sync: 'applied' | 'pending' | 'blocked';
};

export const inboundKey = (serverId: string, inboundId: string) => `${serverId}:${inboundId}`;

/** 受管入站与授权选择统一读取服务端已保存版本。 */
export function inboundOptions(client: ClientAsset, state: XrayVersionState): InboundOption[] {
  return (state.editor?.inbounds ?? []).map((inbound) => ({
    key: inboundKey(client.id, inbound.id),
    serverId: client.id,
    serverName: client.name,
    country: client.country,
    host: clientLinkHost(client),
    inbound,
    tag: inbound.tag,
    protocol: inbound.protocol,
    port: inbound.port,
    enabled: inbound.enable,
    serverEnabled: client.enabled,
    online: client.status === 'pending' ? null : state.online,
    authError: inbound.forbidDirectUse
      ? '已禁止直接使用'
      : supportsPlanAuthorization(inbound.protocol)
        ? ''
        : `${protocolLabels[inbound.protocol]} 不支持按用户授权`,
    sync: state.latest === state.runningVersion ? 'applied' : state.online ? 'pending' : 'blocked',
  }));
}

export type Json = Record<string, unknown>;

export type GeneratedConfig = { json: Json; text: string; warnings: string[] };

const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

function compact<T extends Json>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, item]) => item !== undefined && item !== '' && !(Array.isArray(item) && !item.length),
    ),
  ) as T;
}

function transportSettings(transport: Transport): Json {
  switch (transport.network) {
    case 'ws':
      return { wsSettings: compact({ path: transport.path || '/', host: transport.host }) };
    case 'grpc':
      return { grpcSettings: { serviceName: transport.serviceName } };
    case 'httpupgrade':
      return { httpupgradeSettings: compact({ path: transport.path || '/', host: transport.host }) };
    case 'xhttp':
      return { xhttpSettings: compact({ path: transport.path || '/', host: transport.host, mode: transport.mode }) };
    case 'kcp':
      return { kcpSettings: {} };
    default:
      return {};
  }
}

function inboundStream(inbound: XrayInbound): Json | undefined {
  if (inbound.protocol === 'hysteria') {
    return {
      network: 'hysteria',
      security: 'tls',
      hysteriaSettings: { version: 2 },
      tlsSettings: compact({
        serverName: inbound.tls.serverName,
        alpn: ['h3'],
        certificates: [{ certificateFile: inbound.tls.certFile, keyFile: inbound.tls.keyFile }],
      }),
    };
  }
  if (!hasTransport(inbound.protocol)) return undefined;
  const stream: Json = {
    network: inbound.transport.network,
    security: inbound.security,
    ...transportSettings(inbound.transport),
  };
  if (inbound.security === 'tls') {
    stream.tlsSettings = compact({
      serverName: inbound.tls.serverName,
      alpn: inbound.tls.alpn,
      certificates: [{ certificateFile: inbound.tls.certFile, keyFile: inbound.tls.keyFile }],
    });
  }
  if (inbound.security === 'reality') {
    stream.realitySettings = {
      show: false,
      target: inbound.reality.target,
      xver: 0,
      serverNames: inbound.reality.serverNames,
      requireMlkem: inbound.reality.requireMlkem ?? false,
      privateKey: inbound.reality.privateKey,
      shortIds: inbound.reality.shortIds,
    };
  }
  return stream;
}

function inboundSettings(inbound: XrayInbound): Json {
  switch (inbound.protocol) {
    case 'vless':
      return { clients: [], decryption: 'none' };
    case 'vmess':
    case 'trojan':
      return { clients: [] };
    case 'hysteria':
      return { version: 2, clients: [] };
    case 'shadowsocks':
      return {
        method: inbound.ss.method,
        ...(inbound.ss.method.startsWith('2022-') ? { password: inbound.ss.password } : {}),
        network: inbound.ss.network,
        clients: [],
      };
    case 'mixed':
      return {
        auth: 'password',
        accounts: [],
        udp: inbound.udp,
      };
    case 'http':
      return { accounts: [], allowTransparent: false };
  }
}

export function buildInbound(inbound: XrayInbound): Json {
  return compact({
    tag: inbound.tag,
    listen: inbound.listen || undefined,
    port: inbound.port,
    protocol: inbound.protocol,
    settings: inboundSettings(inbound),
    streamSettings: inboundStream(inbound),
    sniffing: inbound.sniffing.enabled
      ? { enabled: true, destOverride: inbound.sniffing.destOverride, routeOnly: inbound.sniffing.routeOnly }
      : undefined,
  });
}

function outboundStream(outbound: XrayOutbound): Json | undefined {
  if (outbound.protocol === 'hysteria') {
    return {
      network: 'hysteria',
      security: 'tls',
      hysteriaSettings: { version: 2, auth: outbound.secret },
      tlsSettings: compact({
        serverName: outbound.tls.serverName,
        alpn: ['h3'],
      }),
    };
  }
  if (!hasTransport(outbound.protocol)) return undefined;
  const stream: Json = {
    network: outbound.transport.network,
    security: outbound.security,
    ...transportSettings(outbound.transport),
  };
  if (outbound.security === 'tls') {
    stream.tlsSettings = compact({
      serverName: outbound.tls.serverName,
      fingerprint: outbound.tls.fingerprint,
      alpn: outbound.tls.alpn,
    });
  }
  if (outbound.security === 'reality') {
    stream.realitySettings = compact({ ...outbound.reality });
  }
  return stream;
}

function outboundSettings(outbound: XrayOutbound): Json {
  const server = { address: outbound.address, port: outbound.port };
  switch (outbound.protocol) {
    case 'wireguard':
      return { secretKey: '[WARP 私钥已隐藏]', profile: outbound.warp };
    case 'freedom':
    case 'blackhole':
      return {};
    case 'vless':
      return compact({ ...server, id: outbound.secret, encryption: 'none', flow: outbound.flow });
    case 'vmess':
      return { ...server, id: outbound.secret, security: 'auto' };
    case 'trojan':
      return { ...server, password: outbound.secret };
    case 'shadowsocks':
      return { ...server, method: outbound.method, password: outbound.secret };
    case 'hysteria':
      return { version: 2, ...server };
    case 'socks':
    case 'http':
      return { ...server, ...(outbound.username ? { user: outbound.username, pass: outbound.secret } : {}) };
  }
}

export function buildOutbound(outbound: XrayOutbound, freedomStrategy = ''): Json {
  return compact({
    tag: outbound.tag,
    protocol: outbound.protocol,
    sendThrough: outbound.sendThrough || undefined,
    settings: outboundSettings(outbound),
    mux:
      outbound.mux.enabled && ['vless', 'vmess'].includes(outbound.protocol)
        ? { enabled: true, concurrency: outbound.mux.concurrency }
        : undefined,
    targetStrategy:
      outbound.protocol === 'wireguard' ? (outbound.tag === 'warp-v4' ? 'ForceIPv4v6' : 'ForceIPv6v4') : undefined,
    streamSettings:
      outbound.protocol === 'freedom'
        ? { sockopt: { domainStrategy: freedomStrategy || outbound.domainStrategy } }
        : outboundStream(outbound),
  });
}

export function buildForwardInbound(item: PortForward): Json {
  const address =
    item.targetType === 'custom'
      ? item.targetAddress
      : `[由主控解析: ${item.targetInbound?.clientId ?? ''}/${item.targetInbound?.resourceId ?? ''}]`;
  const port = item.targetType === 'custom' ? item.targetPort : 0;
  return compact({
    tag: `shion-fwd-${item.id}`,
    listen: item.listen || undefined,
    port: item.port,
    protocol: 'dokodemo-door',
    settings: {
      address,
      port,
      network: item.network,
    },
  });
}

export function buildRule(rule: RoutingRule): Json {
  return compact({
    ruleTag: rule.name || undefined,
    domain: conditionValues(rule.domains),
    ip: conditionValues(rule.ips),
    port: conditionValues(rule.ports.split(',')).join(',') || undefined,
    sourceIP: conditionValues(rule.sourceIps),
    network: rule.networks.length ? rule.networks.join(',') : undefined,
    protocol: rule.protocols,
    inboundTag: rule.inboundTags,
    outboundTag: rule.outboundTag,
  });
}

/** 托管字段，高级 JSON 不允许覆盖。 */
const ADVANCED_KEYS = ['log', 'dns', 'policy', 'stats', 'fakeDns', 'observatory', 'burstObservatory', 'version'];

/** 生成最终 Xray 配置：内置阻断 / 直连规则先于用户规则，默认出站排在首位。 */
export function generateConfig(config: XrayConfig): GeneratedConfig {
  const { settings } = config;
  const warnings: string[] = [];
  const outbounds = config.outbounds.filter((item) => item.enabled);
  const direct = outbounds.find((item) => item.protocol === 'freedom')?.tag;
  const block = outbounds.find((item) => item.protocol === 'blackhole')?.tag;
  const tags = new Set(outbounds.map((item) => item.tag));

  const rules: Json[] = [];
  const needsBlock = settings.blockTorrent || settings.blockedIps.length || settings.blockedDomains.length;
  if (needsBlock && !block) warnings.push('已设置阻断条件，但没有启用的 Blackhole 出站，阻断规则未生成。');
  if (block) {
    if (settings.blockTorrent)
      rules.push({ ruleTag: 'builtin-block-bittorrent', protocol: ['bittorrent'], outboundTag: block });
    if (settings.blockedIps.length)
      rules.push({ ruleTag: 'builtin-block-ip', ip: settings.blockedIps, outboundTag: block });
    if (settings.blockedDomains.length)
      rules.push({ ruleTag: 'builtin-block-domain', domain: settings.blockedDomains, outboundTag: block });
  }
  const needsDirect = settings.directIps.length || settings.directDomains.length;
  if (needsDirect && !direct) warnings.push('已设置直连条件，但没有启用的 Freedom 出站，直连规则未生成。');
  if (direct) {
    if (settings.directIps.length)
      rules.push({ ruleTag: 'builtin-direct-ip', ip: settings.directIps, outboundTag: direct });
    if (settings.directDomains.length)
      rules.push({ ruleTag: 'builtin-direct-domain', domain: settings.directDomains, outboundTag: direct });
  }
  for (const rule of config.rules.filter((item) => item.enabled)) {
    if (!hasRuleCondition(rule)) {
      warnings.push(`规则「${rule.name || rule.id}」：${emptyRuleMessage}`);
      continue;
    }
    if (rule.outboundTarget || rule.userIds?.length) {
      warnings.push(`规则「${rule.name || rule.id}」需要主控解析资源或用户条件，本地预览不生成此规则。`);
      continue;
    }
    if (!tags.has(rule.outboundTag)) {
      warnings.push(`规则「${rule.name || rule.id}」指向的出站 ${rule.outboundTag} 不存在或已停用，已跳过。`);
      continue;
    }
    rules.push(buildRule(rule));
  }

  // Xray 以第一个出站作为未匹配流量的默认出口
  const ordered = [...outbounds];
  if (settings.defaultOutbound) {
    const index = ordered.findIndex((item) => item.tag === settings.defaultOutbound);
    if (index > 0) ordered.unshift(...ordered.splice(index, 1));
    if (index < 0) warnings.push(`默认出站 ${settings.defaultOutbound} 不存在或已停用，按出站顺序处理。`);
  }
  if (!ordered.length) warnings.push('没有启用的出站，Xray 将无法转发流量。');

  const inbounds = config.inbounds.filter((item) => item.enable);
  const forwards = (config.forwards ?? []).filter((item) => item.enable);
  const listeners: (XrayInbound | PortForward)[] = [...inbounds, ...forwards];
  const byPort = new Map<number | null, (XrayInbound | PortForward)[]>();
  for (const item of listeners) {
    const others = byPort.get(item.port) ?? [];
    const conflict = listenerConflict(item, others);
    if (conflict) warnings.push(conflict);
    others.push(item);
    byPort.set(item.port, others);
  }
  const forwardInbounds = forwards.map(buildForwardInbound);
  if (forwards.length && !direct) {
    warnings.push('已启用端口转发，但没有启用的 Freedom 出站，发布时将无法通过校验。');
  } else if (forwardInbounds.length && direct) {
    rules.unshift({
      ruleTag: 'shion-fwd-direct',
      inboundTag: forwardInbounds.map((item) => item.tag),
      outboundTag: direct,
    });
  }
  const json: Json = compact({
    log: compact({
      logLevel: settings.logLevel,
      access: settings.logLevel === 'none' ? 'none' : settings.accessLog ? './xray-access.log' : 'none',
      maskAddress: settings.maskAddress || undefined,
      dnsLog: settings.dnsLog || undefined,
    }),
    dns: compact({
      servers: parse<unknown[]>(settings.dnsServers, []),
      hosts: (() => {
        const hosts = parse<Json>(settings.dnsHosts, {});
        return Object.keys(hosts).length ? hosts : undefined;
      })(),
      queryStrategy: settings.dnsStrategy,
      disableCache: settings.dnsDisableCache || undefined,
      disableFallback: settings.dnsDisableFallback || undefined,
    }),
    inbounds: [...inbounds.map(buildInbound), ...forwardInbounds],
    outbounds: ordered.map((item) => buildOutbound(item, settings.freedomStrategy)),
    routing: { domainStrategy: settings.routingStrategy, rules },
    policy: {
      levels: {
        0: compact({
          handshake: 8,
          connIdle: settings.connIdle,
          bufferSize: settings.bufferSize || undefined,
        }),
      },
      system: compact({
        statsInboundUplink: true,
        statsInboundDownlink: true,
      }),
    },
    stats: {},
    observatory: settings.observatory.enabled
      ? {
          subjectSelector: settings.observatory.selector,
          probeURL: settings.observatory.probeUrl,
          probeInterval: settings.observatory.probeInterval,
          enableConcurrency: settings.observatory.concurrency,
        }
      : undefined,
  });

  const extra = parse<Json>(settings.advancedJson, {});
  for (const [key, value] of Object.entries(extra)) {
    if (!ADVANCED_KEYS.includes(key)) {
      warnings.push(`高级 JSON 中的 ${key} 未知或由表单管理，无法保存。`);
      continue;
    }
    const current = json[key];
    json[key] =
      current &&
      typeof current === 'object' &&
      !Array.isArray(current) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
        ? { ...current, ...value }
        : value;
  }

  const policy = json.policy as
    { system?: Record<string, unknown>; levels?: Record<string, Record<string, unknown>> } | undefined;
  if (policy?.system && typeof policy.system === 'object') {
    policy.system.statsInboundUplink = true;
    policy.system.statsInboundDownlink = true;
    delete policy.system.statsOutboundUplink;
    delete policy.system.statsOutboundDownlink;
  }
  json.stats = {};
  for (const level of Object.values(policy?.levels ?? {})) {
    if (level && typeof level === 'object') {
      delete level.statsUserUplink;
      delete level.statsUserDownlink;
      delete level.statsUserOnline;
    }
  }
  return { json, text: JSON.stringify(json, null, 2), warnings };
}
