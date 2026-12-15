import type { Dto } from '@/apis/dto';
import type {
  LimitOverrides,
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
const decimal = (value: number | null | undefined) => (value == null ? value : String(value));
const toDto = (limits: Partial<LimitOverrides>) => ({
  ...limits,
  traffic_limit_gb: decimal(limits.traffic_limit_gb),
  speed_limit_mbps: decimal(limits.speed_limit_mbps),
  multiplier: decimal(limits.multiplier),
});
function planToDto(payload: Partial<PlanPayload>) {
  return { ...toDto(payload), inbounds: payload.inbounds?.map(toDto) };
}
function fromDto<T extends LimitOverrides>(limits: T): T {
  const number = (value: number | null) => (value == null ? null : Number(value));
  return {
    ...limits,
    traffic_limit_gb: number(limits.traffic_limit_gb),
    speed_limit_mbps: number(limits.speed_limit_mbps),
    multiplier: number(limits.multiplier),
  };
}
export function planFromDto(plan: ProxyPlan) {
  return { ...fromDto(plan), inbounds: plan.inbounds.map(fromDto) };
}
export function assignmentFromDto(assignment: UserPlan) {
  return {
    ...assignment,
    limit_overrides: Object.fromEntries(
      Object.entries(assignment.limit_overrides ?? {}).map(([key, limits]) => [key, fromDto(limits)]),
    ),
    usage: Object.fromEntries(Object.entries(assignment.usage ?? {}).map(([key, usage]) => [key, usageFromDto(usage)])),
  };
}
function display(data: PlanData): PlanData {
  return {
    ...data,
    plans: data.plans.map(planFromDto),
    userPlans: data.userPlans.map(assignmentFromDto),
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
    ? requestClient.put<{ id: string }>(`/plans/${id}`, planToDto(payload))
    : requestClient.post<{ id: string }>('/plans', planToDto(payload));
}

export function updatePlanApi(id: string, payload: Partial<PlanPayload> & { expected_updated_at: string }) {
  return requestClient.patch(`/plans/${id}`, planToDto(payload));
}

export function deletePlanApi(id: string) {
  return requestClient.del(`/plans/${id}`);
}

export function assignUserPlanApi(userId: string, payload: UserPlanPayload, assignmentId?: string) {
  return requestClient.put(`/plans/users/${userId}${assignmentId ? `/${assignmentId}` : ''}`, {
    ...payload,
    limit_overrides:
      payload.limit_overrides &&
      Object.fromEntries(Object.entries(payload.limit_overrides).map(([key, limits]) => [key, toDto(limits)])),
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
