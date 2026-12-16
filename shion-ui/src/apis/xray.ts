import type { Dto } from '@/apis/dto';
import type { ResourceTarget, XrayConfig, XrayOutbound } from '@/services/xray/types';
import { requestClient } from '@/utils/request';

export type XrayResource = ResourceTarget & {
  label: string;
  address: string;
  port: number;
  /** 外部入站的 Clash 协议类型。 */
  protocol?: string | null;
  proxyAvailable: boolean;
  proxyReason: string;
};

export type XrayResources = {
  targets: XrayResource[];
  users: { id: string; name: string; enabled: boolean }[];
};

export type Publication = {
  id: string;
  version: number;
  status: string;
  report: {
    error?: string;
    cached_revision?: string;
    applied_revision?: string;
  };
  updated_at: string;
  created_at?: string;
};

export type AgentGeoData = {
  files: Partial<
    Record<
      'geoip' | 'geosite',
      {
        ready: boolean;
        matches_source: boolean;
        state: 'missing' | 'unconfigured' | 'downloading' | 'ready' | 'error' | 'unknown';
        error_code: string;
        updated_at: string | null;
        checked_at: string | null;
        sha256: string;
      }
    >
  >;
};

export type XrayRuntime = {
  geodata?: AgentGeoData | null;
  publication_stage?: string;
  received_hash?: string;
  applied_geodata?: Partial<Record<'geoip' | 'geosite', string>>;
  offline_protection?: boolean;
  authorization_until?: string;
  running: boolean;
  stopped: boolean;
  core_version: string;
  sync_status: string;
  error: string;
  error_code?: string;
};

export type XrayDiagnosis = Dto<'XrayDiagnosis'>;

export type XrayVersionState = {
  diagnosis: XrayDiagnosis | null;
  geodataReady: boolean;
  geodataRequired: Partial<Record<'geoip' | 'geosite', string[]>>;
  publicationStage: string;
  runtime: XrayRuntime | null;
  online: boolean;
  busy: boolean;
  latest: number;
  retryable: boolean;
  publicationIssue?: string;
  confirmationOverdue?: boolean;
  currentConfig: object | null;
  runningVersion: number;
  cachedVersion: number;
  editor: XrayConfig | null;
  publication: Publication | null;
  targetConfig: object | null;
};

export type VersionItem = {
  version: number;
  actor: string | null;
  description: string;
  restored_from: number | null;
  created_at: string;
};

/**
 * Only the public editor DTO is renamed recursively. Native config/currentConfig/targetConfig,
 * JSON strings (DNS and advanced JSON), runtime and publication receipts stay byte-for-byte intact.
 * Keep this whitelist aligned with the backend schemas/xray_dto.py EDITOR_FIELDS.
 */
const editorFields = {
  forbidDirectUse: 'forbid_direct_use',
  ipFilter: 'ip_filter',
  serviceName: 'service_name',
  serverName: 'server_name',
  certFile: 'cert_file',
  keyFile: 'key_file',
  allowInsecure: 'allow_insecure',
  requireMlkem: 'require_mlkem',
  routeGeneration: 'route_generation',
  serverNames: 'server_names',
  privateKey: 'private_key',
  publicKey: 'public_key',
  shortIds: 'short_ids',
  spiderX: 'spider_x',
  shortId: 'short_id',
  destOverride: 'dest_override',
  routeOnly: 'route_only',
  clientId: 'client_id',
  resourceId: 'resource_id',
  targetType: 'target_type',
  targetInbound: 'target_inbound',
  targetAddress: 'target_address',
  targetPort: 'target_port',
  domainStrategy: 'domain_strategy',
  sendThrough: 'send_through',
  outboundTag: 'outbound_tag',
  outboundTarget: 'outbound_target',
  sourceIps: 'source_ips',
  inboundTags: 'inbound_tags',
  userIds: 'user_ids',
  probeUrl: 'probe_url',
  probeInterval: 'probe_interval',
  routingStrategy: 'routing_strategy',
  freedomStrategy: 'freedom_strategy',
  logLevel: 'log_level',
  accessLog: 'access_log',
  maskAddress: 'mask_address',
  dnsLog: 'dns_log',
  dnsStrategy: 'dns_strategy',
  dnsServers: 'dns_servers',
  dnsHosts: 'dns_hosts',
  dnsDisableCache: 'dns_disable_cache',
  dnsDisableFallback: 'dns_disable_fallback',
  statsInbound: 'stats_inbound',
  statsOutbound: 'stats_outbound',
  statsUser: 'stats_user',
  connIdle: 'conn_idle',
  bufferSize: 'buffer_size',
  sniffingDefault: 'sniffing_default',
  defaultOutbound: 'default_outbound',
  blockTorrent: 'block_torrent',
  blockedIps: 'blocked_ips',
  blockedDomains: 'blocked_domains',
  directIps: 'direct_ips',
  directDomains: 'direct_domains',
  advancedJson: 'advanced_json',
} as const;

const versionStateFields = {
  geodataReady: 'geodata_ready',
  geodataRequired: 'geodata_required',
  publicationStage: 'publication_stage',
  publicationIssue: 'publication_issue',
  confirmationOverdue: 'confirmation_overdue',
  currentConfig: 'current_config',
  targetConfig: 'target_config',
  runningVersion: 'running_version',
  cachedVersion: 'cached_version',
} as const;

const resourceFields = {
  clientId: 'client_id',
  resourceId: 'resource_id',
  proxyAvailable: 'proxy_available',
  proxyReason: 'proxy_reason',
} as const;

