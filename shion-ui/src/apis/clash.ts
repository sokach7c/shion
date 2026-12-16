import type { Dto } from '@/apis/dto';
import type { SubscriptionFormat } from '@/services/subscription';
import { requestClient } from '@/utils/request';

export type GroupType = 'select' | 'url-test' | 'fallback' | 'load-balance' | 'direct-first' | 'reject-first';

export type LoadBalanceStrategy = 'consistent-hashing' | 'round-robin' | 'sticky-sessions';

export type RuleBehavior = 'domain' | 'ipcidr' | 'classical';

export type RuleFormat = 'mrs' | 'yaml' | 'text';

export type TemplateType = 'minimal' | 'standard' | 'personal' | 'full';

export type SourceType = 'url' | 'yaml' | 'nodes';

export type TargetRef = { kind: 'module' | 'custom'; id: string };

/** 规则目标：内置 / 自定义分组引用，或 DIRECT、REJECT、节点名等字面值 */
export type RuleTarget = TargetRef | string;

export type MemberRef =
  | { kind: 'node'; name: string }
  | { kind: 'module'; id: string }
  | { kind: 'custom'; id: string }
  | { kind: 'direct' }
  | { kind: 'reject' };

export type ModuleRule = { id: string; name: string; behavior: RuleBehavior; path: string; noResolve?: boolean };

export type ProxyModule = {
  id: string;
  name: string;
  emoji: string;
  category: string;
  description: string;
  groupType: GroupType;
  rules: ModuleRule[];
};

export type UserInfo = { upload?: number; download?: number; total?: number; expire?: number };

export type SubscriptionInfo = UserInfo & { profileWebPageUrl?: string; planName?: string };

/** 节点：Mihomo proxy 字段原样保存；_originName / _sourceIds 记录来源 */
export type ClashNode = {
  name: string;
  type: string;
  server?: string;
  port?: number;
  _originName?: string;
  _sourceIds?: string[];
  [key: string]: unknown;
};

export type SavedSource = {
  id: string;
  type: SourceType;
  content: string;
  tag?: string;
  nameTemplate?: string;
  useProxyProviders?: boolean;
  providerFileName?: string;
  providerUseProxy?: boolean;
  userinfoUrl?: string;
  userinfoUserAgent?: string;
  /** 经指定节点（Agent）以固定 mihomo UA 拉取；未设置时由主控直连。 */
  fetchClientId?: string;
  /** 合并导入自「我的入站」的入站标识列表（仅 YAML 源使用）。 */
  inboundKeys?: string[];
  subscriptionUserInfo?: UserInfo;
  lastParsedContent?: string;
  lastParsedTag?: string;
  lastParsedNameTemplate?: string;
};

export type CustomRule = { id: string; type: string; value: string; target: RuleTarget; noResolve?: boolean };

export type CustomRuleSet = {
  id: string;
  name: string;
  behavior: RuleBehavior;
  format?: RuleFormat;
  path: string;
  target: RuleTarget;
  noResolve?: boolean;
};

export type BuiltinRuleEdit = { target?: RuleTarget; enabled?: false };

export type AdvancedConfig = {
  testUrl?: string;
  sourceIds?: string[];
  regions?: string[];
  includeRegex?: string;
  excludeRegex?: string;
  groupType?: GroupType;
  strategy?: LoadBalanceStrategy;
  extraMembers?: MemberRef[];
  excludedMembers?: MemberRef[];
  memberOrder?: MemberRef[];
};

export type CustomProxyGroup = {
  id: string;
  name: string;
  emoji: string;
  enabled?: boolean;
  description?: string;
  groupType: GroupType;
  strategy?: LoadBalanceStrategy;
  includeInGroupMembers?: boolean;
  advanced?: AdvancedConfig;
};

export type DialerGroup = {
  id: string;
  enabled?: boolean;
  name: string;
  type: GroupType;
  strategy?: LoadBalanceStrategy;
  testUrl?: string;
  relayNodes: string[];
  targetNodes: string[];
};

export type GroupListener = {
  id: string;
  target: { kind: 'module' | 'custom' | 'dialer'; id: string };
  port: number;
  enabled?: false;
  allowLan?: true;
};

export type NodeNameFilter = {
  enabled: boolean;
  excludeRegexes: string[];
  includeRegexes?: string[];
  includeEnabled?: boolean;
  excludeEnabled?: boolean;
};

export type DeletedNode = { originName: string; name: string; node?: ClashNode };

