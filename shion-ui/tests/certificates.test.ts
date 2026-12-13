import { expect, it } from 'vitest';
import { pemError } from '@/services/certs/model';

it('只允许证书 PEM 出现在公开链中', () => {
  const cert = '-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n';
  const key = '-----BEGIN PRIVATE KEY-----\nAA\n-----END PRIVATE KEY-----\n';
  expect(pemError(cert + cert, key)).toBeNull();
  expect(pemError(cert + key, key)).toContain('非证书');
  expect(pemError(key + cert, key)).toContain('非证书');
});
