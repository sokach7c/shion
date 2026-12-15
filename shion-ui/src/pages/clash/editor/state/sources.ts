import type {
  ClashConfig,
  ClashMeta,
  ClashNode,
  ProxyModule,
  RuleTarget,
  SavedSource,
  SourceType,
  SubscriptionInfo,
} from '@/apis/clash';
import type { Draft } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import { normalizeCdnPrefix } from '@/utils/cdn';

export const metaKey = queryKeys.clash.meta;
export const subscriptionsKey = queryKeys.clash.subscriptions;
export const templatesKey = queryKeys.clash.templates;

export const DEFAULT_NODE_NAME_TEMPLATE = '[{tag}]{name}';

export const sourceTypeMeta: Record<SourceType, { label: string; placeholder: string; description: string }> = {
  url: {
    label: '订阅链接',
    placeholder: 'https://example.com/api/v1/client/subscribe?token=…',
    description: '由主控拉取并解析；多行会拆分成多个订阅源。',
  },
  yaml: {
    label: 'Clash 配置',
    placeholder: 'proxies:\n  - name: 香港 01\n    type: ss\n    …',
    description: '粘贴完整配置或 proxies 列表，支持 Surge / Loon / Quantumult X 配置片段。',
  },
  nodes: {
    label: '节点链接',
    placeholder: 'vless://…\nhysteria2://…\nss://…',
    description: '每行一个分享链接，也可以粘贴 Base64 订阅内容。',
  },
};

export const moduleCategoryLabels: Record<string, string> = {
  core: '基础',
  service: '常用服务',
  media: '流媒体',
  social: '社交通讯',
  tech: '技术开发',
  game: '游戏',
  finance: '金融支付',
  other: '其他',
};

export function newId(prefix = '') {
  const raw =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '')
      : Math.random().toString(36).slice(2);
  return `${prefix}${raw.slice(0, 12)}`;
}

export function nodeSourceIds(node: ClashNode): string[] {
  return Array.isArray(node._sourceIds) ? node._sourceIds.filter((id): id is string => typeof id === 'string') : [];
}

export function nodeOriginName(node: ClashNode): string {
  return typeof node._originName === 'string' && node._originName.trim() ? node._originName : node.name;
}

export function formatNodeName(origin: string, tag?: string, template?: string) {
  const name = origin.trim();
  if (!name || !tag?.trim()) return name;
  const pattern = template?.trim() || DEFAULT_NODE_NAME_TEMPLATE;
  return pattern.replaceAll('{tag}', tag.trim()).replaceAll('{name}', name).trim() || name;
}

export function moduleDisplayName(module: ProxyModule, overrides: Record<string, string> | undefined) {
  return overrides?.[module.id]?.trim() || module.name;
}

/** 规则 / 成员目标的显示名 */
export function targetLabel(target: RuleTarget | undefined, meta: ClashMeta | undefined, config: ClashConfig): string {
  if (!target) return '—';
  if (typeof target === 'string') return target;
  if (target.kind === 'module') {
    const module = meta?.modules.find((m) => m.id === target.id);
    return module ? moduleDisplayName(module, config.proxyGroupNameOverrides) : target.id;
  }
  const group = config.customProxyGroups?.find((g) => g.id === target.id);
  return group ? `${group.emoji} ${group.name}`.trim() : target.id;
}

export function targetKey(target: RuleTarget | undefined) {
  if (!target) return '';
  return typeof target === 'string' ? `literal:${target}` : `${target.kind}:${target.id}`;
}

export function parseTargetKey(key: string): RuleTarget {
  const [kind, ...rest] = key.split(':');
  const id = rest.join(':');
  if (kind === 'module' || kind === 'custom') return { kind, id };
  return id;
}

export type TargetOption = { value: string; label: string };

export function enabledModules(config: ClashConfig, meta: ClashMeta | undefined): string[] {
  if (Array.isArray(config.enabledGroups)) return config.enabledGroups;
  return meta?.templateDefaults[config.template ?? 'personal'] ?? [];
}

/** 新建配置的初始草稿 */
export function initialConfig(meta: ClashMeta): ClashConfig {
  return {
    template: 'personal',
    appliedTemplateId: 'builtin-personal',
    smartNodeMatchingEnabled: true,
    nodeNameFilter: { enabled: false, excludeRegexes: [] },
    sources: [],
    deletedNodeNames: [],
    deletedNodes: [],
    enabledGroups: meta.templateDefaults.personal ?? [],
    enabledRules: meta.templateDefaults.personal ?? [],
    hiddenProxyGroups: [],
    customRules: [],
    ruleOrder: [],
    customProxyGroups: [],
    customRuleSets: [],
    builtinRuleEdits: structuredClone(meta.templateRuleEdits.personal ?? {}),
    proxyGroupAdvanced: {},
    proxyGroupAdvancedModeEnabled: false,
    dialerProxyGroups: [],
    proxyGroupNameOverrides: {},
    proxyGroupOrder: [],
    listenerPorts: {},
    groupListeners: [],
    dnsYaml: meta.defaults.dnsYaml,
    ruleProviderBaseUrl: meta.defaults.ruleProviderBaseUrl,
    testUrl: meta.defaults.testUrl,
    testInterval: meta.defaults.testInterval,
    sharedHealthChecks: false,
    cnIpNoResolve: meta.defaults.cnIpNoResolve,
    experimentalCnUseCnRuleSet: meta.defaults.experimentalCnUseCnRuleSet,
    autoSelectStrategy: 'url-test',
  };
}

