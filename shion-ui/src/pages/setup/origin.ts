/** 初始化与在线备份恢复共用的地址校验、字段校验及文件校验。 */

const USERNAME_RE = /^[A-Za-z0-9_-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type InitializeField =
  'setupToken' | 'publicUrl' | 'username' | 'nickname' | 'email' | 'phone' | 'password' | 'confirmPassword';

export interface InitializeValues {
  setupToken: string;
  publicUrl: string;
  username: string;
  nickname: string;
  email: string;
  phone: string;
  password: string;
  confirmPassword: string;
}

export function browserOrigin(): string {
  if (typeof window === 'undefined') return '';
  return /^https?:\/\//i.test(window.location.origin) ? window.location.origin : '';
}

export function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function validateOrigin(raw: string, { required = true }: { required?: boolean } = {}): string | null {
  const value = raw.trim();
  if (!value) return required ? '请填写公共访问地址。' : null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '公共地址必须以 http:// 或 https:// 开头。';
    }
    if (parsed.hostname.includes('..') || parsed.hostname.startsWith('.')) return '公共地址域名无效。';
    if (parsed.username || parsed.password) return '公共地址不能包含认证信息。';
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash || value.includes('\\')) {
      return '公共地址只能包含协议、域名和端口，不能包含路径或参数。';
    }
    return null;
  } catch {
    return required
      ? '公共地址格式无效，例如 https://panel.example.com 或 http://192.168.1.10:29880。'
      : '公共地址格式无效，留空可沿用备份中的设置。';
  }
}

export function hostDiffersFromCurrent(
  targetOrigin: string,
  currentLocation?: Pick<Location, 'hostname' | 'host'>,
): boolean {
  const loc = currentLocation ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!targetOrigin || !loc) return false;
  if (LOOPBACK_HOSTS.has(loc.hostname.toLowerCase())) return false;
  try {
    return new URL(targetOrigin).host.toLowerCase() !== loc.host.toLowerCase();
  } catch {
    return false;
  }
}

export function validateInitializeValues(values: InitializeValues): Partial<Record<InitializeField, string>> {
  const errors: Partial<Record<InitializeField, string>> = {};
  if (!values.setupToken.trim()) errors.setupToken = '请输入部署引导 Token。';
  const urlError = validateOrigin(values.publicUrl, { required: true });
  if (urlError) errors.publicUrl = urlError;

  const username = values.username.trim();
  if (!username) {
    errors.username = '请输入管理员用户名。';
  } else if (username.length < 3 || username.length > 64 || !USERNAME_RE.test(username)) {
    errors.username = '用户名须为 3–64 位字母、数字、下划线或短横线。';
  }

  if (values.nickname.trim().length > 32) {
    errors.nickname = '昵称不能超过 32 个字符。';
  }

  const email = values.email.trim();
  if (email && !EMAIL_RE.test(email)) {
    errors.email = '邮箱格式无效。';
  }

  if (values.password.length < 8) {
    errors.password = '密码至少 8 个字符。';
  } else if (values.password.length > 256) {
    errors.password = '密码不能超过 256 个字符。';
  } else if (!values.password.trim()) {
    errors.password = '密码不能全部为空白字符。';
  } else if (values.confirmPassword !== values.password) {
    errors.confirmPassword = '两次输入的密码不一致。';
  }

  return errors;
}

export function validateBackupFile(
  candidate: Pick<File, 'name' | 'size'> | null | undefined,
  maxBackupBytes: number,
  formatSize: (bytes: number) => string,
): string | null {
  if (!candidate) return '请先选择要恢复的 .shionbak 备份文件。';
  if (!/\.shionbak$/i.test(candidate.name)) {
    return '请选择 .shionbak 格式的 Shion 加密备份。';
  }
  if (candidate.size === 0) {
    return '所选文件为空，请重新选择有效的备份包。';
  }
  if (candidate.size > maxBackupBytes) {
    return `备份文件超过上限（最大 ${formatSize(maxBackupBytes)}）。`;
  }
  return null;
}
