import { describe, expect, it } from 'vitest';
import { formatBitRate, formatByteRate, formatBytes, formatDateTime, formatGiB, relativeTime } from '@/utils/format';

describe('date formatting', () => {
  it.each([null, '', 'not-a-date', '2026-99-99'])('handles invalid or missing dates: %s', (value) => {
    expect(formatDateTime(value)).toBe('—');
    expect(relativeTime(value)).toBe('—');
  });
  it('formats past and future relative times', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    expect(relativeTime('2026-01-01T11:59:00Z', now)).toBe('1 分钟前');
    expect(relativeTime('2026-01-01T12:01:00Z', now)).toBe('1 分钟后');
    expect(relativeTime('2026-01-01T12:00:00Z', now)).toBe('刚刚');
  });
});
it('uses binary byte units and preserves unknown values', () => {
  expect(formatBytes(1024)).toBe('1.00 KiB');
  expect(formatBytes('1048576')).toBe('1.00 MiB');
  expect(formatGiB(1)).toBe('1.00 GiB');
  expect(formatByteRate(1024)).toBe('1.00 KiB/s');
  expect(formatBitRate(1000)).toBe('1.00 Gbps');
  for (const value of [null, undefined, '', 'garbage', Infinity]) expect(formatBytes(value)).toBe('—');
});
