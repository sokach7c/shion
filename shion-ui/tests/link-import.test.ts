import { expect, it } from 'vitest';
import { parseShareLinks, splitLinks } from '@/services/xray/link-import';

const link = 'vless://550e8400-e29b-41d4-a716-446655440000@example.com:443?security=tls&type=ws&path=%2Fproxy#Example';
it('parses vless transport and de-duplicates tags', () => {
  const rows = parseShareLinks(`${link}\n${link}`, []);
  expect(rows.every((row) => row.ok)).toBe(true);
  if (!rows[0].ok || !rows[1].ok) throw new Error('expected valid links');
  expect(rows[0].outbound).toMatchObject({
    address: 'example.com',
    port: 443,
    security: 'tls',
    transport: { network: 'ws', path: '/proxy' },
  });
  expect(rows[0].outbound.tag).not.toBe(rows[1].outbound.tag);
});
it('decodes base64 subscriptions and keeps invalid rows visible', () => {
  expect(splitLinks(btoa(`${link}\n${link}`))).toEqual([link, link]);
  const rows = parseShareLinks(`${link}\nftp://example.com\nvless://invalid@example.com:0`, []);
  expect(rows.map((row) => row.ok)).toEqual([true, false, false]);
});
it('parses IPv6 SOCKS URLs with credentials', () => {
  const row = parseShareLinks('socks://user:pass@[2001:db8::1]:1080#IPv6', [])[0];
  expect(row.ok).toBe(true);
  if (row.ok)
    expect(row.outbound).toMatchObject({ address: '2001:db8::1', port: 1080, username: 'user', secret: 'pass' });
});
