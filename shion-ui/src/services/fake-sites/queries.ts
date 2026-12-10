import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { getFakeSiteRepoApi, listFakeSitesApi, syncFakeSiteRepoApi } from '@/apis/fake-sites';
import { toast } from '@/components/ui/toast';
import { queryKeys } from '@/services/query-keys';

export const fakeSitesOptions = queryOptions({
  queryKey: queryKeys.fakeSites,
  queryFn: ({ signal }) => listFakeSitesApi(signal),
});
export const fakeSiteRepoOptions = queryOptions({
  queryKey: queryKeys.fakeSiteRepo,
  queryFn: ({ signal }) => getFakeSiteRepoApi(signal),
  refetchInterval: (query) => (query.state.data?.syncing ? 2000 : false),
});

export function useFakeSiteRepo() {
  const cache = useQueryClient();
  const repo = useQuery(fakeSiteRepoOptions);
  const wasSyncing = useRef(false);
  useEffect(() => {
    if (!repo.data) return;
    if (wasSyncing.current && !repo.data.syncing) {
      if (repo.data.last_error) toast.error('仓库同步失败', { description: repo.data.last_error });
      else toast.success(`已同步 ${repo.data.site_count} 个伪装站点`);
      void cache.invalidateQueries({ queryKey: queryKeys.fakeSites });
    }
    wasSyncing.current = repo.data.syncing;
  }, [repo.data, cache]);
  const sync = useMutation({
    mutationFn: syncFakeSiteRepoApi,
    onSuccess: async () => {
      await cache.cancelQueries({ queryKey: queryKeys.fakeSiteRepo });
      wasSyncing.current = true;
      cache.setQueryData(
        queryKeys.fakeSiteRepo,
        (current: typeof repo.data) => current && { ...current, syncing: true },
      );
      void cache.invalidateQueries({ queryKey: queryKeys.fakeSiteRepo });
    },
  });
  return { repo, sync, syncing: sync.isPending || Boolean(repo.data?.syncing) };
}
