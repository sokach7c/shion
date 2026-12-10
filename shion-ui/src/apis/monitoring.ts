import type { Dto } from '@/apis/dto';
import type { XrayMetricObject } from '@/apis/xray';
import { requestClient } from '@/utils/request';

export type MetricTags = Record<string, string>;

export type LatestMetric = {
  series_id: string;
  client_id: string;
  name: string;
  tags: MetricTags;
  status: string;
  value: string | null;
  last_value: string | null;
  observed_at: string;
  value_at: string | null;
};

export type MetricPoint = {
  series_id: string;
  client_id: string;
  name: string;
  tags: MetricTags;
  time: string;
  resolution_ms: number;
  count: string;
  avg?: string | null;
  sum?: string | null;
  min?: string | null;
  max?: string | null;
  last?: string | null;
  quality: 'collecting' | 'partial' | 'error' | 'complete';
  incomplete: boolean;
  provisional: boolean;
  coverage_ms: number;
  estimated: boolean;
  gap_count: string;
  reset_count: string;
  error_count: string;
};

export type MetricHistory = Dto<'MetricHistory'>;

export type MetricConfig = GlobalProbeSettings & {
  client_enabled: boolean;
  config_revision: string | null;
  applied_revision: string | null;
  group_status: { apply?: string; error_code?: string } & Record<string, unknown>;
  committed_at: string | null;
};

export type ClientTraffic = Dto<'ClientTraffic'>;

export type MonitoringGroups = Record<'system' | 'network' | 'probe' | 'xray', boolean>;
export type GlobalProbeSettings = {
  groups: MonitoringGroups;
  revision: string | null;
  user_details: boolean;
  speed_interval_seconds: number;
  report_interval_seconds: number;
  system_interval_seconds: number;
  probe_interval_seconds: number;
  refresh_interval_seconds: number;
};

export function getMetricSettingsApi(signal?: AbortSignal) {
  return requestClient.get<GlobalProbeSettings>('/settings/monitoring', undefined, { signal });
}

export function saveMetricSettingsApi(body: GlobalProbeSettings) {
  return requestClient.put<GlobalProbeSettings>('/settings/monitoring', body);
}

export function getClientMetricConfigApi(id: string, signal?: AbortSignal) {
  return requestClient.get<MetricConfig>(`/monitoring/clients/${id}/config`, undefined, { signal });
}

export async function getLatestMetricsApi(ids: string[], signal?: AbortSignal) {
  const result: LatestMetric[] = [];
  for (let offset = 0; offset < ids.length; offset += 20)
    result.push(
      ...(
        await requestClient.post<(Omit<LatestMetric, 'observed_at'> & { observed_at: string | null })[]>(
          '/monitoring/clients/latest',
          { client_ids: ids.slice(offset, offset + 20) },
          { signal },
        )
      ).map((metric) => ({ ...metric, observed_at: metric.observed_at ?? '' })),
    );
  return result;
}

export function getMetricHistoryApi(
  id: string,
  names: string[],
  start: string,
  end: string,
  resolution_ms?: 60000 | 300000 | 900000 | 1800000 | 3600000 | 7200000 | 14400000 | 86400000,
  signal?: AbortSignal,
) {
  return requestClient.post<MetricHistory>(
    '/monitoring/query',
    { client_ids: [id], names, start, end, resolution_ms, aggregations: ['avg', 'sum', 'count'] },
    { signal },
  );
}

export async function getClientsTrafficApi(ids: string[], signal?: AbortSignal) {
  const result: Record<string, ClientTraffic> = {};
  for (let offset = 0; offset < ids.length; offset += 20)
    Object.assign(
      result,
      await requestClient.post<Record<string, ClientTraffic>>(
        '/monitoring/clients/traffic',
        { client_ids: ids.slice(offset, offset + 20) },
        { signal },
      ),
    );
  return result;
}

export function resetClientTrafficApi(id: string) {
  return requestClient.post<{ reset_at: string; series: number }>(`/monitoring/clients/${id}/display-reset`);
}

export type ProbeSettings = Dto<'ProbeConfig'>;

export function getNetworkProbeSettingsApi() {
  return requestClient.get<ProbeSettings>('/settings/monitoring/probes');
}

export function saveNetworkProbeSettingsApi(body: Pick<ProbeSettings, 'province' | 'engine'>) {
  return requestClient.put<ProbeSettings>('/settings/monitoring/probes', body);
}

export type MonitoringRange = '1h' | '6h' | '24h' | '3d' | '7d';
export type MonitoringWindow =
  { kind: 'preset'; range: MonitoringRange } | { kind: 'custom'; start: string; end: string };

export const presetWindow = (range: MonitoringRange): MonitoringWindow => ({ kind: 'preset', range });
export const customWindow = (start: string, end: string): MonitoringWindow => ({ kind: 'custom', start, end });
export const monitoringWindowKey = (window: MonitoringWindow) =>
  window.kind === 'preset' ? window.range : `${window.start}..${window.end}`;
export const monitoringWindowParams = (window: MonitoringWindow) =>
  window.kind === 'preset' ? { range: window.range } : { start: window.start, end: window.end };

