import { queryOptions } from '@tanstack/react-query';
import { listAlertEventsApi } from '@/apis/alerts';
import { getNotificationSettingsApi } from '@/apis/system-settings';
import { FIRING_LIMIT } from '@/services/alerts/model';
import { queryKeys } from '@/services/query-keys';

/** 进行中的告警：告警页与命令面板共用同一缓存，轮询由使用方决定。 */
export const firingAlertsQuery = () =>
  queryOptions({
    queryKey: queryKeys.alerts.firing,
    queryFn: ({ signal }) => listAlertEventsApi({ page: 1, size: FIRING_LIMIT, status: 'firing' }, signal),
  });

export function notificationSettingsQuery() {
  return queryOptions({
    queryKey: queryKeys.settings.notifications,
    queryFn: ({ signal }) => getNotificationSettingsApi(signal),
  });
}
