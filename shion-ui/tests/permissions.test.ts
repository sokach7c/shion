import { expect, it } from 'vitest';
import { PERMISSIONS } from '@/constants/permissions';
import { hasPermission, safeRedirect } from '@/utils/permissions';
import { safeExternalUrl } from '@/utils/url';

it.each([null, '', 'https://evil.test', '//evil.test', '/\\evil.test', '/login?redirect=/', '/a\nb'])(
  'rejects unsafe redirects: %s',
  (value) => expect(safeRedirect(value)).toBeNull(),
);
it('preserves legitimate app paths', () =>
  expect(safeRedirect('/clients/123?tab=inbounds#rule')).toBe('/clients/123?tab=inbounds#rule'));
it('requires all requested permissions', () => {
  expect(hasPermission([PERMISSIONS.systemManage], [PERMISSIONS.systemManage, PERMISSIONS.usersManage])).toBe(false);
  expect(hasPermission([], undefined)).toBe(true);
});
it.each([
  'javascript:alert(1)',
  'data:text/html,a',
  '//evil.test',
  '/\\evil.test',
  ' https://a.test',
  'https:\n//a.test',
])('rejects unsafe external URLs: %s', (value) => expect(safeExternalUrl(value)).toBeNull());
it.each(['/api/v1/files/1', 'https://example.com/file', 'http://example.com/file'])(
  'allows safe external URLs: %s',
  (value) => expect(safeExternalUrl(value)).toBe(value),
);