export function sourceLabel(source: SavedSource, index: number) {
  if (source.type === 'url') {
    try {
      const url = new URL(source.content);
      return source.tag ? `${source.tag} · ${url.host}` : url.host;
    } catch {
      return source.tag || `订阅链接 ${index + 1}`;
    }
  }
  return source.tag || `${sourceTypeMeta[source.type].label} ${index + 1}`;
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type NameParts = { tag: string; template: string; baseName: string; canEditBase: boolean };

/** 按导入源的 tag 与命名模板拆出节点名中的 {name} 部分 */
export function nameParts(node: ClashNode, draft: Draft): NameParts {
  const source = draft.config.sources?.find((s) => nodeSourceIds(node).includes(s.id));
  const tag = (source?.lastParsedTag ?? source?.tag ?? '').trim();
  const template = (source?.lastParsedNameTemplate ?? source?.nameTemplate ?? '').trim() || DEFAULT_NODE_NAME_TEMPLATE;
  if (!tag) return { tag: '', template, baseName: node.name, canEditBase: true };
  const pattern = escapeRegex(template)
    .replaceAll(escapeRegex('{tag}'), escapeRegex(tag))
    .replace(escapeRegex('{name}'), '(.*)');
  const match = template.includes('{name}') ? node.name.match(new RegExp(`^${pattern}$`)) : null;
  return match
    ? { tag, template, baseName: match[1], canEditBase: true }
    : { tag, template, baseName: node.name, canEditBase: false };
}

export function compile(text: string): { re: RegExp | null; error?: string } {
  if (!text.trim()) return { re: null };
  try {
    return { re: new RegExp(text) };
  } catch {
    return { re: null, error: '正则表达式无效' };
  }
}

export function lines(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

const DEFAULT_TEMPLATE = '[{tag}]{name}';

export function isSourceParsed(source: SavedSource) {
  return (
    Boolean(source.lastParsedContent) &&
    source.lastParsedContent?.trim() === source.content.trim() &&
    (source.lastParsedTag?.trim() ?? '') === (source.tag?.trim() ?? '') &&
    (source.lastParsedNameTemplate?.trim() || DEFAULT_TEMPLATE) === (source.nameTemplate?.trim() || DEFAULT_TEMPLATE)
  );
}

/** 保留空白输入行；多行 URL 拆出的源紧跟在原源之后。 */
export function mergeSources(local: SavedSource[], returned: SavedSource[]) {
  const byId = new Map(returned.map((source) => [source.id, source]));
  const localIds = new Set(local.map((source) => source.id));
  const used = new Set<string>();
  const out: SavedSource[] = [];
  for (const source of local) {
    const match = byId.get(source.id);
    if (match) {
      out.push(match);
      used.add(match.id);
      for (const child of returned) {
        if (!localIds.has(child.id) && !used.has(child.id) && child.id.startsWith(`${source.id}-`)) {
          out.push(child);
          used.add(child.id);
        }
      }
    } else if (!source.content.trim()) out.push(source);
  }
  for (const source of returned) if (!used.has(source.id)) out.push(source);
  return out;
}

export function newProviderFileName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function newSource(type: SourceType = 'url'): SavedSource {
  return {
    id: newId('src_'),
    type,
    providerFileName: newProviderFileName(),
    content: '',
    nameTemplate: DEFAULT_NODE_NAME_TEMPLATE,
  };
}

/** 各导入源的流量信息汇总：流量求和、到期取最早 */
export function aggregateInfo(config: ClashConfig): SubscriptionInfo {
  const out: SubscriptionInfo = {};
  for (const source of config.sources ?? []) {
    const info = source.subscriptionUserInfo;
    if (!info) continue;
    for (const key of ['upload', 'download', 'total'] as const)
      if (info[key] !== undefined) out[key] = (out[key] ?? 0) + (info[key] ?? 0);
    if (info.expire) out.expire = out.expire ? Math.min(out.expire, info.expire) : info.expire;
  }
  return out;
}

/** 保存前去掉仍为空白的导入源，并规范化 CDN 前缀 */
export function savableConfig(config: ClashConfig): ClashConfig {
  const cdn = config.cdn
    ? {
        enabled: config.cdn.enabled,
        baseUrl: normalizeCdnPrefix(config.cdn.baseUrl),
        directDownload: config.cdn.directDownload === true,
      }
    : undefined;
  return {
    ...config,
    ...(cdn ? { cdn } : {}),
    sources: (config.sources ?? []).filter((s) => s.content.trim()),
  };
}
