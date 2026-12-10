import { queryOptions, useQuery } from '@tanstack/react-query';
import { getMetricSettingsApi } from '@/apis/monitoring';
import { PERMISSIONS } from '@/constants/permissions';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

export const monitoringSettingsOptions = queryOptions({
  queryKey: queryKeys.settings.metrics,
  queryFn: ({ signal }) => getMetricSettingsApi(signal),
  staleTime: 60000,
});
export function useMonitoringInterval(live = true) {
  const allowed = useAuthStore((state) => state.permissions.includes(PERMISSIONS.systemManage));
  const settings = useQuery({
    ...monitoringSettingsOptions,
    enabled: allowed,
    refetchInterval: allowed && live ? 60000 : false,
    refetchIntervalInBackground: false,
  });
  return (settings.data?.refresh_interval_seconds ?? 5) * 1000;
}
