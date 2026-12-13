import type { PresetColor, Tint } from '@/constants/tint';
import type { presentClient } from '@/services/clients/display';

export type ConnectionMode = 'auto' | 'websocket' | 'http' | 'pull';

export type Currency = 'USD' | 'CNY' | 'EUR';

export type BillingCycle = 'month' | 'quarter' | 'year';

export type ClientStatus = 'warning' | 'online' | 'offline' | 'pending' | 'maintenance' | 'disabled';

export type ClientConfig = {
  tint: PresetColor;
  name: string;
  domain: string;
  group: string;
  notes: string;
  tags: string[];
  provider: string;
  routeInfo: string;
  bandwidthMbps: string | null;
  price: { amount: string; currency: Currency; cycle: BillingCycle };
  purchaseDate: string | null;
  expiresAt: string;
  autoRenew: boolean;
  connectionMode: ConnectionMode;
  agentAddress: string;
  showIpv6: boolean;
  enabled: boolean;
  trafficLimitBytes: string | null;
  trafficBlockPercent: number;
  trafficResetDay: number;
  /** one_way：网卡上下行取较大者；two_way：上下行相加。 */
  trafficCountMode: 'one_way' | 'two_way';
  maintenance: boolean;
  sortOrder: number;
};

export type TokenConflictInfo = {
  reason: 'machine_mismatch' | 'live_session';
  detectedAt: string;
  incomingIp: string;
  existingIp: string;
  incomingMachineId: string;
  incomingHostname: string;
  incomingOs: string;
  count: number;
};

export type ClientAsset = ClientConfig & {
  tokenConflict: TokenConflictInfo | null;
  boundMachineId: string | null;
  id: string;
  isFavorite: boolean;
  status: ClientStatus;
  online: boolean;
  hostname: string;
  ip: string;
  ipv6: string | null;
  os: string;
  kernel: string;
  arch: string;
  cpuModel: string;
  cores: number | null;
  memoryBytes: string | null;
  diskBytes: string | null;
  agentVersion: string | null;
  lastSeenAt: string | null;
  infoUpdatedAt: string | null;
  createdAt: string;
  latitude: number | null;
  longitude: number | null;
  country: string;
  city: string;
  virt: string;
};

export type Isp = 'ct' | 'cu' | 'cm';

export type ClientEventKind = 'alert' | 'recover' | 'reboot' | 'billing' | 'login' | 'deploy' | 'offline' | 'config';

export type ClientEvent = {
  id: string;
  kind: ClientEventKind;
  time: string;
  title: string;
  detail: string;
  source: 'probe' | 'manual';
};

export type Client = ReturnType<typeof presentClient>;

export const connectionModeLabels: Record<ConnectionMode, string> = {
  auto: '自动 · 优先 WebSocket',
  websocket: '仅 WebSocket',
  http: 'HTTP 上报',
  pull: 'Pull 拉取',
};
export const needsAgentAddress = (mode: ConnectionMode) => mode === 'http' || mode === 'pull';
export const groupsOf = (rows: ClientAsset[]) => [...new Set(rows.map((s) => s.group).filter(Boolean))].sort();
export const isReporting = (s: ClientAsset) => s.online;
export const configOf = (s: ClientAsset): ClientConfig => ({ ...s });
export const emptyConfig = (): ClientConfig => ({
  tint: 'sky',
  name: '',
  domain: '',
  group: '',
  notes: '',
  tags: [],
  provider: '',
  routeInfo: '',
  bandwidthMbps: null,
  price: { amount: '0', currency: 'USD', cycle: 'month' },
  purchaseDate: null,
  expiresAt: '',
  autoRenew: false,
  connectionMode: 'auto',
  agentAddress: '',
  showIpv6: true,
  enabled: true,
  trafficLimitBytes: null,
  trafficBlockPercent: 0,
  trafficResetDay: 1,
  trafficCountMode: 'two_way',
  maintenance: false,
  sortOrder: 0,
});
export const statusMeta: Record<ClientStatus, { label: string; tint: Tint }> = {
  warning: { label: '高负载', tint: 'amber' },
  online: { label: '在线', tint: 'teal' },
  offline: { label: '离线', tint: 'rose' },
  pending: { label: '待接入', tint: 'amber' },
  maintenance: { label: '维护中', tint: 'amber' },
  disabled: { label: '已停用', tint: 'rose' },
};
export const daysLeft = (date: string) => (date ? Math.ceil((Date.parse(date) - Date.now()) / 86400000) : Infinity);
export const expiryTint = (days: number): Tint | undefined => (days < 0 ? 'rose' : days <= 30 ? 'amber' : undefined);
export const formatPrice = (price: ClientConfig['price']) =>
  `${price.currency} ${price.amount} / ${{ month: '月', quarter: '季', year: '年' }[price.cycle]}`;

/** Advertised endpoint only; never changes Agent transport or observed addresses. */
export const clientLinkHost = (client: Pick<ClientAsset, 'domain' | 'ip' | 'ipv6' | 'showIpv6'>) =>
  client.domain || client.ip || (client.showIpv6 ? client.ipv6 : '') || '';
export function normalizeClientDomain(input: string): string {
  const value = input.trim().toLowerCase().replace(/\.$/, '');
  if (!input.trim()) return '';
  const labels = value.split('.');
  if (
    value.length > 253 ||
    labels.length < 2 ||
    /^\d+$/.test(labels[labels.length - 1]) ||
    labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw new Error('请输入完整英文域名或 Punycode，不含协议、路径、端口或通配符。');
  return value;
}

export type ClientActions = {
  save: (id: string | null, config: ClientConfig) => Promise<string>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  setMaintenance: (id: string, maintenance: boolean) => Promise<void>;
  setAutoRenew: (id: string, autoRenew: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  report: (id: string) => Promise<void>;
};

export function clientNeighbors(list: Client[], id: string) {
  const i = list.findIndex((row) => row.id === id);
  const pick = (n: number) => (list[n] ? { id: list[n].id, name: list[n].name } : null);
  return { index: i + 1, total: list.length, prev: pick(i - 1), next: pick(i + 1) };
}
