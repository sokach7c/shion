import type { Dto } from '@/apis/dto';
import type {
  PlanInbound,
  PlanPayload,
  ProxyPlan,
  ProxyUser,
  RelayForwardOption,
  UsageSnapshot,
  UserPlan,
  UserPlanPayload,
} from '@/services/plans/model';
import type { SubscriptionFormat } from '@/services/subscription';
import { requestClient } from '@/utils/request';

export type AuthorizationState = Dto<'AuthorizationView'>;

export type PlanData = {
  authorizations: Record<string, AuthorizationState>;
  plans: ProxyPlan[];
  users: ProxyUser[];
  userPlans: UserPlan[];
};

// Decimal counters stay exact on the wire; only the existing display model uses numbers.
export type UsageDto = Omit<UsageSnapshot, 'uplink' | 'downlink' | 'billed_bytes' | 'reported_at'> & {
  uplink: string | number;
  downlink: string | number;
  billed_bytes: string | number;
  reported_at: string | null;
};

export function usageFromDto(usage: UsageDto): UsageSnapshot {
  return {
    ...usage,
    uplink: Number(usage.uplink),
    downlink: Number(usage.downlink),
    billed_bytes: Number(usage.billed_bytes),
    reported_at: usage.reported_at ?? '',
  };
}

// The UI edits bounded quantities as numbers; the API transports exact decimal strings.
const inboundToDto = (rule: PlanInbound) => ({
  ...rule,
  relay_forwards: rule.relay_forwards ?? [],
  traffic_limit_gb: String(rule.traffic_limit_gb),
  speed_limit_mbps: String(rule.speed_limit_mbps),
  multiplier: String(rule.multiplier),
});
const inboundFromDto = (rule: PlanInbound): PlanInbound => ({
  ...rule,
  relay_forwards: rule.relay_forwards ?? [],
  traffic_limit_gb: Number(rule.traffic_limit_gb),
  speed_limit_mbps: Number(rule.speed_limit_mbps),
  multiplier: Number(rule.multiplier),
});
function display(data: PlanData): PlanData {
  return {
    ...data,
    plans: data.plans.map((plan) => ({ ...plan, inbounds: plan.inbounds.map(inboundFromDto) })),
    userPlans: data.userPlans.map((assignment) => ({
      ...assignment,
      limit_overrides:
        assignment.limit_overrides &&
        Object.fromEntries(
          Object.entries(assignment.limit_overrides).map(([key, limits]) => [
            key,
            {
              ...limits,
              traffic_limit_gb: limits.traffic_limit_gb === null ? null : Number(limits.traffic_limit_gb),
              speed_limit_mbps: limits.speed_limit_mbps === null ? null : Number(limits.speed_limit_mbps),
            },
          ]),
        ),
      usage:
        assignment.usage &&
        Object.fromEntries(Object.entries(assignment.usage).map(([key, usage]) => [key, usageFromDto(usage)])),
    })),
  };
}
export function listPlansApi(signal?: AbortSignal) {
  return requestClient.get<PlanData>('/plans', undefined, { signal }).then(display);
}

export function listRelayForwardsApi(signal?: AbortSignal) {
  return requestClient
    .get<{ items: RelayForwardOption[] }>('/plans/relay-forwards', undefined, { signal })
    .then((data) => data.items);
}

export function savePlanApi(id: string | null, payload: PlanPayload & { expected_updated_at?: string }) {
  return id
    ? requestClient.put<{ id: string }>(`/plans/${id}`, { ...payload, inbounds: payload.inbounds?.map(inboundToDto) })
    : requestClient.post<{ id: string }>('/plans', { ...payload, inbounds: payload.inbounds?.map(inboundToDto) });
}

export function updatePlanApi(id: string, payload: Partial<PlanPayload> & { expected_updated_at: string }) {
  return requestClient.patch(`/plans/${id}`, { ...payload, inbounds: payload.inbounds?.map(inboundToDto) });
}

export function deletePlanApi(id: string) {
  return requestClient.del(`/plans/${id}`);
}