export type SubscriptionCdnSettings = { enabled: boolean; baseUrl: string; directDownload?: boolean };

/** 订阅配置：保存在订阅记录里，生成器按这些字段输出 Mihomo 配置 */
export type ClashConfig = {
  template?: TemplateType;
  appliedTemplateId?: string | null;
  smartNodeMatchingEnabled?: boolean;
  cdn?: SubscriptionCdnSettings;
  nodeNameFilter?: NodeNameFilter;
  sources?: SavedSource[];
  deletedNodeNames?: string[];
  deletedNodes?: DeletedNode[];
  enabledGroups?: string[];
  enabledRules?: string[];
  hiddenProxyGroups?: string[];
  customRules?: CustomRule[];
  ruleOrder?: string[];
  customProxyGroups?: CustomProxyGroup[];
  customRuleSets?: CustomRuleSet[];
  builtinRuleEdits?: Record<string, BuiltinRuleEdit>;
  proxyGroupAdvanced?: Record<string, AdvancedConfig>;
  proxyGroupAdvancedModeEnabled?: boolean;
  moduleRuleEditWarningAccepted?: boolean;
  dialerProxyGroups?: DialerGroup[];
  proxyGroupNameOverrides?: Record<string, string>;
  proxyGroupOrder?: string[];
  listenerPorts?: Record<string, number>;
  groupListeners?: GroupListener[];
  mixedPort?: number;
  allowLan?: boolean;
  dnsYaml?: string;
  ruleProviderBaseUrl?: string;
  testUrl?: string;
  testInterval?: number;
  sharedHealthChecks?: boolean;
  cnIpNoResolve?: boolean;
  experimentalCnUseCnRuleSet?: boolean;
  autoSelectStrategy?: 'url-test';
};

export type CuratedRule = {
  id: string;
  name: string;
  nameZh: string;
  category: string;
  behavior: RuleBehavior;
  path: string;
};

export type ClashMeta = {
  modules: ProxyModule[];
  customRuleTypes: Record<
    string,
    { label: string; shortLabel?: string; example?: string; hint?: string; noResolve?: boolean; commaPayload?: boolean }
  >;
  templates: { id: TemplateType; name: string; description: string; groupCount: number; ruleCount: number }[];
  templateRuleEdits: Record<TemplateType, Record<string, BuiltinRuleEdit>>;
  templateDefaults: Record<TemplateType, string[]>;
  defaults: {
    testUrl: string;
    testInterval: number;
    ruleProviderBaseUrl: string;
    cnIpNoResolve: boolean;
    experimentalCnUseCnRuleSet: boolean;
    dnsYaml: string;
    sharedHealthChecks: boolean;
  };
  templateSchema: string;
  ruleCategories: Record<string, { name: string; emoji: string }>;
  curatedRules: CuratedRule[];
  regions: { id: string; label: string; emoji: string }[];
  cdnPresets: Dto<'CdnPreset'>[];
};

export type FailedSource = {
  id: string;
  type: SourceType;
  content?: string | null;
  errorMessage: string;
  errorCategory?: string;
  httpStatus?: number;
  publicReason?: string | null;
};

export type EditorImportResult = {
  nodes: ClashNode[];
  config: ClashConfig;
  renameMap: Record<string, string>;
  subscriptionInfo: SubscriptionInfo;
  failedSources: FailedSource[];
  refreshedSourceCount: number;
  failedSourceCount: number;
};

export type PreviewResult = Dto<'PreviewResult'>;

export type RuleEntry = {
  key: string;
  text: string;
  kind: string;
  sourceLabel: string;
  summary: string;
  target: string;
  noResolve: boolean;
  editable: boolean;
  enabled: boolean;
};

export type TemplateSummary = Dto<'TemplateSummary'>;

export type TemplateConfig = {
  schema: string;
  template: TemplateType;
  enabledProxyGroups: string[];
  hiddenProxyGroups: string[];
  customProxyGroups: CustomProxyGroup[];
  customRuleSets: CustomRuleSet[];
  customRules: CustomRule[];
  dialerProxyGroups: DialerGroup[];
  dnsYaml: string;
  testUrl: string;
  testInterval: number;
  [key: string]: unknown;
};

export type TemplateDetail = TemplateSummary & { config: TemplateConfig };

export type AutoUpdateState = {
  externalFailureCount: number;
  lastFailedAt: string | null;
  lastAttemptedAt: string | null;
  nodeQuotaFailureCount: number;
  lastNodeQuotaExceededAt: string | null;
  lastNodeQuotaActual: number | null;
  lastNodeQuotaLimit: number | null;
  disabledAt: string | null;
  disabledReason: string | null;
  disabledPreviousInterval: number | null;
};

