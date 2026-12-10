import type { ClashNode } from '@/apis/clash';

/**
 * 外部入站：从订阅或分享链接导入的节点快照，
 * 不属于任何受管服务器，导入后不自动更新。真实数据由 /external-nodes 持久保存；
 * 导入时的解析使用真实的 /clash/parse 与 /clash/source-import 接口。
 */
export type ExternalNode = {
  subscription_id?: string | null;
  id: string;
  /** 来源分组：订阅名称或手动填写的分组 */
  source: string;
  config: ClashNode;
  /** 导入时保留的原始分享链接；YAML 等方式导入时为 null */
  original_link: string | null;
  created_at: string;
  updated_at: string;
};

/** Clash 协议类型的显示名称；未列出的类型按大写显示。 */
const typeLabels: Record<string, string> = {
  ss: 'Shadowsocks',
  ssr: 'ShadowsocksR',
  vmess: 'VMess',
  vless: 'VLESS',
  trojan: 'Trojan',
  hysteria: 'Hysteria',
  hysteria2: 'Hysteria2',
  tuic: 'TUIC',
  wireguard: 'WireGuard',
  anytls: 'AnyTLS',
  socks5: 'SOCKS5',
  http: 'HTTP',
  snell: 'Snell',
  mieru: 'Mieru',
  ssh: 'SSH',
  mixed: 'Mixed',
  shadowsocks: 'Shadowsocks',
};

export const typeLabel = (type: string | undefined) =>
  type ? (typeLabels[type.toLowerCase()] ?? type.toUpperCase()) : '未知';

/** 节点的安全层：REALITY / TLS / 无。 */
export function securityOf(config: ClashNode) {
  if (config['reality-opts']) return 'REALITY';
  if (config.tls === true || ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(String(config.type)))
    return 'TLS';
  return null;
}

export function transportOf(config: ClashNode) {
  const network = typeof config.network === 'string' ? config.network : null;
  return network && network !== 'tcp' ? network.toUpperCase() : null;
}

/** 地址与端口相同的节点视为重复。 */
export function endpointKey(config: ClashNode) {
  return `${String(config.server ?? '').toLowerCase()}:${config.port ?? ''}`;
}

export function duplicateIds(nodes: ExternalNode[]) {
  const seen = new Map<string, string[]>();
  for (const node of nodes) {
    const key = endpointKey(node.config);
    seen.set(key, [...(seen.get(key) ?? []), node.id]);
  }
  return new Set([...seen.values()].filter((ids) => ids.length > 1).flat());
}

// ---- YAML：仅用于单个节点的只读预览 ----

const plain = /^[A-Za-z0-9_./@+-][A-Za-z0-9_ ./@+:-]*$/;
const reserved = /^(?:true|false|yes|no|on|off|null|~|-?\d+(?:\.\d+)?)$/i;

function scalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = String(value);
  return plain.test(text) && !reserved.test(text) && !text.endsWith(':') && !text.includes(': ') && !text.includes(' #')
    ? text
    : JSON.stringify(text);
}

function emit(value: unknown, indent: number): string[] {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return [`${pad}[]`];
    return value.flatMap((item) => {
      if (item && typeof item === 'object') {
        const [first, ...rest] = emit(item, indent + 1);
        return [`${pad}- ${first.trimStart()}`, ...rest];
      }
      return [`${pad}- ${scalar(item)}`];
    });
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([key, item]) => !key.startsWith('_') && item !== undefined,
    );
    if (!entries.length) return [`${pad}{}`];
    return entries.flatMap(([key, item]) => {
      const name = scalar(key);
      if (item && typeof item === 'object' && (!Array.isArray(item) || item.length))
        return [`${pad}${name}:`, ...emit(item, indent + 1)];
      return [`${pad}${name}: ${Array.isArray(item) ? '[]' : scalar(item)}`];
    });
  }
  return [`${pad}${scalar(value)}`];
}

/** 生成 `proxies:` 片段，去掉以下划线开头的内部字段。 */
export function proxyYaml(config: ClashNode) {
  return ['proxies:', ...emit([config], 1)].join('\n');
}
