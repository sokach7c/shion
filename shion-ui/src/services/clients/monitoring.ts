import type { MetricHistory, MonitoringGroups } from '@/apis/monitoring';
import { metricRows } from '@/services/monitoring/model';

export type ProbeTarget = {
  key: 'ct' | 'cu' | 'cm';
  name: string;
  region: string;
  engine: 'tcp_connect' | 'icmp_echo';
};

export type ProbeValue = {
  target: ProbeTarget | null;
  status: string;
  ip: string | null;
  sampled_at: string | null;
  error: string | null;
  latency: number | null;
  sent: number | null;
  success: number | null;
  warming_up: boolean;
  loss_rate: number | null;
  lost: number | null;
  failure_rate: number | null;
};

export type ProbeQuality = {
  confirmed: boolean;
  operators: Record<'ct' | 'cu' | 'cm', ProbeValue>;
};

export const monitoringGroups: {
  key: keyof MonitoringGroups;
  label: string;
  description: string;
  collectors: string[];
}[] = [
  {
    key: 'system',
    label: '系统资源',
    description: 'CPU、内存、Swap、磁盘、负载、运行时间和进程数。按系统周期采集，磁盘采集间隔至少 60 秒。',
    collectors: ['cpu', 'memory', 'swap', 'disk', 'load', 'uptime', 'processes'],
  },
  {
    key: 'network',
    label: '网络流量',
    description: '有效网卡的上下行累计、速度和区间流量，速度独立采样，默认排除虚拟接口。',
    collectors: ['network'],
  },
  {
    key: 'probe',
    label: '三网质量',
    description: '电信、联通、移动的逐次延迟及 ICMP 丢包率或 TCP 连接失败率，按独立探测周期采集。需配置全局目标。',
    collectors: ['probe'],
  },
  {
    key: 'xray',
    label: 'Xray 总量',
    description: '全部已发布入站的上下行累计、速度和区间流量，按速度采样周期采集，可额外开启用户入站明细。',
    collectors: ['xray_inbound'],
  },
];

/** 监控图表时间范围：默认近 1 小时（1 分钟均值），不再提供实时原始采样曲线。 */
export type Range = '1h' | '24h' | '7d';

export const rangeSpec: Record<
  Range,
  { span: number; step: 60000 | 300000 | 900000 | 1800000 | 3600000 | 7200000; label: string; note: string }
> = {
  '1h': { span: 3600000, step: 60000, label: '1 小时', note: '近 1 小时 · 1 分钟均值' },
  '24h': { span: 86400000, step: 900000, label: '24 小时', note: '近 24 小时 · 15 分钟均值' },
  '7d': { span: 604800000, step: 7200000, label: '7 天', note: '近 7 天 · 2 小时均值' },
};
/** 历史曲线刷新周期：1 小时范围每分钟一次，更长范围每 5 分钟一次。 */
export const historyRefetch = (range: Range) => (range === '1h' ? 60000 : 300000);
export function chartHistory(result: MetricHistory) {
  const columns = [
    { key: 'cpu', match: (point: { name: string }) => point.name === 'cpu.usage' },
    { key: 'memory', match: (point: { name: string }) => point.name === 'memory.usage' },
    { key: 'netIn', match: (point: { name: string }) => point.name === 'network.rx.rate' },
    { key: 'netOut', match: (point: { name: string }) => point.name === 'network.tx.rate' },
  ];
  const traffic = metricRows(
    result,
    [
      { key: 'rx', match: (point) => point.name === 'network.rx.delta' },
      { key: 'tx', match: (point) => point.name === 'network.tx.delta' },
    ],
    'sum',
  );
  const rows = metricRows(result, columns).map(({ t, values }, index) => ({
    t,
    cpu: values.cpu,
    memory: values.memory,
    netIn: values.netIn === null ? null : (values.netIn * 8) / 1e6,
    netOut: values.netOut === null ? null : (values.netOut * 8) / 1e6,
    rx: traffic[index].values.rx === null ? null : traffic[index].values.rx / 1024 ** 3,
    tx: traffic[index].values.tx === null ? null : traffic[index].values.tx / 1024 ** 3,
  }));
  return {
    points: rows,
    traffic: rows.map(({ t, rx, tx }) => ({ t, rx, tx })),
    incomplete: result.incomplete,
    provisional: result.provisional,
    resolution: result.resolution_ms,
    availability: result.availability,
  };
}
/** 流量增量的桶长：与曲线范围一致（1 小时为 1 分钟，24 小时为 15 分钟，7 天为 2 小时）。 */
export const trafficStep = (range: Range) => rangeSpec[range].step;
/** 把一段曲线均分为 count 段取平均（跳过空值），用于卡片迷你图；整段无数据时为 null。 */
export function segmentAverages(values: (number | null)[], count: number) {
  if (!values.length) return [];
  const size = values.length / count;
  return Array.from({ length: count }, (_, index) => {
    const part = values
      .slice(Math.floor(index * size), Math.floor((index + 1) * size))
      .filter((v): v is number => typeof v === 'number');
    return part.length ? part.reduce((a, b) => a + b, 0) / part.length : null;
  });
}
