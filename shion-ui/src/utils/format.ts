const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Full local date and time, e.g. for tooltips. */
export function formatDateTime(value: string | number | Date | null | undefined) {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTime.format(date);
}

/** 相对时间：过去为“x 前”，将来为“x 后”。 */
export function relativeTime(value: string | null, now = Date.now()) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || !Number.isFinite(now)) return '—';
  const diff = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 10) return diff <= 0 ? '刚刚' : '即将';
  const text =
    abs < 60
      ? `${abs} 秒`
      : abs < 3600
        ? `${Math.round(abs / 60)} 分钟`
        : abs < 86_400
          ? `${Math.round(abs / 3600)} 小时`
          : abs < 86_400 * 30
            ? `${Math.round(abs / 86_400)} 天`
            : abs < 86_400 * 365
              ? `${Math.round(abs / (86_400 * 30))} 个月`
              : `${Math.round(abs / (86_400 * 365))} 年`;
  return diff < 0 ? `${text}前` : `${text}后`;
}

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;
const GIB = 1024 ** 3;

/**
 * Byte counts in binary units (KiB/MiB/GiB…), the single formatter for sizes and traffic.
 * Accepts the API's decimal strings; `null`/`undefined`/non-finite values render as `unknown`.
 */
export function formatBytes(value: number | string | null | undefined, unknown = '—'): string {
  if (value === null || value === undefined || value === '') return unknown;
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return unknown;
  let size = Math.abs(bytes);
  let unit = 0;
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${bytes < 0 ? '-' : ''}${size.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

/** Quantities already expressed in GiB (plan quotas, usage). */
export const formatGiB = (gib: number | null | undefined, unknown = '—') =>
  gib === null || gib === undefined ? unknown : formatBytes(gib * GIB, unknown);

/** Byte throughput per second. */
export const formatByteRate = (bytesPerSecond: number | null | undefined) =>
  bytesPerSecond === null || bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond)
    ? '—'
    : `${formatBytes(bytesPerSecond)}/s`;

/** Network bit rate given in Mbps. */
export function formatBitRate(mbps: number | null | undefined): string {
  if (mbps === null || mbps === undefined || !Number.isFinite(mbps)) return '—';
  return mbps >= 1000 ? `${(mbps / 1000).toFixed(2)} Gbps` : `${mbps.toFixed(2)} Mbps`;
}

/** Local calendar date; options are reserved for compact chart labels. */
export function formatDate(
  value: string | number | Date | null | undefined,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' },
) {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('zh-CN', options).format(date);
}
