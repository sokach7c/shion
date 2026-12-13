import type { Dto } from '@/apis/dto';
import type { Tint } from '@/constants/tint';

/**
 * 证书管理接口的数据模型。
 */
export type CertSource = 'acme' | 'manual' | 'self_signed';

export type CertStatus = 'pending' | 'issuing' | 'valid' | 'expired' | 'error';

export type DeployStatus = 'success' | 'error' | 'pending' | null;

export type ReloadMode = 'none' | 'xray';

export type DeploymentBase = {
  id: string;
  cert_path: string;
  private_key_path: string;
  last_status: DeployStatus;
  last_deployed_at: string | null;
  last_error: string | null;
  next_retry_at?: string | null;
  attempts?: number;
};

/** 部署目标：Agent（探针所在服务器）。 */
export type AgentDeployment = DeploymentBase & {
  type: 'agent';
  client_id: string;
  reload: ReloadMode;
  command?: string;
  command_configured?: boolean;
  clear_command?: boolean;
  command_timeout?: number | null;
  expected_revision?: string;
  execution?: CertificateExecution | null;
};

export type CertificateExecution = {
  id: string;
  version_id: string;
  target_revision: string;
  status: string;
  file_status: string;
  reload_status: string;
  command_status: string;
  exit_code?: number | null;
  duration_ms?: number | null;
  error_code?: string | null;
  updated_at: string;
};

export type CertDeployment = AgentDeployment;

export type DnsProviderType = 'cloudflare' | 'alidns' | 'tencentcloud' | 'dnspod';

export type DnsProvider = {
  id: string;
  name: string;
  type: DnsProviderType;
  token_configured: boolean;
  /** 仅显示末四位；后端可不返回 */
  token_hint: string;
  created_at: string;
};

