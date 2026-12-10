import { usageFromDto } from '@/apis/plans';
import type { SubscriptionExport, SubscriptionOverview } from '@/services/subscription';
import { requestClient } from '@/utils/request';

// Exact wire quantities become numbers only in this read-only display model.
function display(data: SubscriptionOverview): SubscriptionOverview {
  for (const rule of [...(data.plan?.inbounds ?? []), ...(data.direct_bindings ?? [])]) {
    rule.traffic_limit_gb = Number(rule.traffic_limit_gb);
    rule.speed_limit_mbps = Number(rule.speed_limit_mbps);
    rule.multiplier = Number(rule.multiplier);
  }
  for (const limits of Object.values(data.assignment?.limit_overrides ?? {})) {
    if (limits.traffic_limit_gb !== null) limits.traffic_limit_gb = Number(limits.traffic_limit_gb);
    if (limits.speed_limit_mbps !== null) limits.speed_limit_mbps = Number(limits.speed_limit_mbps);
  }
  const direct = (data.direct_bindings ?? []).flatMap((binding) => binding.usage ?? []);
  for (const usage of [...Object.values(data.assignment?.usage ?? {}), ...direct]) {
    Object.assign(usage, usageFromDto(usage));
  }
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
