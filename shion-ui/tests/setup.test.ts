import { describe, expect, it } from 'vitest';
import {
  hostDiffersFromCurrent,
  normalizeOrigin,
  validateBackupFile,
  validateInitializeValues,
  validateOrigin,
} from '@/pages/setup/origin';
import { formatBytes } from '@/utils/format';

describe('setup origin validation', () => {
  it('accepts clean http/https origins and normalizes trailing slashes', () => {
    expect(validateOrigin('https://panel.example.com')).toBeNull();
    expect(validateOrigin('http://192.168.1.10:29880/')).toBeNull();
    expect(normalizeOrigin('  https://panel.example.com///  ')).toBe('https://panel.example.com');
  });

  it('rejects paths, queries, fragments, credentials, and non-http schemes', () => {
    expect(validateOrigin('')).toContain('请填写公共访问地址');
    expect(validateOrigin('', { required: false })).toBeNull();
    expect(validateOrigin('ftp://panel.example.com')).toContain('http://');
    expect(validateOrigin('https://user:pass@panel.example.com')).toContain('认证信息');
    expect(validateOrigin('https://panel.example.com/admin')).toContain('路径');
    expect(validateOrigin('https://panel.example.com?a=1')).toContain('路径');
    expect(validateOrigin('https://panel.example.com#top')).toContain('路径');
    expect(validateOrigin('not-a-url')).toContain('格式无效');
  });

  it('detects host switches while ignoring loopback access', () => {
    expect(
      hostDiffersFromCurrent('https://panel.example.com', { hostname: '127.0.0.1', host: '127.0.0.1:29880' }),
    ).toBe(false);
    expect(hostDiffersFromCurrent('https://panel.example.com', { hostname: 'localhost', host: 'localhost:5173' })).toBe(
      false,
    );
    expect(
      hostDiffersFromCurrent('https://panel.example.com', { hostname: 'panel.example.com', host: 'panel.example.com' }),
    ).toBe(false);
    expect(
      hostDiffersFromCurrent('https://panel.example.com', { hostname: '192.168.1.10', host: '192.168.1.10:29880' }),
    ).toBe(true);
  });
});

describe('setup initialize form validation', () => {
  const valid = {
    setupToken: 'deployment-token',
    publicUrl: 'https://panel.example.com',
    username: 'admin',
    nickname: '超级管理员',
    email: 'admin@example.com',
    phone: '',
    password: 'StrongPassword!23',
    confirmPassword: 'StrongPassword!23',
  };

  it('passes for valid input', () => {
    expect(validateInitializeValues(valid)).toEqual({});
    expect(validateInitializeValues({ ...valid, setupToken: ' ' }).setupToken).toContain('Token');
    expect(validateOrigin('https://bad..example')).toContain('域名');
  });

  it('catches invalid username, email, nickname, and whitespace-only passwords', () => {
    expect(validateInitializeValues({ ...valid, username: 'ab' }).username).toBeTruthy();
    expect(validateInitializeValues({ ...valid, username: 'bad user' }).username).toBeTruthy();
    expect(validateInitializeValues({ ...valid, nickname: 'x'.repeat(33) }).nickname).toBeTruthy();
    expect(validateInitializeValues({ ...valid, email: 'invalid-email' }).email).toBeTruthy();
    expect(
      validateInitializeValues({ ...valid, password: '        ', confirmPassword: '        ' }).password,
    ).toContain('空白');
    expect(validateInitializeValues({ ...valid, confirmPassword: 'different' }).confirmPassword).toContain('不一致');
  });
});

describe('setup backup file validation', () => {
  const limit = 512 * 1024 * 1024;

  it('accepts non-empty .shionbak files within size limit', () => {
    expect(validateBackupFile({ name: '12345.shionbak', size: 1024 }, limit, formatBytes)).toBeNull();
    expect(validateBackupFile({ name: 'backup.tar.gz', size: 1024 }, limit, formatBytes)).toContain('.shionbak');
  });

  it('rejects missing, wrong-extension, empty, and oversized files', () => {
    expect(validateBackupFile(null, limit, formatBytes)).toContain('先选择');
    expect(validateBackupFile({ name: 'backup.zip', size: 1024 }, limit, formatBytes)).toContain('.shionbak');
    expect(validateBackupFile({ name: 'empty.shionbak', size: 0 }, limit, formatBytes)).toContain('为空');
    expect(validateBackupFile({ name: 'huge.shionbak', size: limit + 1 }, limit, formatBytes)).toContain('上限');
  });
});
