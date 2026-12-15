import { expect, it } from 'vitest';
import { usageFromDto } from '@/apis/plans';
import {
  defaultLimits,
  disabledFilter,
  limitRange,
  limitSource,
  resolveLimits,
  usageFor,
} from '@/services/plans/model';

it('shows a controller reset immediately with a single reset sequence', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const sample = usageFromDto({
    reset_sequence: '1234567890123456789',
    uplink: '0',
    downlink: '0',
    billed_bytes: '0',
    connections: 0,
    state: 'active',
    period_start: new Date(now).toISOString(),
    next_reset: null,
    fresh: true,
    reported_at: new Date(now - 1000).toISOString(),
  });
  const usage = usageFor(
    { enabled: true },
    { enabled: true, starts_at: '2026-12-01T00:00:00Z', expires_at: '2027-01-01T00:00:00Z', usage: { '2:in': sample } },
    defaultLimits,
    {
      key: '2:in',
      traffic_limit_gb: 1,
      multiplier: 1,
      traffic_direction: null,
      speed_limit_mbps: 0,
      ip_limit: 0,
      ip_filter: disabledFilter,
      connection_limit: 0,
    },
    now,
  );
  expect(usage).toMatchObject({ available: true, state: 'active', billed: 0, ratio: 0, since: now });
});

it('resolves each rule independently and preserves explicit unlimited overrides', () => {
  const plan = { ...defaultLimits, speed_limit_mbps: 120, connection_limit: 15, multiplier: 1.5 };
  const rule = {
    traffic_limit_gb: null,
    speed_limit_mbps: 60,
    connection_limit: null,
    ip_limit: null,
    ip_filter: null,
    multiplier: null,
    traffic_direction: null,
  };
  const individual = { ...rule, speed_limit_mbps: 0 };
  expect(resolveLimits(plan, rule, individual)).toMatchObject({
    speed_limit_mbps: 0,
    connection_limit: 15,
    multiplier: 1.5,
  });
  const sources = [
    limitSource('speed_limit_mbps', rule, individual),
    limitSource('speed_limit_mbps', rule),
    limitSource('connection_limit', rule, individual),
  ];
  expect(new Set(sources).size).toBe(3);
  expect(limitSource('connection_limit', rule, individual)).toBe(limitSource('connection_limit', rule));
});

it('orders finite limits and distinguishes mixed ranges from fully unlimited plans', () => {
  const range = (values: number[]) => limitRange(values, 'Mbps', 'unlimited');
  expect(range([40, 0, 10]).match(/[0-9]+/g)).toEqual(['10', '40']);
  expect(range([40, 0, 10])).not.toBe(range([40, 10]));
  expect(range([0, 10])).toContain('10');
  expect(range([0, 0])).toBe('unlimited');
});
