import type { ClientTraffic, LatestMetric } from '@/apis/monitoring';
import type { Tint } from '@/constants/tint';
import type { Client, ClientAsset, ClientStatus, Isp } from '@/services/clients/model';
import type { ProbeQuality, ProbeValue } from '@/services/clients/monitoring';
import { formatDateTime } from '@/utils/format';

export const statusMeta: Record<
  ClientStatus,
  {
    label: string;
    tint: Tint | null;
  }
> = {
  online: {
    label: '在线',
    tint: 'teal',
  },
  disabled: {
    label: '已停用',
    tint: 'rose',
  },
  warning: {
    label: '高负载',
    tint: 'amber',
  },
  offline: {
    label: '离线',
    tint: 'rose',
  },
  maintenance: {
    label: '维护中',
    tint: 'sky',
  },
  pending: {
    label: '待接入',
    tint: null,
  },
};
export const isps: Isp[] = ['ct', 'cu', 'cm'];
export function formatUptime(seconds: number | null) {
  if (seconds === null || seconds <= 0) return '—';
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分钟`;
}
export function formatAgo(seconds: number | null) {
  if (seconds === null) return '—';
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  const hours = Math.floor(seconds / 3600);
  return `${hours} 小时 ${Math.round((seconds % 3600) / 60)} 分前`;
}
export function formatPrice(price: Client['price']) {
  if (Number(price.amount) === 0) return '免费';
  return `${currencySymbols[price.currency]}${price.amount}/${cycleLabels[price.cycle]}`;
}
const toUsd = {
  USD: 1,
  CNY: 1 / 7.2,
  EUR: 1.08,
} as const;
const perMonth = {
  month: 1,
  quarter: 3,
  year: 12,
} as const;

/** 折算为美元月费，用于合计与按价格排序（汇率为近似值）。 */
export function monthlyUsd(price: Client['price']) {
  return (Number(price.amount) * toUsd[price.currency]) / perMonth[price.cycle];
}
export function daysLeft(iso: string) {
  return !iso ? Infinity : Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000);
}
export function expiryTint(days: number): Tint | null {
  return days < 0 ? 'rose' : days <= 14 ? 'amber' : null;
}

/** used / total, or null when either is unknown or the total is zero. */
export function usageRatio(used: number | null, total: number | null) {
  return used !== null && total ? used / total : null;
}

/** 占用率越高越醒目：≥90% 红、≥75% 黄，否则使用客户端自身色调。 */
export function usageTint(ratio: number, base: Tint): Tint {
  return ratio >= 0.9 ? 'rose' : ratio >= 0.75 ? 'amber' : base;
}
export function pingTint(ms: number | null): Tint {
  return ms === null ? 'rose' : ms < 80 ? 'teal' : ms < 180 ? 'amber' : 'rose';
}

/** 延迟分级为 4 格信号。 */
export function pingLevel(ms: number | null) {
  if (ms === null) return 0;
  return ms < 50 ? 4 : ms < 100 ? 3 : ms < 180 ? 2 : 1;
}
export function bestPing(server: Pick<Client, 'ping'>) {
  const values = Object.values(server.ping).filter((ms): ms is number => ms !== null);
  return values.length ? Math.min(...values) : null;
}

/** 采集策略逐项展示。 */
export function collectionItems(collection: Client['collection']) {
  return [
    {
      key: 'cpu',
      label: 'CPU 使用率',
      enabled: collection.cpu,
    },
    {
      key: 'memory',
      label: '内存使用量',
      enabled: collection.memory,
    },
    {
      key: 'disk',
      label: '磁盘使用量',
      enabled: collection.disk,
    },
    {
      key: 'network',
      label: '三网检测',
      enabled: collection.network,
    },
  ] as const;
}
export function formatInterval(ms: number | null) {
  if (ms === null) return '按系统上传设置';
  return ms % 1000 === 0 ? `${ms / 1000} 秒` : `${ms} 毫秒`;
}
export function formatBandwidth(mbps: number | string | null) {
  if (mbps === null || !Number.isFinite(Number(mbps))) return '未知';
  mbps = Number(mbps);
  return mbps >= 1000 ? `${Number((mbps / 1000).toFixed(2))} Gbps` : `${mbps} Mbps`;
}

/** 系统信息未上报时的占位。 */
export function reported(value: string | number | null | undefined, fallback = '待上报') {
  return value === '' || value === null || value === undefined || value === 0 ? fallback : String(value);
}
export function networkProbeDescription(value: import('@/services/clients/monitoring').ProbeValue | undefined) {
  if (!value) return '等待探测配置，丢包率未知';
  const states: Record<string, string> = {
    unconfigured: '未配置',
    disabled: '已关闭',
    pending: '等待采样',
    stale: '数据过期',
    unavailable: '探测不可用',
    timeout: '超时',
    ok: '已采样',
  };
  const packetProbe = value.target?.engine === 'icmp_echo';
  const rate = packetProbe ? value.loss_rate : value.failure_rate;
  const label = packetProbe ? '丢包率（ICMP）' : '连接失败率（TCP）';
  return `${value.target?.name ?? ''} ${value.target?.region ?? ''} · ${states[value.status] ?? value.status} · 本轮${label} ${typeof rate === 'number' ? `${rate.toFixed(2)}%` : '样本不足或不可用'} · 未响应 ${value.lost ?? '—'}/${value.sent ?? '—'} 次 · ${value.sampled_at ? formatDateTime(value.sampled_at) : ''}`;
}

/** Display coordinates in longitude, latitude order; zero is a real coordinate. */
export function formatCoordinates(client: { longitude: number | null; latitude: number | null }) {
  const { longitude, latitude } = client;
  if (
    typeof longitude !== 'number' ||
    typeof latitude !== 'number' ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90
  )
    return '未知';
  return `${longitude.toFixed(4)}°, ${latitude.toFixed(4)}°`;
}

export { connectionModeLabels, groupsOf, isReporting } from '@/services/clients/model';

export const ispLabels = { ct: '电信', cu: '联通', cm: '移动' };
export const cycleLabels = { month: '月', quarter: '季', year: '年' };
export const currencySymbols = { USD: '$', CNY: '¥', EUR: '€' };

export function presentClient(client: ClientAsset, points: LatestMetric[] = [], traffic?: ClientTraffic) {
  /** Sum of the matching points; null when any is missing, failed or not numeric. */
  const value = (name: string, tags: Record<string, string> = {}): number | null => {
    const rows = points.filter((p) => p.name === name && Object.entries(tags).every(([k, v]) => p.tags[k] === v));
    return rows.length && rows.every((p) => p.status === 'ok' && p.value !== null && Number.isFinite(Number(p.value)))
      ? rows.reduce((sum, p) => sum + Number(p.value), 0)
      : null;
  };
  const toGib = (bytes: number | null) => (bytes === null ? null : bytes / 1024 ** 3);
  const gib = (text: string | null) => (text === null ? null : toGib(Number(text)));
  const toMbps = (bytesPerSecond: number | null) => (bytesPerSecond === null ? null : (bytesPerSecond * 8) / 1e6);
  const sampled = (names: string[]) =>
    points
      .filter((p) => names.includes(p.name))
      .map((p) => p.observed_at)
      .sort()
      .at(-1) ?? '';
  const cpu = value('cpu.usage'),
    memoryUsed = value('memory.used'),
    memoryTotal = value('memory.total'),
    diskUsed = value('disk.used'),
    diskTotal = value('disk.total');
  const netIn = toMbps(value('network.rx.rate')),
    netOut = toMbps(value('network.tx.rate'));
  const operators = {} as Record<Isp, ProbeValue>;
  for (const operator of ['ct', 'cu', 'cm'] as const) {
    const rows = points
      .filter((p) => p.tags.operator === operator)
      .sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at));
    const recent = rows[0];
    const same = rows.filter(
      (p) =>
        JSON.stringify(Object.entries(p.tags).sort()) === JSON.stringify(Object.entries(recent?.tags ?? {}).sort()),
    );
    const sent = same.find((p) => p.name === 'probe.sent'),
      received = same.find((p) => p.name === 'probe.received'),
      rtt = same.find((p) => p.name === 'probe.rtt');
    const ready =
      sent?.status === 'ok' &&
      received?.status === 'ok' &&
      sent.observed_at === received.observed_at &&
      sent.value !== null &&
      received.value !== null;
    const count = ready ? Number(sent.value) : null,
      success = ready ? Number(received.value) : null;
    const rate =
      count !== null && count > 0 && success !== null && success >= 0 && success <= count
        ? ((count - success) / count) * 100
        : null;
    const engine = recent?.tags.engine;
    const latency = rtt?.status === 'ok' && rtt.value !== null ? Number(rtt.value) : null;
    operators[operator] = {
      target: recent
        ? {
            key: operator,
            name: ispLabels[operator],
            region: recent.tags.province,
            engine: engine === 'icmp_echo' ? 'icmp_echo' : 'tcp_connect',
          }
        : null,
      status: ready ? 'ok' : (recent?.status ?? 'pending'),
      ip: null,
      sampled_at: recent?.observed_at ?? null,
      error: null,
      latency,
      sent: count,
      success,
      lost: count !== null && success !== null ? count - success : null,
      loss_rate: engine === 'icmp_echo' ? rate : null,
      failure_rate: engine === 'tcp_connect' ? rate : null,
      warming_up: !ready,
    };
  }
  const networkQuality: ProbeQuality = {
    confirmed: !points.some((p) => p.name.startsWith('probe.') && p.status === 'pending'),
    operators,
  };
  const has = (prefix: string) => points.some((p) => p.name.startsWith(prefix) && p.status !== 'disabled');
  const memoryAvailable = memoryUsed !== null && memoryTotal !== null && memoryTotal > 0,
    diskAvailable = diskUsed !== null && diskTotal !== null && diskTotal > 0,
    networkAvailable = netIn !== null && netOut !== null;
  const trafficUsedGb = gib(traffic?.cycle_used_bytes ?? null);
  return {
    ...client,
    cores: client.cores,
    cpu,
    cpuAvailable: cpu !== null,
    memoryAvailable,
    diskAvailable,
    networkAvailable,
    metricsAvailable: points.some((p) => p.status === 'ok'),
    memoryGb: toGib(memoryTotal) ?? gib(client.memoryBytes),
    diskGb: toGib(diskTotal) ?? gib(client.diskBytes),
    swapGb: toGib(value('swap.total')),
    sampleTimes: {
      cpu: sampled(['cpu.usage']),
      memory: sampled(['memory.used', 'memory.total']),
      network: sampled(['network.rx.rate', 'network.tx.rate']),
    },
    sampledAt:
      points
        .map((p) => p.observed_at)
        .sort()
        .at(-1) ?? '',
    memoryUsedGb: toGib(memoryUsed),
    diskUsedGb: toGib(diskUsed),
    netIn,
    netOut,
    trafficUsedGb,
    trafficIncomplete: traffic?.cycle_incomplete ?? true,
    displayTrafficGb:
      traffic?.display.length && traffic.display.every((p) => p.status === 'ok' && p.value !== null)
        ? traffic.display.reduce((sum, p) => sum + Number(p.value), 0) / 1024 ** 3
        : null,
    displayResetAt: traffic?.display.find((p) => p.reset_at)?.reset_at ?? null,
    trafficTotalGb: client.trafficLimitBytes === null ? null : gib(client.trafficLimitBytes),
    uptimeSeconds: value('system.uptime'),
    processes: value('system.processes'),
    load: ['1', '5', '15'].map((window) => value('system.load', { window })),
    ping: { ct: operators.ct.latency, cu: operators.cu.latency, cm: operators.cm.latency },
    collection: {
      network: has('probe.'),
      cpu: has('cpu.'),
      memory: has('memory.'),
      disk: has('disk.'),
    },
    lastReportSeconds: client.lastSeenAt
      ? Math.max(0, Math.floor((Date.now() - Date.parse(client.lastSeenAt)) / 1000))
      : null,
    networkQuality,
  };
}

/** IPv6-only 客户端可展示 IPv6，但不把它写入 IPv4 资产字段。 */
export const clientAddress = (client: Pick<ClientAsset, 'ip' | 'ipv6' | 'showIpv6'>) =>
  client.ip || (client.showIpv6 ? (client.ipv6 ?? '') : '');
