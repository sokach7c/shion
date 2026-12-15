import { assignmentFromDto, planFromDto } from '@/apis/plans';
import type { SubscriptionExport, SubscriptionOverview } from '@/services/subscription';
import { requestClient } from '@/utils/request';

// Exact wire quantities become numbers only in this read-only display model.
function display(data: SubscriptionOverview): SubscriptionOverview {
  if (data.plan) data.plan = planFromDto(data.plan);
  if (data.assignment) data.assignment = assignmentFromDto(data.assignment);
  return data;
}

export function getMySubscriptionApi(signal?: AbortSignal) {
  return requestClient.get<SubscriptionOverview>('/my/subscription', undefined, { signal }).then(display);
}

export function exportMySubscriptionApi(signal?: AbortSignal) {
  return requestClient.post<SubscriptionExport>('/my/subscription/export', undefined, { signal });
}

export function resetMySubscriptionLinkApi() {
  return requestClient.post('/my/subscription/reset-link');
}

export function renewMySubscriptionLinkApi() {
  return requestClient.post('/my/subscription/renew-link');
}