export type Cert = {
  id: string;
  name: string;
  source: CertSource;
  domains: string[];
  ip_addresses?: string[];
  validity_days?: number | null;
  email: string;
  dns_provider_id: string | null;
  staging: boolean;
  auto_renew: boolean;
  /** 续期成功后自动部署到全部目标 */
  auto_deploy: boolean;
  /** DNS 传播等待（秒） */
  propagation_seconds: number;
  /** 到期前多少天续期 */
  renew_before_days: number;
  deployments: CertDeployment[];
  status: CertStatus;
  /** 进行中的操作：签发、续期或部署 */
  operation: 'issue' | 'renew' | 'deploy' | null;
  needs_reissue: boolean;
  version_staging: boolean;
  issuer: string | null;
  issued_at: string | null;
  expires_at: string | null;
  last_attempt_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type CertEvent = {
  id: string;
  certId: string;
  at: number;
  title: string;
  detail?: string;
  tone: 'ok' | 'warn' | 'error' | 'info';
};

export type AcmePayload = Pick<
  Cert,
  | 'name'
  | 'domains'
  | 'email'
  | 'dns_provider_id'
  | 'staging'
  | 'auto_renew'
  | 'propagation_seconds'
  | 'renew_before_days'
>;

export type ManualPayload = { name: string; domains: string[]; fullchain: string; privateKey: string };

export type DnsPayload = {
  name: string;
  type?: DnsProviderType;
  token?: string;
  access_key_id?: string;
  access_key_secret?: string;
  secret_id?: string;
  secret_key?: string;
  api_id?: string;
  api_token?: string;
};

export type CertActions = {
  createAcme: (payload: AcmePayload, issueNow: boolean) => Promise<string>;
  uploadManual: (payload: ManualPayload) => Promise<string>;
  update: (id: string, patch: AcmePayload | Dto<'Flags'>, log?: string) => Promise<void>;
  issue: (id: string) => Promise<void>;
  replaceMaterial: (id: string, payload: Omit<ManualPayload, 'name' | 'domains'>) => Promise<void>;
  saveDeployments: (id: string, deployments: CertDeployment[], autoDeploy: boolean) => Promise<void>;
  deploy: (id: string, targetIds?: string[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
  saveProvider: (id: string | null, payload: DnsPayload) => Promise<void>;
  removeProvider: (id: string) => Promise<void>;
};

/** 证书健康度：在状态之上区分「即将到期」，用于标签页与提醒。 */
export type CertHealth = 'issuing' | 'valid' | 'expiring' | 'expired' | 'error' | 'pending';

const DAY = 86_400_000;

export const healthMeta: Record<CertHealth, { label: string; tint: Tint | null; hollow?: boolean; pulse?: boolean }> = {
  issuing: { label: '签发中', tint: 'sky', pulse: true },
  valid: { label: '有效', tint: 'teal' },
  expiring: { label: '即将到期', tint: 'amber' },
  expired: { label: '已过期', tint: 'rose' },
  error: { label: '失败', tint: 'rose' },
  pending: { label: '待签发', tint: null, hollow: true },
};

export function daysLeft(cert: Cert, now = Date.now()) {
  return cert.expires_at ? Math.floor((Date.parse(cert.expires_at) - now) / DAY) : null;
}

export function healthOf(cert: Cert, now = Date.now()): CertHealth {
  if (cert.operation === 'issue' || cert.operation === 'renew' || cert.status === 'issuing') return 'issuing';
  const left = daysLeft(cert, now);
  if (left !== null && left < 0) return 'expired';
  if (cert.status === 'error') return 'error';
  if (cert.status === 'pending' || !cert.expires_at) return 'pending';
  if (left !== null && left <= Math.max(cert.renew_before_days, 14)) return 'expiring';
  return 'valid';
}

/** 有效期进度：已用时长 / 总时长。 */
export function lifetimeRatio(cert: Cert, now = Date.now()) {
  if (!cert.issued_at || !cert.expires_at) return null;
  const start = Date.parse(cert.issued_at);
  const end = Date.parse(cert.expires_at);
  return end > start ? Math.min(1, Math.max(0, (now - start) / (end - start))) : null;
}

export function lifetimeDays(cert: Cert) {
  if (!cert.issued_at || !cert.expires_at) return null;
  return Math.round((Date.parse(cert.expires_at) - Date.parse(cert.issued_at)) / DAY);
}

export function leftTint(left: number | null): Tint | null {
  if (left === null) return null;
  return left < 0 ? 'rose' : left <= 14 ? 'rose' : left <= 30 ? 'amber' : 'teal';
}

export function leftLabel(left: number | null) {
  if (left === null) return '未签发';
  if (left < 0) return `已过期 ${-left} 天`;
  if (left === 0) return '今天到期';
  return `剩余 ${left} 天`;
}

/** 下一次自动续期时间：到期前 renew_before_days 天。 */
export function renewAt(cert: Cert) {
  if (!cert.auto_renew || !cert.expires_at || cert.source === 'manual') return null;
  return new Date(Date.parse(cert.expires_at) - cert.renew_before_days * DAY).toISOString();
}

export function deploySummary(cert: Cert) {
  const total = cert.deployments.length;
  const ok = cert.deployments.filter((item) => item.last_status === 'success').length;
  const failed = cert.deployments.filter((item) => item.last_status === 'error').length;
  const pending = cert.deployments.filter((item) => item.last_status === 'pending').length;
  return { total, ok, failed, pending };
}

export function deploymentLabel(_deployment: CertDeployment, serverName?: string) {
  return serverName ?? '已删除的服务器';
}

const domainPattern = /^(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** 域名列表校验：通配符仅允许在最左侧，返回首个错误。 */
export function domainsError(domains: string[]) {
  if (!domains.length) return '至少填写一个域名。';
  if (domains.length > 100) return '单张证书最多 100 个域名。';
  const invalid = domains.find((domain) => !domainPattern.test(domain));
  return invalid ? `「${invalid}」不是有效域名，通配符只能写在最左侧（如 *.example.com）。` : null;
}

export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
export const formatDate = (value: string | null) => (value ? dateFormat.format(new Date(value)) : '—');

/** 前端只检查 PEM 外形；有效期、SAN 与私钥匹配由主控验证。 */
export function pemError(fullchain: string, privateKey: string) {
  if (/-----BEGIN (?!CERTIFICATE-----)/.test(fullchain)) return '证书链中不能包含私钥或其他非证书 PEM 块。';
  if (!/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(fullchain))
    return '证书链需为 PEM 格式，包含 BEGIN / END CERTIFICATE。';
  if (!/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (?:RSA |EC )?PRIVATE KEY-----/.test(privateKey))
    return '私钥需为 PEM 格式，包含 BEGIN / END PRIVATE KEY。';
  return null;
}
