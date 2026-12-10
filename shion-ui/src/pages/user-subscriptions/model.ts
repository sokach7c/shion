import type { DirectBinding } from '@/apis/plans';
import type { Tint } from '@/constants/tint';
import { type ProxyPlan, type ProxyUser, type UserPlan, usageFor } from '@/services/plans/model';

const DAY = 86_400_000;
const GIB = 1024 ** 3;

/** 用户订阅总体状态：按账号 → 授权有无 → 暂停 → 有效 / 将到期 → 未开始 → 已到期的顺序取第一项。 */
export type SubscriberStatus = 'active' | 'expiring' | 'pending' | 'paused' | 'expired' | 'unassigned' | 'disabled';

export const subscriberStatusMeta: Record<SubscriberStatus, { label: string; tint: Tint | null; hollow?: boolean }> = {
  active: { label: '生效中', tint: 'teal' },
  expiring: { label: '7 天内到期', tint: 'amber' },
  pending: { label: '未开始', tint: 'sky', hollow: true },
  paused: { label: '已暂停', tint: null, hollow: true },
  expired: { label: '已到期', tint: 'rose' },
  unassigned: { label: '未授权', tint: null, hollow: true },
  disabled: { label: '账号停用', tint: null, hollow: true },
};

export type GrantSource = 'plan' | 'direct' | 'both' | 'none';
export const grantSourceLabels: Record<GrantSource, string> = {
  plan: '仅套餐',
  direct: '仅直绑',
  both: '套餐 + 直绑',
  none: '无授权',
};

/** 计费用量合计：任一入站不限即合计不限（limit 0）；任一入站未及时上报则合计不可用。 */
export type UsageTotal = { available: boolean; billed: number; limit: number; ratio: number | null; count: number };

export type SubscriberRow = {
  id: string;
  user: ProxyUser;
  assignment: UserPlan | undefined;
  plan: ProxyPlan | undefined;
  bindings: DirectBinding[];
  status: SubscriberStatus;
  source: GrantSource;
  /** 最近一个仍有效授权的到期时间；没有有效授权时取最晚到期时间。 */
  expiresAt: string | null;
  usage: UsageTotal;
  credentialVersion: number | undefined;
};

/** 直绑入站的计费读数，口径与套餐入站一致：30 秒内的真实上报且重置已确认才视为可用。 */
export function directUsage(binding: DirectBinding, now = Date.now()) {
  const sample = binding.usage;
  const available = Boolean(
    sample?.reported_at &&
    now - Date.parse(sample.reported_at) <= 30000 &&
    typeof sample.billed_bytes === 'number' &&
    (sample.reset_sequence === undefined ||
      sample.requested_reset_sequence === undefined ||
      BigInt(sample.reset_sequence) >= BigInt(sample.requested_reset_sequence)),
  );
  const billed = (sample?.billed_bytes ?? 0) / GIB;
  const limit = binding.traffic_limit_gb;
  return {
    available,
    billed,
    limit,
    up: (sample?.uplink ?? 0) / GIB,
    down: (sample?.downlink ?? 0) / GIB,
    connections: sample?.connections ?? 0,
    ratio: available && limit > 0 ? Math.min(1, billed / limit) : null,
    nextReset: sample?.next_reset && Date.parse(sample.next_reset) > 0 ? Date.parse(sample.next_reset) : null,
  };
}

type Period = { enabled: boolean; starts_at: string; expires_at: string };
const periodState = (period: Period, now: number) =>
  Date.parse(period.starts_at) > now ? 'pending' : Date.parse(period.expires_at) <= now ? 'expired' : 'active';

export function subscriberRow(
  user: ProxyUser,
  assignment: UserPlan | undefined,
  plan: ProxyPlan | undefined,
  bindings: DirectBinding[],
  credentialVersion: number | undefined,
  now = Date.now(),
): SubscriberRow {
  const periods: Period[] = [...(assignment ? [assignment] : []), ...bindings];
  const enabled = periods.filter((period) => period.enabled);
  const active = enabled.filter((period) => periodState(period, now) === 'active');
  let status: SubscriberStatus;
  if (!user.enabled) status = 'disabled';
  else if (!periods.length) status = 'unassigned';
  else if (!enabled.length) status = 'paused';
  else if (active.length)
    status = active.some((period) => Date.parse(period.expires_at) - now > 7 * DAY) ? 'active' : 'expiring';
  else if (enabled.some((period) => periodState(period, now) === 'pending')) status = 'pending';
  else status = 'expired';

  const expiries = (active.length ? active : periods).map((period) => period.expires_at).sort();
  const expiresAt = active.length ? (expiries[0] ?? null) : (expiries.at(-1) ?? null);

  const readings = [
    ...(assignment && plan ? plan.inbounds.map((rule) => usageFor(user, assignment, plan, rule, now)) : []),
    ...bindings.map((binding) => directUsage(binding, now)),
  ];
  const billed = readings.reduce((sum, item) => sum + item.billed, 0);
  const limit = readings.some((item) => item.limit === 0) ? 0 : readings.reduce((sum, item) => sum + item.limit, 0);
  const available = readings.length > 0 && readings.every((item) => item.available);

  return {
    id: user.id,
    user,
    assignment,
    plan,
    bindings,
    status,
    source: assignment ? (bindings.length ? 'both' : 'plan') : bindings.length ? 'direct' : 'none',
    expiresAt,
    usage: { available, billed, limit, ratio: available && limit ? billed / limit : null, count: readings.length },
    credentialVersion,
  };
}