export type UserTrafficScope = { userId?: string; clientId?: string; inboundId?: string };
export type UserTraffic = Dto<'UserTraffic'>;
export type UserTrafficResult = Dto<'UserTrafficResult'>;
export type MonitoringSort = 'traffic' | 'uplink_rate' | 'downlink_rate' | 'username';
export type UserTrafficQuery = {
  scope: UserTrafficScope;
  window: MonitoringWindow;
  search?: string;
  sort?: MonitoringSort;
  offset?: number;
  limit?: number;
};
export function getUserTrafficApi(
  { scope, window, search = '', sort = 'traffic', offset = 0, limit = 50 }: UserTrafficQuery,
  signal?: AbortSignal,
) {
  return requestClient.get<UserTrafficResult>(
    '/monitoring/user-traffic',
    {
      client_id: scope.clientId,
      inbound_id: scope.inboundId,
      user_id: scope.userId,
      ...monitoringWindowParams(window),
      search,
      sort,
      offset,
      limit,
    },
    { signal },
  );
}

/** 网卡收发（rx 为下载）；字节数为十进制字符串，null 表示未知。 */
export type NetworkTotals = Dto<'NetworkTotals'>;
/** Xray 入站上下行；字节数为十进制字符串，null 表示未知。 */
export type XrayTotals = Dto<'XrayTotals'>;
export type UsageStat = Dto<'UsageStat'>;
/** 某运营商最新探测目标的区间统计；ICMP 丢包率与 TCP 连接失败率分列，不混算。 */
export type ProbeSummary = Dto<'ProbeSummary'>;
/** 数据分析的客户端区间汇总；未开启的监控组或无采样的部分为 null。 */
export type ClientSummary = Dto<'ClientSummary'>;
export function getClientSummaryApi(clientId: string, window: MonitoringWindow, signal?: AbortSignal) {
  return requestClient.get<ClientSummary>(`/monitoring/clients/${clientId}/summary`, monitoringWindowParams(window), {
    signal,
  });
}

export function getMonitoringHistoryApi(
  clientId: string,
  window: MonitoringWindow,
  group: 'all' | 'system' | 'network' | 'probe' | 'inbound' | 'users',
  objectId?: string,
  signal?: AbortSignal,
) {
  return requestClient.get<MetricHistory>(
    `/monitoring/clients/${clientId}/history`,
    { ...monitoringWindowParams(window), group, object_id: objectId },
    { signal },
  );
}
/** 某用户在全部客户端、全部入站的流量序列（标签含 object_id、user_id）。 */
export function getUserHistoryApi(userId: string, window: MonitoringWindow, signal?: AbortSignal) {
  return requestClient.get<MetricHistory>(`/monitoring/users/${userId}/history`, monitoringWindowParams(window), {
    signal,
  });
}
export function getMonitoringMaintenanceApi(signal?: AbortSignal) {
  return requestClient.get<
    { job: string; completed_at: string | null; backlog_count: number; error_code: string | null }[]
  >('/monitoring/maintenance', undefined, { signal });
}

export type MetricDefinition = {
  name: string;
  group: string;
  unit: string;
  kind: 'gauge' | 'counter';
  tags: string[];
  retention_days: number;
  delta_name: string | null;
};
export type MetricStorageSettings = {
  storage: {
    revision: string | null;
    default_retention_days: number;
    minute_retention_minutes: number;
    five_minute_retention_minutes: number;
    hour_retention_hours: number;
  };
  metrics: {
    revision: string | null;
    overrides: Record<string, { retention_days: number }>;
  };
};
export function getMetricCatalogApi(signal?: AbortSignal) {
  return requestClient.get<MetricDefinition[]>('/monitoring/catalog', undefined, { signal });
}
export function getMetricStorageSettingsApi(signal?: AbortSignal) {
  return requestClient.get<MetricStorageSettings>('/settings/monitoring/storage', undefined, { signal });
}
export function saveMetricStorageSettingsApi(payload: MetricStorageSettings) {
  return requestClient.put<MetricStorageSettings>('/settings/monitoring/storage', payload);
}

/** 速度曲线的区间与桶长：只查分桶增量，不再读取实时原始速率；1 小时为 1 分钟桶，24 小时为 15 分钟桶，7 天为 2 小时桶。 */
export const xraySpan = {
  '1h': { span: 3600000, step: 60000 },
  '24h': { span: 86400000, step: 900000 },
  '7d': { span: 604800000, step: 7200000 },
} as const;

export function getXrayMetricHistoryApi(id: string, item: XrayMetricObject, range: string, signal?: AbortSignal) {
  return requestClient.get<MetricHistory>(
    `/monitoring/clients/${id}/history`,
    {
      range: range === 'day' ? '24h' : range === 'week' ? '7d' : '1h',
      group: 'inbound',
      object_id: item.id,
    },
    { signal },
  );
}

export function getXraySpeedHistoryApi(id: string, range: '1h' | '24h' | '7d', signal?: AbortSignal) {
  return requestClient.get<MetricHistory>(`/monitoring/clients/${id}/history`, { range, group: 'inbound' }, { signal });
}
