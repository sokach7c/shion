import type {
  MetricHistory,
  MetricPoint,
  MonitoringRange,
  MonitoringWindow,
  NetworkTotals,
  XrayTotals,
} from '@/apis/monitoring';
import type { ChartRow } from '@/components/charts/charts';
import { type HistoryColumn, type HistoryMeasure, historyValue, metricRows } from '@/services/monitoring/model';

export const MAX_MONITORING_RANGE_MS = 365 * 86_400_000;

export const ranges = [
  { value: '1h', label: '1 小时', fullLabel: '近 1 小时', ms: 3_600_000 },
  { value: '6h', label: '6 小时', fullLabel: '近 6 小时', ms: 6 * 3_600_000 },
  { value: '24h', label: '24 小时', fullLabel: '近 24 小时', ms: 86_400_000 },
  { value: '3d', label: '3 天', fullLabel: '近 3 天', ms: 3 * 86_400_000 },
  { value: '7d', label: '7 天', fullLabel: '近 7 天', ms: 7 * 86_400_000 },
  { value: '30d', label: '30 天', fullLabel: '近 30 天', ms: 30 * 86_400_000 },
] as const;

export const rangeLabel = (range: MonitoringRange) => ranges.find((item) => item.value === range)?.label ?? range;

const pad2 = (value: number) => String(value).padStart(2, '0');

function formatCompactRange(startIso: string, endIso: string) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '自定义时间段';
  const nowYear = new Date().getFullYear();
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  const withYear = start.getFullYear() !== nowYear || end.getFullYear() !== nowYear;
  const datePart = (d: Date) =>
    `${withYear ? `${d.getFullYear()}-` : ''}${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const timePart = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (sameDay) return `${datePart(start)} ${timePart(start)} ~ ${timePart(end)}`;
  return `${datePart(start)} ${timePart(start)} ~ ${datePart(end)} ${timePart(end)}`;
}

/** 面向标题 / 按钮 / 说明的完整时间范围文案（预设带「近」，自定义展示起止时间）。 */
export function windowLabel(window: MonitoringWindow) {
  if (window.kind === 'preset') return ranges.find((item) => item.value === window.range)?.fullLabel ?? window.range;
  return formatCompactRange(window.start, window.end);
}

/** 估算窗口跨度（毫秒），用于决定横轴刻度格式。 */
function windowSpanMs(window: MonitoringWindow) {
  if (window.kind === 'preset') return ranges.find((item) => item.value === window.range)?.ms ?? 86_400_000;
  const span = Date.parse(window.end) - Date.parse(window.start);
  return Number.isFinite(span) && span > 0 ? span : 86_400_000;
}

/** 解析 URL 参数中的时间窗口；非法或超出允许跨度时回退到默认预设。 */
export function parseWindowParams(params: URLSearchParams, fallback: MonitoringRange = '1h'): MonitoringWindow {
  const start = params.get('start');
  const end = params.get('end');
  if (start && end) {
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (
      Number.isFinite(startMs) &&
      Number.isFinite(endMs) &&
      endMs > startMs &&
      endMs - startMs <= MAX_MONITORING_RANGE_MS
    ) {
      return { kind: 'custom', start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
    }
  }
  const preset = ranges.find((item) => item.value === params.get('range'))?.value ?? fallback;
  return { kind: 'preset', range: preset };
}

/* ---------------------------------------------------------------- formatting */

export const percent = (value: number) => `${value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`;
export const millis = (value: number) => `${value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })} ms`;
/** 字符串数值转数字；null / 非数字为 null（未知）。 */
export const num = (value: string | null | undefined) =>
  value == null || !Number.isFinite(Number(value)) ? null : Number(value);

/** 字节计数先按整数求和再换算显示单位，不以浮点累加计数。 */
export function sumBytes(values: (string | null | undefined)[]): string | null {
  const known = values.filter((value): value is string => value != null);
  return known.length ? known.reduce((total, value) => total + BigInt(value.split('.')[0]), 0n).toString() : null;
}

/* ---------------------------------------------------------------- history rows */

/** 一条曲线：匹配一个或多个序列；多个序列时按桶求和，任一序列在该桶缺失或无效则整桶未知。 */
export type MetricColumn = HistoryColumn;

export const byName =
  (name: string, tags: Record<string, string> = {}) =>
  (point: Pick<MetricPoint, 'name' | 'tags'>) =>
    point.name === name && Object.entries(tags).every(([key, value]) => point.tags[key] === value);

/** 图表数据窗口粒度的中文文案（如「每 5 分钟」「每 30 分钟」「每 4 小时」）。 */
export function resolutionLabel(ms: number | undefined): string {
  if (!ms || ms <= 0) return '';
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) return `每 ${ms / 86_400_000} 天`;
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `每 ${ms / 3_600_000} 小时`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `每 ${ms / 60_000} 分钟`;
  return `每 ${Math.round(ms / 1000)} 秒`;
}

function formatBucketWindow(t: number, resolutionMs?: number) {
  const start = new Date(t);
  const md = `${pad2(start.getMonth() + 1)}/${pad2(start.getDate())}`;
  const hm = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
  if (!resolutionMs || resolutionMs <= 0) return `${md} ${hm}`;
  const end = new Date(t + resolutionMs);
  const endMd = `${pad2(end.getMonth() + 1)}/${pad2(end.getDate())}`;
  const endHm = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  return sameDay ? `${md} ${hm} ~ ${endHm}` : `${md} ${hm} ~ ${endMd} ${endHm}`;
}

function timeLabel(t: number, window: MonitoringWindow) {
  const date = new Date(t);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (windowSpanMs(window) > 86_400_000) return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${hm}`;
  return hm;
}