export type SubscriptionSummary = {
  version: Dto<'SubscriptionSummary'>['version'];
  id: string;
  name: string;
  token: string;
  path: string;
  subscriptionUrl: string;
  formats: SubscriptionFormat[];
  nodeCount: number;
  sourceCount: number;
  autoUpdateInterval: number | null;
  smartNodeMatchingEnabled: boolean;
  cdn: SubscriptionCdnSettings;
  subscriptionInfo: SubscriptionInfo;
  cacheExpiresAt: string | null;
  lastAccessedAt: string | null;
  lastUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  autoUpdateState: AutoUpdateState;
  refreshing: boolean;
};

export type SubscriptionDetail = SubscriptionSummary & { urls: string[]; nodes: ClashNode[]; config: ClashConfig };

export type SubscriptionPayload = {
  name?: string;
  urls?: string[];
  nodes?: ClashNode[];
  config?: ClashConfig;
  subscriptionInfo?: SubscriptionInfo;
  autoUpdateInterval?: number | null;
  smartNodeMatchingEnabled?: boolean;
  cdn?: SubscriptionCdnSettings;
};

export type RefreshResult = Dto<'RefreshResult'>;

export type RuleSearchItem = {
  id: string;
  name: string;
  nameZh: string;
  category: string;
  behavior: RuleBehavior;
  format: 'mrs';
  url: string;
};

export type RuleSearchResult = Dto<'RuleSearchResult'>;

type FailedSourceDto = Omit<FailedSource, 'errorCategory' | 'httpStatus'> & {
  errorCategory?: string | null;
  httpStatus?: number | null;
};
type WithFailuresDto<T> = Omit<T, 'failedSources'> & { failedSources: FailedSourceDto[] };

function withFailuresFromDto<T extends { failedSources: FailedSourceDto[] }>(data: T) {
  return {
    ...data,
    failedSources: data.failedSources.map((source) => ({
      ...source,
      errorCategory: source.errorCategory ?? undefined,
      httpStatus: source.httpStatus ?? undefined,
    })),
  };
}

// Pydantic emits null for absent metadata; the editor uses optional fields for unknown values.
type SubscriptionInfoDto = { [K in keyof SubscriptionInfo]: SubscriptionInfo[K] | null };
type WithInfoDto<T extends { subscriptionInfo: SubscriptionInfo }> = Omit<T, 'subscriptionInfo'> & {
  subscriptionInfo: SubscriptionInfoDto;
};

function withInfoFromDto<T extends { subscriptionInfo: SubscriptionInfoDto }>(data: T) {
  const info = data.subscriptionInfo;
  return {
    ...data,
    subscriptionInfo: {
      upload: info.upload ?? undefined,
      download: info.download ?? undefined,
      total: info.total ?? undefined,
      expire: info.expire ?? undefined,
      profileWebPageUrl: info.profileWebPageUrl ?? undefined,
      planName: info.planName ?? undefined,
    },
  };
}

// 订阅导入、刷新会依次尝试多个 User-Agent，单次请求可能超过默认 30 秒
const LONG_TIMEOUT = 180_000;

// ---- 元数据与设置 ----

export function getClashMetaApi(signal?: AbortSignal) {
  return requestClient.get<ClashMeta>('/clash/meta', undefined, { signal });
}

// ---- 编辑器 ----

export function editorImportApi(data: { config: ClashConfig; nodes: ClashNode[]; sourceIds?: string[] }) {
  return requestClient
    .post<WithFailuresDto<WithInfoDto<EditorImportResult>>>('/clash/editor/import', data, { timeout: LONG_TIMEOUT })
    .then(withFailuresFromDto)
    .then(withInfoFromDto);
}

export function editorPreviewApi(data: { config: ClashConfig; nodes: ClashNode[] }, signal?: AbortSignal) {
  return requestClient.post<PreviewResult>('/clash/editor/preview', data, { signal });
}

export function getBaseListenerPortsApi(config: Pick<ClashConfig, 'dnsYaml' | 'mixedPort'>, signal?: AbortSignal) {
  return requestClient.post<{ port: number; label: string }[]>('/clash/editor/listener-ports', { config }, { signal });
}

type EditorInbound = { key: string; name: string; host: string; protocols: string[] };

