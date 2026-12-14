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

export type TrafficMode = 'oneway' | 'twoway';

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

/** 套餐内单个入站的授权规则：额度、倍率与限速均按「每位用户 × 每个入站」独立计算。 */
export type PlanInbound = {
  traffic_direction?: 'upload' | 'download' | 'total';
  key: string;
  relay_forwards?: RelayForwardRef[];
  /** 0 表示不限，单位 GiB */
  traffic_limit_gb: number;
  /** 计费倍率 0.0001–10000 */
  multiplier: number;
  /** null 表示继承套餐 */
  traffic_mode: TrafficMode | null;
  /** 0 表示不限 */
  speed_limit_mbps: number;
  /** 0 表示不限 */
  ip_limit: number;
  ip_filter: IPFilter;
  connection_limit: number;
};

export type ProxyPlan = {
  id: string;
  name: string;
  description: string;
  group_name: string;
  is_favorite: boolean;
  cycle_days: number;
  is_reset: boolean;
  reset_day: number;
  traffic_mode: TrafficMode;
  inbounds: PlanInbound[];
  created_at: string;
  updated_at: string;
};

export type PlanPayload = Omit<ProxyPlan, 'id' | 'created_at' | 'updated_at'>;

export type ProxyUser = { id: string; username: string; uuid: string; enabled: boolean };

export type LimitOverrides = {
  traffic_limit_gb: number | null;
  speed_limit_mbps: number | null;
  ip_limit: number | null;
  ip_filter: IPFilter | null;
  connection_limit: number | null;
};

export type UsageSnapshot = {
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
  rule: PlanInbound;
  mode: TrafficMode;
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

export type AssignmentState = 'pending' | 'active' | 'expired';

export function assignmentState(
  assignment: Pick<UserPlan, 'starts_at' | 'expires_at'>,
  now = Date.now(),
): AssignmentState {
  if (Date.parse(assignment.starts_at) > now) return 'pending';
  if (Date.parse(assignment.expires_at) <= now) return 'expired';
  return 'active';
}

export function modeFactor(mode: TrafficMode) {
  return mode === 'twoway' ? 2 : 1;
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
  user: ProxyUser,
  assignment: Pick<UserPlan, 'enabled' | 'starts_at' | 'expires_at' | 'usage' | 'limit_overrides'>,
  plan: Pick<ProxyPlan, 'traffic_mode'>,
  rule: PlanInbound,
  now = Date.now(),
): InboundUsage {
  const override = assignment.limit_overrides?.[rule.key];
  rule = {
    ...rule,
    traffic_limit_gb: override?.traffic_limit_gb ?? rule.traffic_limit_gb,
    speed_limit_mbps: override?.speed_limit_mbps ?? rule.speed_limit_mbps,
    ip_limit: override?.ip_limit ?? rule.ip_limit,
    ip_filter: override?.ip_filter ?? rule.ip_filter,
    connection_limit: override?.connection_limit ?? rule.connection_limit,
  };
  const mode = rule.traffic_mode ?? plan.traffic_mode;
  const status = assignmentState(assignment, now);
  const sample = assignment.usage?.[rule.key];
  const available = Boolean(
    sample?.reported_at && now - Date.parse(sample.reported_at) <= 30000 && typeof sample.billed_bytes === 'number',
  );
  const billed = (sample?.billed_bytes ?? 0) / 1024 ** 3;
  const limit = rule.traffic_limit_gb;
  return {
    rule,
    mode,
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

export const modeLabel = (mode: TrafficMode) => (mode === 'twoway' ? '双向 ×2' : '单向 ×1');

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
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  renew: (id: string, days: number) => Promise<void>;
  unassign: (id: string) => Promise<void>;
  resetUsage: (id: string, key: string) => Promise<void>;
};