export function assignUserPlanApi(userId: string, payload: UserPlanPayload, assignmentId?: string) {
  return requestClient.put(`/plans/users/${userId}${assignmentId ? `/${assignmentId}` : ''}`, {
    ...payload,
    limit_overrides:
      payload.limit_overrides &&
      Object.fromEntries(
        Object.entries(payload.limit_overrides).map(([key, limits]) => [
          key,
          {
            ...limits,
            traffic_limit_gb: limits.traffic_limit_gb === null ? null : String(limits.traffic_limit_gb),
            speed_limit_mbps: limits.speed_limit_mbps === null ? null : String(limits.speed_limit_mbps),
          },
        ]),
      ),
  });
}

export function setUserPlanEnabledApi(id: string, enabled: boolean) {
  return requestClient.patch(`/plans/assignments/${id}/enabled`, { enabled });
}

export function renewUserPlanApi(id: string, days: number) {
  return requestClient.post(`/plans/assignments/${id}/renew`, { days });
}

export function unassignUserPlanApi(id: string) {
  return requestClient.del(`/plans/assignments/${id}`);
}

export function resetUserPlanUsageApi(id: string, key: string) {
  return requestClient.post(`/plans/assignments/${id}/usage/reset`, { key });
}

type BindingPage = Dto<'SourceBindings'>;
export function listSourceIPsApi(user: string, key: string, after: string, signal?: AbortSignal) {
  return requestClient.get<BindingPage>(`/plans/users/${user}/source-ips`, { key, after }, { signal });
}
export function releaseSourceIPApi(user: string, key: string, binding: string) {
  return requestClient.post(`/plans/users/${user}/source-ips/release`, { key, binding });
}

export type DirectBinding = PlanInbound & {
  id: string;
  user_id: string;
  updated_at: string;
  enabled: boolean;
  starts_at: string;
  expires_at: string;
  is_reset: boolean;
  reset_day: number;
  usage: Partial<UsageSnapshot> | null;
};
export type DirectInput = Omit<DirectBinding, 'id' | 'user_id' | 'updated_at' | 'usage'> & {
  expected_updated_at?: string;
};
export function listDirectBindingsApi(signal?: AbortSignal) {
  return requestClient
    .get<{
      bindings: (Omit<DirectBinding, 'usage'> & { usage: UsageDto | null })[];
      credentials: { user_id: string; version: number }[];
    }>('/plans/direct-bindings', undefined, { signal })
    .then((data) => {
      return {
        ...data,
        bindings: data.bindings.map((binding) => ({
          ...binding,
          ...inboundFromDto(binding),
          usage: binding.usage === null ? null : usageFromDto(binding.usage),
        })),
      };
    });
}
export function saveDirectBindingApi(uid: string, data: DirectInput) {
  return requestClient.put(`/plans/users/${uid}/inbounds`, {
    ...data,
    relay_forwards: data.relay_forwards ?? [],
    traffic_limit_gb: String(data.traffic_limit_gb),
    speed_limit_mbps: String(data.speed_limit_mbps),
    multiplier: String(data.multiplier),
  });
}
export function removeDirectBindingApi(uid: string, row: DirectBinding) {
  return requestClient.del(`/plans/users/${uid}/inbounds/${row.id}`, undefined, {
    params: { expected_updated_at: row.updated_at },
  });
}
export function rotateUserCredentialsApi(uid: string, version: number) {
  return requestClient.post(`/plans/users/${uid}/rotate-credentials`, { expected_version: version });
}
export function getUserSubscriptionLinksApi(uid: string, signal?: AbortSignal) {
  return requestClient.get<{
    formats: SubscriptionFormat[];
    links_expires_at: string | null;
    public_url_configured: boolean;
  }>(`/plans/users/${uid}/subscription/links`, undefined, { signal });
}
export function resetUserSubscriptionLinkApi(uid: string) {
  return requestClient.post(`/plans/users/${uid}/subscription/reset-link`);
}
export function renewUserSubscriptionLinkApi(uid: string) {
  return requestClient.post(`/plans/users/${uid}/subscription/renew-link`);
}