export function listMyEditorInboundsApi(signal?: AbortSignal) {
  return requestClient.get<{ items: EditorInbound[]; warnings: string[] }>('/clash/editor/my-inbounds', undefined, {
    signal,
  });
}

export function exportMyEditorInboundsApi(keys: string[], signal?: AbortSignal) {
  return requestClient.post<{ keys: string[]; content: string }>(
    '/clash/editor/my-inbounds/export',
    { keys },
    { signal },
  );
}

export function editorRulesApi(config: ClashConfig, signal?: AbortSignal) {
  return requestClient.post<{ entries: RuleEntry[]; match: RuleEntry }>('/clash/editor/rules', { config }, { signal });
}

export function applyTemplateApi(config: ClashConfig, templateId: string) {
  return requestClient.post<{ config: ClashConfig; appliedTemplateId: string }>('/clash/editor/apply-template', {
    config,
    templateId,
  });
}

// ---- 模板 ----

export function listTemplatesApi(tab: 'builtin' | 'mine', signal?: AbortSignal) {
  return requestClient.get<TemplateSummary[]>('/clash/templates', { tab }, { signal });
}

export function getTemplateApi(id: string, signal?: AbortSignal) {
  return requestClient.get<TemplateDetail>(`/clash/templates/${encodeURIComponent(id)}`, undefined, { signal });
}

export function validateTemplateApi(config: unknown) {
  return requestClient.post<TemplateConfig>('/clash/templates/validate', { config });
}

export function createTemplateApi(data: {
  name: string;
  description?: string;
  fromConfig?: ClashConfig;
  config?: TemplateConfig;
}) {
  return requestClient.post<TemplateSummary>('/clash/templates', data);
}

export function updateTemplateApi(
  id: string,
  data: Pick<Dto<'TemplateUpdatePayload'>, 'expectedVersion'> & {
    name?: string;
    description?: string;
    config?: TemplateConfig;
    fromConfig?: ClashConfig;
  },
) {
  return requestClient.patch<TemplateSummary>(`/clash/templates/${encodeURIComponent(id)}`, data);
}

export function deleteTemplateApi(id: string) {
  return requestClient.del<null>(`/clash/templates/${encodeURIComponent(id)}`);
}

// ---- 订阅 ----

export function listSubscriptionsApi(signal?: AbortSignal) {
  return requestClient
    .get<WithInfoDto<SubscriptionSummary>[]>('/clash/subscriptions', undefined, { signal })
    .then((items) => items.map(withInfoFromDto));
}

export function getSubscriptionApi(id: string, signal?: AbortSignal) {
  return requestClient
    .get<WithInfoDto<SubscriptionDetail>>(`/clash/subscriptions/${encodeURIComponent(id)}`, undefined, { signal })
    .then(withInfoFromDto);
}

export function createSubscriptionApi(data: SubscriptionPayload) {
  return requestClient.post<WithInfoDto<SubscriptionSummary>>('/clash/subscriptions', data).then(withInfoFromDto);
}

export function updateSubscriptionApi(
  id: string,
  data: SubscriptionPayload & Pick<Dto<'SubscriptionUpdatePayload'>, 'expectedVersion'>,
) {
  return requestClient
    .patch<WithInfoDto<SubscriptionSummary>>(`/clash/subscriptions/${encodeURIComponent(id)}`, data)
    .then(withInfoFromDto);
}

export function deleteSubscriptionApi(id: string) {
  return requestClient.del<null>(`/clash/subscriptions/${encodeURIComponent(id)}`);
}

export function refreshSubscriptionApi(id: string) {
  return requestClient
    .post<WithFailuresDto<RefreshResult>>(`/clash/subscriptions/${encodeURIComponent(id)}/refresh`, undefined, {
      timeout: LONG_TIMEOUT,
    })
    .then(withFailuresFromDto);
}

export function resetSubscriptionLinkApi(id: string, token: string) {
  return requestClient.post<Dto<'ResetLinkResult'>>(`/clash/subscriptions/${encodeURIComponent(id)}/reset-link`, {
    token,
  });
}

// ---- 规则库 ----

export function searchRulesApi(
  params: { keyword: string; type?: 'all' | 'geosite' | 'geoip'; page?: number; size?: number },
  signal?: AbortSignal,
) {
  return requestClient.get<RuleSearchResult>('/clash/rules/search', params, { signal });
}

export function detectRuleApi(url: string) {
  return requestClient.post<{ name: string; path: string; format: RuleFormat; behavior: RuleBehavior }>(
    '/clash/rules/detect',
    { url },
    { timeout: 60_000 },
  );
}
