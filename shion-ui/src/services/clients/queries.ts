import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { deleteClientApi, listClientsApi, refreshClientApi, saveClientApi, updateClientFlagsApi } from '@/apis/clients';
import { getClientsTrafficApi, getLatestMetricsApi, getMetricHistoryApi, type LatestMetric } from '@/apis/monitoring';
import { PERMISSIONS } from '@/constants/permissions';
import { queryClient } from '@/lib/query-client';
import { presentClient } from '@/services/clients/display';
import type { Client, ClientActions } from '@/services/clients/model';
import { chartHistory, historyRefetch, type Range, rangeSpec, trafficStep } from '@/services/clients/monitoring';
import { useMonitoringInterval } from '@/services/monitoring/queries';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.clients.all });

/** 客户端资产写操作：调用接口后刷新客户端查询（列表数据由 useLiveClients 从查询缓存派生）。 */
export const clientActions: ClientActions = {
  save: async (id, config) => {
    const row = await saveClientApi(config, id ?? undefined);
    await invalidate();
    return row.id;
  },
  setEnabled: async (id, enabled) => {
    await updateClientFlagsApi(id, { enabled });
    await invalidate();
  },
  setMaintenance: async (id, maintenance) => {
    await updateClientFlagsApi(id, { maintenance });
    await invalidate();
  },
  setAutoRenew: async (id, autoRenew) => {
    await updateClientFlagsApi(id, { autoRenew });
    await invalidate();
  },
  remove: async (id) => {
    await deleteClientApi(id);
    await invalidate();
  },
  report: async (id) => {
    await refreshClientApi(id);
    await Promise.all([
      invalidate(),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.xray(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.fakeSite(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.agentUpgrade(id) }),
    ]);
  },
};

/** 侧栏与客户端页面共享资产快照；不为收藏菜单加载监控曲线。 */
export function useClientList(live = true) {
  const allowed = useAuthStore((state) => state.permissions.includes(PERMISSIONS.systemManage));
  return useQuery({
    queryKey: queryKeys.clients.all,
    queryFn: ({ signal }) => listClientsApi(signal),
    enabled: allowed,
    refetchInterval: live && allowed ? 10_000 : false,
  });
}

/**
 * 客户端资产 + 最新指标 + 月流量的合并视图，直接由查询缓存派生（不另存快照）。
 * `live` 为 true 时轮询（页面入口使用）；子组件传 false，只订阅同一份缓存。
 */
export function useLiveClientsState(live = true) {
  const query = useClientList(live);
  const interval = useMonitoringInterval(live);
  const ids = (query.data ?? []).map((c) => c.id).sort();
  const latest = useQuery({
    queryKey: queryKeys.clients.latest(ids),
    queryFn: ({ signal }) => getLatestMetricsApi(ids, signal),
    enabled: ids.length > 0,
    refetchInterval: live ? interval : false,
    staleTime: interval,
    refetchIntervalInBackground: false,
  });
  const traffic = useQuery({
    queryKey: queryKeys.clients.traffic(ids),
    queryFn: ({ signal }) => getClientsTrafficApi(ids, signal),
    enabled: ids.length > 0,
    refetchInterval: live ? 60000 : false,
    staleTime: 30000,
  });
  const clients = useMemo<Client[]>(() => {
    const points = new Map<string, LatestMetric[]>();
    for (const point of latest.isError ? [] : (latest.data ?? [])) {
      const rows = points.get(point.client_id) ?? [];
      rows.push(point);
      points.set(point.client_id, rows);
    }
    // 趋势图统一读取历史聚合（近 1 小时起），这里不累积实时采样序列
    return (query.data ?? []).map((asset) =>
      presentClient(asset, points.get(asset.id) ?? [], traffic.isError ? undefined : traffic.data?.[asset.id]),
    );
  }, [query.data, latest.data, latest.isError, traffic.data, traffic.isError]);
  return {
    clients,
    loading: query.isPending,
    error: query.error?.message ?? '',
    metricError: latest.error?.message ?? (traffic.isError ? '客户端流量加载失败' : ''),
  };
}

export function useLiveClients(live = true) {
  return useLiveClientsState(live).clients;
}

const names = [
  'cpu.usage',
  'memory.usage',
  'network.rx.rate',
  'network.tx.rate',
  'network.rx.delta',
  'network.tx.delta',
];
export async function clientHistory(id: string, range: Range, signal?: AbortSignal) {
  const end = Date.now(),
    start =
      Math.floor(end / rangeSpec[range].step) * rangeSpec[range].step - rangeSpec[range].span + rangeSpec[range].step,
    resolution = rangeSpec[range].step;
  return chartHistory(
    await getMetricHistoryApi(
      id,
      names,
      new Date(start).toISOString(),
      new Date(end).toISOString(),
      resolution,
      signal,
    ),
  );
}

export async function clientTraffic(id: string, range: Range, signal?: AbortSignal) {
  const end = Date.now(),
    start =
      Math.floor(end / rangeSpec[range].step) * rangeSpec[range].step - rangeSpec[range].span + rangeSpec[range].step;
  return chartHistory(
    await getMetricHistoryApi(
      id,
      ['network.rx.delta', 'network.tx.delta'],
      new Date(start).toISOString(),
      new Date(end).toISOString(),
      trafficStep(range),
      signal,
    ),
  );
}
/** 网卡流量增量（接收 / 发送，GiB），只查询两条增量序列。 */
export function useClientTraffic(id: string, range: Range, enabled = true) {
  return useQuery({
    queryKey: queryKeys.clients.trafficRange(id, range),
    queryFn: ({ signal }) => clientTraffic(id, range, signal),
    refetchInterval: historyRefetch(range),
    enabled,
  });
}

/** 客户端资源 / 网卡历史曲线；查询键与详情页、仪表盘共用，同一范围只请求一次。 */
export function useClientHistory(id: string, range: Range, enabled = true) {
  return useQuery({
    queryKey: queryKeys.clients.history(id, range),
    queryFn: ({ signal }) => clientHistory(id, range, signal),
    refetchInterval: historyRefetch(range),
    enabled,
  });
}
