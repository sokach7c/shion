import type { Tint } from '@/constants/tint';
import type { AlertEvent, MetricCatalog, Rule } from '@/services/alerts/model';

export const blankRule: Rule = {
  id: '',
  created_at: '',
  updated_at: '',
  name: '',
  revision: null,
  enabled: false,
  metric: 'cpu.usage',
  client_ids: [],
  operator: 'gt',
  threshold: '80',
  duration: 180,
  recovery: 60,
  notification_templates: null,
};

/** Durations accepted by the backend (seconds). */
export const durationOptions = [0, 60, 180, 300, 600].map((n) => ({
  value: String(n),
  label: n ? `${n / 60} 分钟` : '立即',
}));

export const MAX_RULE_CLIENTS = 100;

/** Metric name without the unit suffix in parentheses. */
export const metricName = (catalog: MetricCatalog | undefined, metric: string) =>
  (catalog?.[metric] ?? metric).replace(/（[^）]*）$/, '');

/** Unit for a metric: `%` for usage, otherwise the suffix in the catalog label. */
export function metricUnit(catalog: MetricCatalog | undefined, metric: string) {
  if (metric.endsWith('.usage')) return '%';
  return catalog?.[metric]?.match(/（([^）]*)）$/)?.[1] ?? '';
}

const durationText = (seconds: number) => (seconds ? `持续 ${seconds / 60} 分钟` : '立即');

const operatorSymbols: Record<Rule['operator'], string> = { gt: '>', gte: '≥', lt: '<', lte: '≤' };

export function thresholdText(
  catalog: MetricCatalog | undefined,
  rule: Pick<Rule, 'metric' | 'operator' | 'threshold'>,
) {
  if (rule.metric === 'offline') return '离线';
  const unit = metricUnit(catalog, rule.metric);
  return `${operatorSymbols[rule.operator]} ${rule.threshold}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

/** Human condition, e.g. "CPU 使用率 > 80% 持续 3 分钟". */
export function conditionText(
  catalog: MetricCatalog | undefined,
  rule: Pick<Rule, 'metric' | 'operator' | 'threshold' | 'duration'>,
) {
  if (rule.metric === 'offline') return `客户端离线 ${durationText(rule.duration)}`;
  return `${metricName(catalog, rule.metric)} ${thresholdText(catalog, rule)} ${durationText(rule.duration)}`;
}

/** 告警记录的条件快照（`gt 80; 180s`）拆为阈值与持续时间；无法解析时原样返回。 */
export function eventCondition(catalog: MetricCatalog | undefined, event: Pick<AlertEvent, 'metric' | 'condition'>) {
  const match = /^(gte?|lte?) (\S+); (\d+)s$/.exec(event.condition.trim());
  if (!match) return { threshold: event.condition, duration: '' };
  const seconds = Number(match[3]);
  return {
    threshold: thresholdText(catalog, {
      metric: event.metric,
      operator: match[1] as Rule['operator'],
      threshold: match[2],
    }),
    duration: durationText(seconds),
  };
}

/** 告警维度（JSON 标签）显示为值列表，如 `/ · eth0`；无标签时为空。 */
export function dimensionText(dimension: string) {
  try {
    const tags: unknown = JSON.parse(dimension || '{}');
    if (tags && typeof tags === 'object')
      return Object.values(tags as Record<string, unknown>)
        .map(String)
        .join(' · ');
  } catch {
    /* 非 JSON 时原样显示 */
  }
  return dimension === '{}' ? '' : dimension;
}

export const evaluationMeta: Record<string, { label: string; tint: Tint | null; hollow?: boolean; pulse?: boolean }> = {
  active: { label: '评估中', tint: 'teal' },
  pending: { label: '等待评估', tint: null, hollow: true },
  unknown: { label: '无有效数据', tint: 'amber' },
  paused: { label: '已暂停', tint: null, hollow: true },
  disabled: { label: '已停用', tint: null, hollow: true },
};

export const eventStatusMeta: Record<
  string,
  { label: string; tint: Tint | null; pulse?: boolean; hollow?: boolean; hint?: string }
> = {
  firing: { label: '告警中', tint: 'rose', pulse: true },
  recovered: { label: '已恢复', tint: 'teal' },
  closed: { label: '已关闭', tint: null, hollow: true, hint: '规则条件变更、停用或节点删除时关闭' },
};

/** Request body for create / update: strips read-only fields. */
export function ruleBody(rule: Rule) {
  const { id: _id, created_at: _c, updated_at: _u, active_count: _a, evaluation_status: _e, ...body } = rule;
  return body;
}