/** 业务页面只装饰时间标签，聚合口径与其他监控图表共用。 */
export function historyRows(
  history: MetricHistory | undefined,
  window: MonitoringWindow,
  columns: MetricColumn[],
  field: HistoryMeasure = 'avg',
): ChartRow[] {
  const step = history?.resolution_ms;
  return metricRows(history, columns, field).map(({ t, values, notes }) => ({
    t,
    ...values,
    label: timeLabel(t, window),
    full: [formatBucketWindow(t, step), ...notes].join(' · '),
  }));
}

/**
 * 多份历史合到同一时间轴：各条曲线以时间戳取值，任一份历史缺少该桶时该曲线在此处留空。
 * 用于把入站合计与多个用户的历史画在同一张图上。
 */
export function mergeRows(
  window: MonitoringWindow,
  lines: { key: string; values: Map<number, number | null> }[],
  resolutionMs?: number,
): ChartRow[] {
  const axis = [...new Set(lines.flatMap((line) => [...line.values.keys()]))].sort((a, b) => a - b);
  return axis.map((t) => ({
    t,
    ...Object.fromEntries(lines.map((line) => [line.key, line.values.get(t) ?? null])),
    label: timeLabel(t, window),
    full: formatBucketWindow(t, resolutionMs),
  }));
}

/** 一份历史按桶取一列的值（多序列按桶求和，规则同 historyRows）。 */
export function columnValues(history: MetricHistory | undefined, column: MetricColumn, field: HistoryMeasure) {
  return new Map(metricRows(history, [column], field).map(({ t, values }) => [t, values[column.key] ?? null]));
}

/** 某组序列在区间内的观测合计（字节，十进制字符串）；未观测为 null。 */
export function totalOf(history: MetricHistory | undefined, match: (point: MetricPoint) => boolean) {
  return sumBytes(
    history?.items.filter((point) => match(point) && historyValue(point, 'sum') !== null).map((point) => point.sum) ??
      [],
  );
}

/* ---------------------------------------------------------------- traffic pairs */

/** 统一为下行 / 上行：网卡接收为下行，Xray 下载为下行。 */
export type TrafficPair = { down: string | null; up: string | null; incomplete: boolean };
export const networkPair = (value: NetworkTotals | null): TrafficPair =>
  value ? { down: value.rx, up: value.tx, incomplete: value.incomplete } : { down: null, up: null, incomplete: true };
export const xrayPair = (value: XrayTotals | null): TrafficPair =>
  value
    ? { down: value.downlink, up: value.uplink, incomplete: value.incomplete }
    : { down: null, up: null, incomplete: true };
export const pairTotal = (pair: TrafficPair) =>
  pair.down === null || pair.up === null ? null : sumBytes([pair.down, pair.up]);
