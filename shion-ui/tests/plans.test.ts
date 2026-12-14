import { expect, it } from 'vitest';
import { usageFromDto } from '@/apis/plans';
import { disabledFilter, usageFor } from '@/services/plans/model';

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
    reported_at: new Date(now - 1000).toISOString(),
  });
  const usage = usageFor(
    { id: '1', username: 'alice', uuid: 'alice', enabled: true },
    { enabled: true, starts_at: '2026-12-01T00:00:00Z', expires_at: '2027-01-01T00:00:00Z', usage: { '2:in': sample } },
    { traffic_mode: 'oneway' },
    {
      key: '2:in',
      traffic_limit_gb: 1,
      multiplier: 1,
      traffic_mode: null,
      speed_limit_mbps: 0,
      ip_limit: 0,
      ip_filter: disabledFilter,
      connection_limit: 0,
    },
    now,
  );
  expect(usage).toMatchObject({ available: true, state: 'active', billed: 0, ratio: 0, since: now });
});
