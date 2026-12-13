import { describe, expect, it } from 'vitest';
import { cdnDisplayLabel, normalizeCdnPrefix, validateCdnPrefix } from '@/utils/cdn';

describe('cdn prefix utilities', () => {
  it('normalizes trailing slashes and validates HTTPS prefixes', () => {
    expect(normalizeCdnPrefix('  https://gh-proxy.org  ')).toBe('https://gh-proxy.org/');
    expect(normalizeCdnPrefix('https://cdn.gh-proxy.org///')).toBe('https://cdn.gh-proxy.org/');
    expect(normalizeCdnPrefix('   ')).toBe('');

    expect(validateCdnPrefix('https://gh-proxy.org/', true)).toBe('');
    expect(validateCdnPrefix('', false)).toBe('');
    expect(validateCdnPrefix('', true)).toContain('必须填写');
    expect(validateCdnPrefix('http://gh-proxy.org/', true)).toContain('HTTPS');
    expect(validateCdnPrefix('https://user:pass@gh-proxy.org/', true)).toContain('账号或密码');
    expect(validateCdnPrefix('https://gh-proxy.org/?x=1', true)).toContain('查询参数');
  });

  it('resolves display labels from presets or host', () => {
    const presets = [{ id: 'v4-gh-proxy-org', label: 'v4.gh-proxy.org', prefix: 'https://v4.gh-proxy.org/' }];
    expect(cdnDisplayLabel('https://v4.gh-proxy.org', presets)).toBe('v4.gh-proxy.org');
    expect(cdnDisplayLabel('https://proxy.example.com/gh/', presets)).toBe('proxy.example.com');
  });
});
