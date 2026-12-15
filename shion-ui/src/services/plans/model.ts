import type { Dto } from '@/apis/dto';
import type { Tint } from '@/constants/tint';
import { formatGiB } from '@/utils/format';

/**
 * 套餐接口的数据模型。
 * 入站引用服务器页的 Xray 入站（`${serverId}:${inboundId}`），服务端持久化。
 */
export type IPFilter = { mode: 'allow' | 'deny' | 'off'; entries: string[] };

export const disabledFilter: IPFilter = { mode: 'off', entries: [] };

/** 提交前去掉编辑名单时留下的空行。 */
export function cleanFilter(filter: IPFilter): IPFilter {
  if (filter.mode === 'off') return disabledFilter;
  return { ...filter, entries: filter.entries.map((entry) => entry.trim()).filter(Boolean) };
}

/** 与后端一致的来源 IP 校验；单条地址格式由后端按行报告。 */
export function sourceIPError(limit: number, filter: IPFilter) {
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000000) return '历史 IP 上限需为 0–1000000 的整数。';
  const { entries } = cleanFilter(filter);
  if (entries.length > 256) return '来源名单最多 256 条。';
  if (filter.mode === 'allow' && !entries.length) return '白名单至少需要一个地址。';
  return null;
}

export type RelayForwardRef = {
  client_id: string;
  forward_id: string;
};

export type RelayForwardOption = RelayForwardRef & {
  target_key: string;
  client_name: string;
  remark: string;
  host: string;
  port: number;
  network: 'tcp' | 'udp' | 'tcp,udp';
  online: boolean;
  published: boolean;
};

// Decimal API fields are normalized to numbers for editing and display.
export type PlanLimits = {
  traffic_limit_gb: number;
  speed_limit_mbps: number;
  connection_limit: number;
  ip_limit: number;
  ip_filter: IPFilter;
  multiplier: number;
  traffic_direction: 'upload' | 'download' | 'total';
};
export const defaultLimits: PlanLimits = {
  traffic_limit_gb: 0,
  speed_limit_mbps: 0,
  connection_limit: 0,
  ip_limit: 0,
  ip_filter: disabledFilter,
  multiplier: 1,
  traffic_direction: 'total',
};
export type LimitOverrides = { [K in keyof PlanLimits]: PlanLimits[K] | null };
export type PlanInbound = LimitOverrides & { key: string; relay_forwards?: RelayForwardRef[] };
export const directionLabels = { total: '上传 + 下载', upload: '仅上传', download: '仅下载' };
export function billingLabel(limits: PlanLimits) {
  return `${directionLabels[limits.traffic_direction]} ×${limits.multiplier}`;
}

export function resolveLimits(plan: PlanLimits, rule: LimitOverrides, override?: LimitOverrides): PlanLimits {
  return {
    traffic_limit_gb: override?.traffic_limit_gb ?? rule.traffic_limit_gb ?? plan.traffic_limit_gb,
    speed_limit_mbps: override?.speed_limit_mbps ?? rule.speed_limit_mbps ?? plan.speed_limit_mbps,
    connection_limit: override?.connection_limit ?? rule.connection_limit ?? plan.connection_limit,
    ip_limit: override?.ip_limit ?? rule.ip_limit ?? plan.ip_limit,
    ip_filter: override?.ip_filter ?? rule.ip_filter ?? plan.ip_filter,
    multiplier: override?.multiplier ?? rule.multiplier ?? plan.multiplier,
    traffic_direction: override?.traffic_direction ?? rule.traffic_direction ?? plan.traffic_direction,
  };
}

export function limitSource(key: keyof PlanLimits, rule: LimitOverrides, override?: LimitOverrides) {
  if (override?.[key] != null) return '个人覆盖';
  return rule[key] != null ? '入站规则' : '套餐默认';
}

export function limitRange(values: number[], unit: string, unlimited: string) {
  const finite = values.filter((value) => value > 0);
  if (!finite.length) return unlimited;
  const low = Math.min(...finite),
    high = Math.max(...finite);
  const range = low === high ? String(low) : `${low}–${high}`;
  return `${range} ${unit}${finite.length < values.length ? ' · 部分不限' : ''}`;
}

export type ProxyPlan = PlanLimits & {
  id: string;
  name: string;
  description: string;
  group_name: string;
  is_favorite: boolean;
  cycle_days: number;
  is_reset: boolean;
  reset_day: number;
  inbounds: PlanInbound[];
  created_at: string;
  updated_at: string;
};

export type PlanPayload = Omit<ProxyPlan, 'id' | 'created_at' | 'updated_at'>;

export type ProxyUser = Dto<'UserView'>;

export type UsageSnapshot = {
  fresh: boolean;
  uplink: number;
  downlink: number;
  billed_bytes: number;
  connections: number;
  state: string;
  period_start: string | null;
  next_reset: string | null;
  reset_sequence: string;
  reported_at: string;
};

export type UserPlan = {
  limit_overrides?: Record<string, LimitOverrides>;
  usage?: Record<string, UsageSnapshot>;
  id: string;
  user_id: string;
  plan_id: string;
  enabled: boolean;
  starts_at: string;
  expires_at: string;
  is_reset: boolean;
  reset_day: number;
  updated_at: string;
};

export type UserPlanPayload = Pick<
  UserPlan,
  'plan_id' | 'starts_at' | 'expires_at' | 'is_reset' | 'reset_day' | 'limit_overrides'
> & {
  /** 编辑时为表单读取的 updated_at，用于拒绝旧表单覆盖；新建时省略。 */
  expected_updated_at?: string;
};

export type UsageState = 'active' | 'pending' | 'expired' | 'exhausted' | 'disabled' | 'unknown';

