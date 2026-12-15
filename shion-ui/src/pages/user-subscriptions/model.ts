import type { Tint } from '@/constants/tint';
import { type ProxyPlan, type ProxyUser, type UserPlan, usageFor } from '@/services/plans/model';

const DAY = 86_400_000;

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

/** 计费用量合计：任一入站不限即合计不限（limit 0）；任一入站未及时上报则合计不可用。 */
export type UsageTotal = { available: boolean; billed: number; limit: number; ratio: number | null; count: number };

export type SubscriberRow = {
  id: string;
  user: ProxyUser;
  assignment: UserPlan | undefined;
  plan: ProxyPlan | undefined;
  status: SubscriberStatus;
  expiresAt: string | null;
  usage: UsageTotal;
};

export function subscriberRow(
  user: ProxyUser,
  assignment: UserPlan | undefined,
  plan: ProxyPlan | undefined,
  now = Date.now(),
): SubscriberRow {
  let status: SubscriberStatus;
  if (!user.enabled) status = 'disabled';
  else if (!assignment) status = 'unassigned';
  else if (!assignment.enabled) status = 'paused';
  else if (Date.parse(assignment.starts_at) > now) status = 'pending';
  else if (Date.parse(assignment.expires_at) <= now) status = 'expired';
  else status = Date.parse(assignment.expires_at) - now <= 7 * DAY ? 'expiring' : 'active';
  const readings = assignment && plan ? plan.inbounds.map((rule) => usageFor(user, assignment, plan, rule, now)) : [];
  const billed = readings.reduce((sum, item) => sum + item.billed, 0);
  const limit = readings.some((item) => item.limit === 0) ? 0 : readings.reduce((sum, item) => sum + item.limit, 0);
  const available = readings.length > 0 && readings.every((item) => item.available);

  return {
    id: user.id,
    user,
    assignment,
    plan,
    status,
    expiresAt: assignment?.expires_at ?? null,
    usage: { available, billed, limit, ratio: available && limit ? billed / limit : null, count: readings.length },
  };
}
