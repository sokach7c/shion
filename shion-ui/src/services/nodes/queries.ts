import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ClashNode } from '@/apis/clash';
import { deleteExternalNodeApi, importExternalNodesApi, listExternalNodesApi } from '@/apis/external-nodes';
import { queryClient } from '@/lib/query-client';
import type { ExternalNode } from '@/services/nodes/model';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

const empty: ExternalNode[] = [];

export const externalNodesQuery = queryOptions({
  queryKey: queryKeys.externalNodes,
  queryFn: ({ signal }) => listExternalNodesApi(signal),
});

/** 外部入站快照。页面入口传 `poll` 轮询，子组件只订阅缓存。 */
export function useExternalNodes(poll?: number) {
  const query = useQuery({ ...externalNodesQuery, refetchInterval: poll ?? false });
  return { query, nodes: query.data ?? empty };
}

const key = queryKeys.externalNodes;
const refresh = () => queryClient.invalidateQueries({ queryKey: key });
const patchCache = (change: (nodes: ExternalNode[]) => ExternalNode[]) =>
  queryClient.setQueryData<ExternalNode[]>(key, (nodes) => (nodes ? change(nodes) : nodes));

/** 外部入站写操作；登录状态在请求期间变化时丢弃结果，不写入新账号的缓存。 */
export const nodeActions = {
  importNodes: async (source: string, items: { config: ClashNode; original_link: string | null }[]) => {
    const sessionEpoch = useAuthStore.getState().sessionEpoch;
    const result = await importExternalNodesApi(source, items);
    if (sessionEpoch !== useAuthStore.getState().sessionEpoch) throw new Error('登录状态已变化，请重新加载节点列表');
    await refresh();
    return result.ids;
  },
  remove: async (ids: string[]) => {
    const sessionEpoch = useAuthStore.getState().sessionEpoch;
    await deleteExternalNodeApi(ids);
    if (sessionEpoch !== useAuthStore.getState().sessionEpoch) return;
    const removed = new Set(ids);
    patchCache((nodes) => nodes.filter((node) => !removed.has(node.id)));
    await refresh();
  },
};
