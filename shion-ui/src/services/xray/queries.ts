import { type QueryClient, queryOptions, useQueries, useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { getXrayResourceChoicesApi, getXrayVersionStateApi } from '@/apis/xray';
import { isReporting } from '@/services/clients/display';
import type { Client as Server } from '@/services/clients/model';
import { useClientList } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';
import { inboundOptions } from '@/services/xray/generate';
import { useXrayDraft, useXrayEditorConfig, useXrayStore, useXraySync } from '@/services/xray/store';
import type { XrayConfig, XrayInbound, XrayOutbound } from '@/services/xray/types';

/** Both editors represent the same saved client configurations and publications. */
export async function invalidateXrayViews(cache: QueryClient, ids?: string[]) {
  await Promise.all([
    cache.invalidateQueries({ queryKey: queryKeys.plans.relayForwards }),
    ...(ids?.length
      ? ids.map((id) => cache.invalidateQueries({ queryKey: queryKeys.clients.detail(id) }))
      : [cache.invalidateQueries({ queryKey: queryKeys.clients.all })]),
  ]);
}

export function xrayQueryOptions(id: string) {
  return queryOptions({
    queryKey: queryKeys.clients.xray(id),
    staleTime: 2000,
    queryFn: ({ signal }) => getXrayVersionStateApi(id, signal),
  });
}

/** Polls the client's version state until runtime arrives, then keeps it fresh while online. */
export function useXrayQuery(serverId: string, poll = false) {
  const awaitingRuntime = useRef<number | null>(null);
  return useQuery({
    ...xrayQueryOptions(serverId),
    enabled: poll,
    refetchInterval: (query) => {
      if (!poll) return false;
      if (query.state.error) return 30_000;
      const data = query.state.data;
      if (data?.online && !data.runtime) {
        awaitingRuntime.current ??= Date.now();
        return Date.now() - awaitingRuntime.current < 60_000 ? 3000 : 15_000;
      }
      awaitingRuntime.current = null;
      const active = Boolean(
        data?.busy || (data?.publication && ['pending', 'applying'].includes(data.publication.status)),
      );
      if (active) return 3000;
      return data?.online ? 15_000 : false;
    },
    refetchIntervalInBackground: false,
  });
}

export function useXrayConfig(serverId: string) {
  return useXrayEditorConfig(serverId);
}

/** 同步状态：已同步、待同步、无法下发（探针未上报）或同步中。 */
export function useXrayStatus(server: Server) {
  const sync = useXraySync(server.id);
  const reporting = isReporting(server);
  const draft = useXrayDraft(server.id);
  const pending = draft ? 1 : Math.max(0, sync.desired - sync.published);
  const state = sync.syncing
    ? 'syncing'
    : sync.retryable ||
        sync.error ||
        sync.confirmationOverdue ||
        sync.status === 'unknown' ||
        sync.status === 'failed' ||
        sync.status === 'recovery_failed'
      ? 'blocked'
      : pending > 0 || sync.status === 'cached'
        ? 'pending'
        : 'synced';
  return { sync, pending, state, reporting } as const;
}

/** Resolve rename intent at the edit event, before another resource can reuse the old tag. */
export function editInbound(config: XrayConfig, item: XrayInbound): XrayConfig {
  const old = config.inbounds.find((entry) => entry.id === item.id);
  return {
    ...config,
    inbounds: old ? config.inbounds.map((entry) => (entry.id === item.id ? item : entry)) : [...config.inbounds, item],
    rules: config.rules.map((rule) => ({
      ...rule,
      inboundTags: rule.inboundTags.map((tag) => (old && tag === old.tag ? item.tag : tag)),
    })),
  };
}

export function editOutbound(config: XrayConfig, item: XrayOutbound): XrayConfig {
  const old = config.outbounds.find((entry) => entry.id === item.id);
  return {
    ...config,
    outbounds: old
      ? config.outbounds.map((entry) => (entry.id === item.id ? item : entry))
      : [...config.outbounds, item],
    rules: config.rules.map((r) => (old && r.outboundTag === old.tag ? { ...r, outboundTag: item.tag } : r)),
    settings:
      old && config.settings.defaultOutbound === old.tag
        ? { ...config.settings, defaultOutbound: item.tag }
        : config.settings,
  };
}

/** 页面入口控制轮询；入站及配置直接派生自 React Query 缓存。 */
export function useClientInbounds(poll: number | false = false) {
  const clients = useClientList(poll !== false);
  const assets = clients.data ?? [];
  const queries = useQueries({
    queries: assets.map((client) => ({
      ...xrayQueryOptions(client.id),
      refetchInterval: poll,
      staleTime: 10_000,
    })),
  });
  const snapshots = assets.flatMap((client, index) => {
    const query = queries[index];
    return query.data ? [{ client, state: query.data, stale: query.isError || clients.isError }] : [];
  });
  const entries = snapshots.flatMap(({ client, state, stale }) =>
    inboundOptions(client, state).map((option) => ({ option, state, stale })),
  );
  const errors = [
    clients.error && `客户端列表：${clients.error.message}`,
    ...queries.map((query, index) => query.error && `${assets[index].name}：${query.error.message}`),
  ].filter(Boolean);
  return {
    entries,
    snapshots,
    options: entries.map((entry) => entry.option),
    loading: clients.isPending || queries.some((query) => query.isPending),
    error: errors.length ? new Error(errors.join('；')) : null,
    retry: () => void Promise.all([clients.refetch(), ...queries.map((query) => query.refetch())]),
  };
}

/**
 * 授权页面共用入站目录。版本状态写入与编辑器相同的 React Query 缓存键，
 * 出口编辑器直接从缓存派生基线，本地草稿保存在 store 中不受影响。
 */
export function useManagedNodes(poll: number) {
  return useClientInbounds(poll);
}

export function useXrayResources(id: string) {
  const revision = useXrayStore((state) => state.draftRevision);
  return useQuery(xrayResourcesOptions(id, revision));
}

export function xrayResourcesOptions(id: string, revision: number) {
  return queryOptions({
    queryKey: queryKeys.clients.xrayResources(id, revision),
    queryFn: () =>
      getXrayResourceChoicesApi(
        id,
        Object.entries(useXrayStore.getState().drafts).map(([client_id, draft]) => ({
          client_id,
          base: draft.base,
          editor: draft.editor,
        })),
      ),
    staleTime: 30_000,
  });
}