type FieldMap = Readonly<Record<string, string>>;
type Renamed<T, M extends FieldMap> = { [K in keyof T as K extends keyof M ? M[K] : K]: T[K] };
type DeepRenamed<T, M extends FieldMap> = T extends readonly (infer Item)[]
  ? DeepRenamed<Item, M>[]
  : T extends object
    ? { [K in keyof T as K extends keyof M ? M[K] : K]: DeepRenamed<T[K], M> }
    : T;
type Reversed<M extends FieldMap> = { [K in keyof M as M[K]]: K };

function reverseFields<M extends FieldMap>(fields: M): Reversed<M> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [value, key])) as Reversed<M>;
}

function renameFields<T extends object, M extends FieldMap>(value: T, fields: M): Renamed<T, M> {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [Object.hasOwn(fields, key) ? fields[key] : key, item]),
  ) as Renamed<T, M>;
}

function renameEditor(value: unknown, fields: FieldMap): unknown {
  if (Array.isArray(value)) return value.map((item) => renameEditor(item, fields));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      Object.hasOwn(fields, key) ? fields[key] : key,
      renameEditor(item, fields),
    ]),
  );
}

const editorFromWireFields = reverseFields(editorFields);
const versionStateFromWireFields = reverseFields(versionStateFields);
const resourceFromWireFields = reverseFields(resourceFields);

export type EditorDto = DeepRenamed<XrayConfig, typeof editorFields>;
type VersionStateDto = Renamed<Omit<XrayVersionState, 'editor'>, typeof versionStateFields> & {
  editor: EditorDto | null;
};
type ResourceDirectoryDto = {
  targets: Renamed<XrayResource, typeof resourceFields>[];
  users: XrayResources['users'];
};
type VersionDetailDto = { config: object; editor: EditorDto };
type SaveVersionDto = VersionDetailDto & { version: number };

export function editorToDto<T extends XrayConfig | XrayOutbound>(editor: T): DeepRenamed<T, typeof editorFields> {
  return renameEditor(editor, editorFields) as DeepRenamed<T, typeof editorFields>;
}

export function editorFromDto(editor: EditorDto): XrayConfig {
  const parsed = renameEditor(editor, editorFromWireFields) as XrayConfig;
  return { ...parsed, forwards: parsed.forwards ?? [] };
}

function versionStateFromDto(data: VersionStateDto): XrayVersionState {
  return {
    ...renameFields(data, versionStateFromWireFields),
    editor: data.editor === null ? null : editorFromDto(data.editor),
  };
}

function resourceDirectoryFromDto(data: ResourceDirectoryDto): XrayResources {
  return { ...data, targets: data.targets.map((target) => renameFields(target, resourceFromWireFields)) };
}

const path = (id: string) => `/clients/${id}/xray`;

export function controlXrayApi(id: string, action: 'start' | 'stop' | 'restart' | 'sync') {
  return requestClient.post<{ task_id: string }>(`${path(id)}/control/${action}`);
}

export function getXrayVersionStateApi(id: string, signal?: AbortSignal) {
  return requestClient.get<VersionStateDto>(path(id), undefined, { signal }).then(versionStateFromDto);
}

export async function saveXrayVersionApi(id: string, body: { base: number; editor: XrayConfig; description?: string }) {
  const result = await requestClient.post<SaveVersionDto>(`${path(id)}/versions`, {
    ...body,
    editor: editorToDto(body.editor),
  });
  return { ...result, editor: editorFromDto(result.editor) };
}

export function validateXrayVersionApi(id: string, version: number) {
  return requestClient.post<{ ok: boolean; error: string }>(`${path(id)}/versions/${version}/validation`);
}

export function publishXrayVersionApi(id: string, body: { version: number; expected: string; retry: boolean }) {
  return requestClient.post<Publication>(`${path(id)}/publications`, body);
}

export function getXrayVersionHistoryApi(id: string, offset = 0) {
  return requestClient.get<VersionItem[]>(`${path(id)}/versions`, { offset });
}

export function getXrayVersionDetailApi(id: string, version: number) {
  return requestClient.get<VersionDetailDto>(`${path(id)}/versions/${version}`).then((result) => ({
    ...result,
    editor: editorFromDto(result.editor),
  }));
}

export function downloadClientGeodataApi(id: string) {
  return requestClient.post<{ task_id: string }>(`${path(id)}/geodata/download`);
}

export function getXrayResourceChoicesApi(
  id: string,
  configurations: { client_id: string; base: number; editor: XrayConfig }[],
) {
  return requestClient
    .post<ResourceDirectoryDto>(`${path(id)}/resources/choices`, {
      configurations: configurations.map((configuration) => ({
        ...configuration,
        editor: editorToDto(configuration.editor),
      })),
    })
    .then(resourceDirectoryFromDto);
}

export function getXrayResourceUsageApi(id: string, scope: 'inbounds' | 'outbounds' | 'rules', resource_id: string) {
  return requestClient.get<{
    resources: {
      client_id: string;
      name: string;
      stage: 'draft' | 'published' | 'authorization';
    }[];
    plans: { id: string; name: string }[];
  }>(`${path(id)}/resource-usage`, { scope, resource_id });
}

export type XrayMetricObject = Dto<'XrayMetricObject'>;

export type XrayMetricSummary = Dto<'XrayMetricSummary'>;

export function getXrayMetricSummaryApi(id: string, signal?: AbortSignal) {
  return requestClient.get<XrayMetricSummary>(`/clients/${id}/xray/metrics/summary`, undefined, { signal });
}

export function resetXrayMetricsApi(id: string, item: XrayMetricObject) {
  return requestClient.post(`/clients/${id}/xray/metrics/display-reset`, {
    scope: item.scope,
    object_id: item.id,
  });
}
