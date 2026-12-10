import type { MetricHistory, MetricPoint } from '@/apis/monitoring';

export type HistoryColumn = { key: string; match: (point: Pick<MetricPoint, 'name' | 'tags'>) => boolean };
export type HistoryMeasure = 'avg' | 'sum' | 'observed_rate';

/** Gauges have sample counts, not interval coverage. Delta rates use observed milliseconds. */
export function historyValue(point: MetricPoint, measure: HistoryMeasure) {
  if (Number(point.count) <= 0) return null;
  if (point.name.endsWith('.delta') && point.coverage_ms <= 0) return null;
  const raw = measure === 'observed_rate' ? point.sum : point[measure];
  if (raw == null || !Number.isFinite(Number(raw))) return null;
  if (measure === 'observed_rate')
    return point.name.endsWith('.delta') && point.coverage_ms > 0 ? (Number(raw) * 1000) / point.coverage_ms : null;
  return Number(raw);
}

/** Preserve the server window and every series; missing members never become zero. */
export function metricRows(
  history: MetricHistory | undefined,
  columns: HistoryColumn[],
  measure: HistoryMeasure = 'avg',
) {
  if (!history) return [];
  const start = Date.parse(history.start),
    end = Date.parse(history.end),
    step = history.resolution_ms;
  if (!Number.isFinite(start) || !Number.isFinite(end) || step <= 0) return [];
  const expected = columns.map(
    (column) =>
      new Set([
        ...history.items.filter(column.match).map((item) => item.series_id),
        ...history.availability
          .filter(
            (item) => column.match(item) && item.last_sample_at !== null && Date.parse(item.last_sample_at) >= start,
          )
          .map((item) => item.series_id),
      ]),
  );
  const buckets = new Map<number, MetricPoint[]>();
  for (const point of history.items) {
    const t = Date.parse(point.time);
    const values = buckets.get(t);
    if (values) values.push(point);
    else buckets.set(t, [point]);
  }
  const result: { t: number; values: Record<string, number | null>; notes: string[] }[] = [];
  for (let t = Math.floor(start / step) * step; t < end; t += step) {
    const points = buckets.get(t) ?? [];
    const notes = new Set<string>();
    const values: Record<string, number | null> = {};
    for (const [index, column] of columns.entries()) {
      const matched = points.filter(column.match);
      const samples = matched.map((point) => {
        if (point.quality === 'error') notes.add('存在采集失败');
        if (point.incomplete) notes.add('仅含已观测样本，覆盖不足');
        if (point.estimated) notes.add('跨时段按时间分配');
        if (point.provisional) notes.add('当前时段持续累计');
        return historyValue(point, measure);
      });
      const complete =
        matched.length > 0 &&
        new Set(matched.map((point) => point.series_id)).size === expected[index].size &&
        samples.every((value) => value !== null);
      values[column.key] = complete ? (samples as number[]).reduce((sum, value) => sum + value, 0) : null;
      if (!complete) notes.add('缺少有效采样');
    }
    result.push({ t, values, notes: [...notes] });
  }
  return result;
}

export function historyAvailabilityNote(history: Pick<MetricHistory, 'availability'> | undefined) {
  const reasons = new Set(history?.availability.map((item) => item.reason));
  return [
    reasons.has('retention_disabled') && '部分指标未保存历史',
    reasons.has('outside_retention') && '部分时段超出当前粒度的保留期限',
  ]
    .filter(Boolean)
    .join('；');
}

export function trafficColumns(prefix: 'xray.inbound' | 'xray.user_inbound'): HistoryColumn[] {
  return [
    { key: 'up', match: (point) => point.name === `${prefix}.uplink.delta` },
    { key: 'down', match: (point) => point.name === `${prefix}.downlink.delta` },
  ];
}

export const xrayMetricStatuses: Record<string, string> = {
  stopped: '内核已停止',
  statistics_disabled: '统计未开启，请修改并发布配置',
  ok: '采集中',
  pending: '待确认 / 待采样',
  disabled: '未开启采集',
  unavailable: '内核停止或统计未开启',
  stale: '数据过期',
  error: '采集异常',
  unsupported: 'Agent 不支持',
  unknown: '未知',
};
