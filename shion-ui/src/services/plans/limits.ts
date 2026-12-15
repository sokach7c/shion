import {
  cleanFilter,
  type IPFilter,
  isInt,
  isPlanDecimal,
  type LimitOverrides,
  sourceIPError,
} from '@/services/plans/model';

type LimitKey = 'traffic_limit_gb' | 'speed_limit_mbps' | 'connection_limit' | 'ip_limit' | 'multiplier';
/** 个人覆盖的编辑态：数值保留输入文本（如「1.」），空串表示继承套餐；名单 null 表示继承。 */
export type OverrideDraft = Record<LimitKey, string> & {
  traffic_direction: LimitOverrides['traffic_direction'];
  ip_filter: IPFilter | null;
};

/** 与「管理入站」的用量限制同一组字段、同一顺序。 */
export const limitFields: { key: LimitKey; label: string; unit: string; decimal: boolean; max: number }[] = [
  { key: 'traffic_limit_gb', label: '流量额度', unit: 'GiB', decimal: true, max: 8388607 },
  { key: 'speed_limit_mbps', label: '限速', unit: 'Mbps', decimal: true, max: 1000000 },
  { key: 'connection_limit', label: '连接数上限', unit: '个', decimal: false, max: 1000000 },
  { key: 'ip_limit', label: '历史 IP 上限', unit: '个', decimal: false, max: 1000000 },
  { key: 'multiplier', label: '计费倍率', unit: '×', decimal: true, max: 10000 },
];

export const limitPattern = { decimal: /^\d*(?:\.\d{0,2})?$/, integer: /^\d*$/ };

export const inheritDraft: OverrideDraft = {
  traffic_limit_gb: '',
  speed_limit_mbps: '',
  connection_limit: '',
  ip_limit: '',
  ip_filter: null,
  multiplier: '',
  traffic_direction: null,
};

export function limitsDraft(limits: LimitOverrides): OverrideDraft {
  const text = (value: number | null) => (value == null ? '' : String(value));
  return {
    traffic_limit_gb: text(limits.traffic_limit_gb),
    speed_limit_mbps: text(limits.speed_limit_mbps),
    connection_limit: text(limits.connection_limit),
    ip_limit: text(limits.ip_limit),
    multiplier: text(limits.multiplier),
    traffic_direction: limits.traffic_direction,
    ip_filter: limits.ip_filter,
  };
}

export function draftsFrom(overrides?: Record<string, LimitOverrides>): Record<string, OverrideDraft> {
  return Object.fromEntries(Object.entries(overrides ?? {}).map(([key, limits]) => [key, limitsDraft(limits)]));
}

export function fieldInvalid(field: (typeof limitFields)[number], text: string) {
  if (text === '') return false;
  const value = Number(text);
  if (field.key === 'multiplier' && value < 0.01) return true;
  return field.decimal ? !isPlanDecimal(value, field.max) : !isInt(value, 0, field.max);
}

export function draftError(draft: OverrideDraft) {
  const field = limitFields.find((item) => fieldInvalid(item, draft[item.key]));
  if (field?.key === 'multiplier') return '计费倍率需为 0.01–10000，最多两位小数。';
  if (field)
    return field.decimal
      ? `${field.label}需为 0–${field.max} ${field.unit}，最多两位小数。`
      : `${field.label}需为 0–${field.max} 的整数。`;
  return draft.ip_filter ? sourceIPError(0, draft.ip_filter) : null;
}

export const overrideCount = (draft: OverrideDraft | undefined) =>
  draft
    ? limitFields.filter((field) => draft[field.key] !== '').length +
      (draft.ip_filter ? 1 : 0) +
      (draft.traffic_direction ? 1 : 0)
    : 0;

export function toOverrides(draft: OverrideDraft): LimitOverrides {
  const value = (text: string) => (text === '' ? null : Number(text));
  return {
    traffic_limit_gb: value(draft.traffic_limit_gb),
    speed_limit_mbps: value(draft.speed_limit_mbps),
    connection_limit: value(draft.connection_limit),
    ip_limit: value(draft.ip_limit),
    multiplier: value(draft.multiplier),
    traffic_direction: draft.traffic_direction,
    ip_filter: draft.ip_filter ? cleanFilter(draft.ip_filter) : null,
  };
}