export type InboundUsage = {
  available: boolean;
  rule: PlanInbound & PlanLimits;
  source: Record<keyof PlanLimits, string>;
  up: number;
  down: number;
  billed: number;
  /** 0 表示不限 */
  limit: number;
  ratio: number | null;
  connections: number;
  since: number;
  nextReset: number | null;
  state: UsageState;
};

export function limitFacts({ rule, source }: InboundUsage, { showSource = true } = {}) {
  const filter = rule.ip_filter;
  const filterText =
    filter.mode === 'off'
      ? '关闭'
      : `${filter.mode === 'allow' ? '白名单' : '黑名单'} · ${filter.entries.join('、') || '无条目'}`;
  const fields: [keyof PlanLimits, string, string][] = [
    ['traffic_limit_gb', '流量额度', limitLabel(rule.traffic_limit_gb)],
    ['speed_limit_mbps', '限速', rule.speed_limit_mbps ? `${rule.speed_limit_mbps} Mbps` : '不限'],
    ['connection_limit', '连接上限', String(rule.connection_limit || '不限')],
    ['ip_limit', '历史 IP 上限', String(rule.ip_limit || '不限')],
    ['traffic_direction', '统计方向', directionLabels[rule.traffic_direction]],
    ['multiplier', '计费倍率', `×${rule.multiplier}`],
    ['ip_filter', '来源名单', filterText],
  ];
  return fields.map(([key, label, value]) => ({ key, label: showSource ? `${label} · ${source[key]}` : label, value }));
}

export type AssignmentState = 'pending' | 'active' | 'expired';

export function assignmentState(
  assignment: Pick<UserPlan, 'starts_at' | 'expires_at'>,
  now = Date.now(),
): AssignmentState {
  if (Date.parse(assignment.starts_at) > now) return 'pending';
  if (Date.parse(assignment.expires_at) <= now) return 'expired';
  return 'active';
}

export function isPlanDecimal(value: number, maximum: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= maximum && /^\d+(?:\.\d{1,2})?$/.test(String(value));
}

/** datetime-local 值（本地时区）。 */
export function localDateTime(value: string | number | Date) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 按用户与入站读取主控账本。 */
export function usageFor(
  user: Pick<ProxyUser, 'enabled'>,
  assignment: Pick<UserPlan, 'enabled' | 'starts_at' | 'expires_at' | 'usage' | 'limit_overrides'>,
  plan: PlanLimits,
  rule: PlanInbound,
  now = Date.now(),
): InboundUsage {
  const override = assignment.limit_overrides?.[rule.key];
  const effective = { ...rule, ...resolveLimits(plan, rule, override) };
  const status = assignmentState(assignment, now);
  const sample = assignment.usage?.[rule.key];
  const available = Boolean(sample?.reported_at && sample.fresh && typeof sample.billed_bytes === 'number');
  const billed = (sample?.billed_bytes ?? 0) / 1024 ** 3;
  const limit = effective.traffic_limit_gb;
  return {
    rule: effective,
    source: Object.fromEntries(
      (Object.keys(defaultLimits) as (keyof PlanLimits)[]).map((key) => [key, limitSource(key, rule, override)]),
    ) as InboundUsage['source'],
    available,
    up: (sample?.uplink ?? 0) / 1024 ** 3,
    down: (sample?.downlink ?? 0) / 1024 ** 3,
    billed,
    limit,
    ratio: available && limit > 0 ? Math.min(1, billed / limit) : null,
    connections: sample?.connections ?? 0,
    since: sample?.period_start ? Date.parse(sample.period_start) : Date.parse(assignment.starts_at),
    nextReset: sample?.next_reset && Date.parse(sample.next_reset) > 0 ? Date.parse(sample.next_reset) : null,
    state:
      !user.enabled || !assignment.enabled
        ? 'disabled'
        : status !== 'active'
          ? status
          : !available || sample?.state === 'storage_error' || sample?.state === 'revoked'
            ? 'unknown'
            : limit > 0 && billed >= limit
              ? 'exhausted'
              : 'active',
  };
}

export const DAY = 86_400_000;

export const isInt = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;

/** 只接受数字输入，其余字符直接忽略。 */
export const digitsOnly = (raw: string) => /^\d*$/.test(raw);

export const stateMeta: Record<AssignmentState, { label: string; tint: Tint | null; hollow?: boolean }> = {
  active: { label: '有效', tint: 'teal' },
  pending: { label: '未开始', tint: null, hollow: true },
  expired: { label: '已到期', tint: 'rose' },
};

export function daysUntil(value: string, now = Date.now()) {
  return Math.ceil((Date.parse(value) - now) / DAY);
}

export const limitLabel = (gb: number) => (gb === 0 ? '不限' : formatGiB(gb));

export const usageStateMeta: Record<UsageState, { label: string; tint: Tint | null; hollow?: boolean }> = {
  unknown: { label: '待确认用量', tint: null, hollow: true },
  active: { label: '可用', tint: 'teal' },
  pending: { label: '未开始', tint: null, hollow: true },
  expired: { label: '已到期', tint: 'rose' },
  exhausted: { label: '额度耗尽', tint: 'amber' },
  disabled: { label: '已停用', tint: null, hollow: true },
};

export type PlanActions = {
  savePlan: (id: string | null, payload: PlanPayload, expectedUpdatedAt?: string) => Promise<string>;
  patchPlan: (id: string, patch: Partial<PlanPayload>, expectedUpdatedAt: string) => Promise<void>;
  removePlan: (id: string) => Promise<void>;
  assign: (userId: string, payload: UserPlanPayload, assignmentId?: string) => Promise<void>;
  renew: (id: string, days: number) => Promise<void>;
  resetUsage: (id: string, key: string) => Promise<void>;
};
