import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useMemo, useState } from 'react';
import {
  type ClientSummary,
  getMonitoringHistoryApi,
  type MetricHistory,
  type MetricPoint,
  type MonitoringWindow,
  monitoringWindowKey,
} from '@/apis/monitoring';
import { type ChartSeries, seriesColor } from '@/components/charts/charts';
import { ChartPanel, Flag, StatStrip, StatTile } from '@/components/charts/panel';
import { SelectMenu } from '@/components/form/controls';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { ispLabels } from '@/services/clients/display';
import {
  byName,
  historyRows,
  millis,
  networkPair,
  num,
  pairTotal,
  percent,
  resolutionLabel,
  totalOf,
  windowLabel,
  xrayPair,
} from '@/services/monitoring/history';
import { historyAvailabilityNote } from '@/services/monitoring/model';
import { queryKeys } from '@/services/query-keys';
import { formatByteRate, formatBytes } from '@/utils/format';

type Group = 'system' | 'network' | 'probe' | 'inbound';
type Isp = 'ct' | 'cu' | 'cm';
const isps: Isp[] = ['ct', 'cu', 'cm'];
const ispColors: Record<Isp, string> = { ct: 'var(--data-sky)', cu: 'var(--data-violet)', cm: 'var(--data-teal)' };

function useGroupHistory(clientId: string, window: MonitoringWindow, group: Group, interval: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.monitoring.clientHistory(clientId, monitoringWindowKey(window), group),
    queryFn: ({ signal }) => getMonitoringHistoryApi(clientId, window, group, undefined, signal),
    enabled,
    refetchInterval: enabled && window.kind === 'preset' ? interval : false,
    refetchIntervalInBackground: false,
    staleTime: 60000,
  });
}

/** 图表脚注：覆盖不足与仍在累计的说明。 */
function historyNote(history: MetricHistory | undefined, extra?: string | false) {
  return [
    extra,
    historyAvailabilityNote(history),
    history?.incomplete && '数值为已观测样本统计；缺失处留空，部分时段覆盖不足',
    history?.provisional && '最后一个时段仍在累计',
  ]
    .filter(Boolean)
    .join('；');
}

const queryState = (query: { isPending: boolean; isError: boolean; error: Error | null; refetch: () => unknown }) => ({
  loading: query.isPending,
  error: query.isError ? (query.error?.message ?? '加载失败') : null,
  onRetry: () => void query.refetch(),
});

/* ---------------------------------------------------------------- summary */

function ClientStats({ summary }: { summary: ClientSummary | undefined }) {
  // 汇总未返回前不判断监控组开关，避免闪出「未开启」
  const groups = summary?.groups ?? { system: true, network: true, probe: true, xray: true };
  const network = networkPair(summary?.network ?? null);
  const xray = xrayPair(summary?.xray ?? null);
  const traffic = (label: string, pair: typeof network, enabled: boolean, names: [string, string]) => {
    const total = pairTotal(pair);
    const [value, unit] = total === null ? ['—', undefined] : formatBytes(total).split(' ');
    return (
      <StatTile
        label={label}
        value={value}
        unit={unit}
        badge={!enabled ? <Flag>未开启</Flag> : pair.incomplete && total !== null && <Flag tone="amber">覆盖不足</Flag>}
        foot={`↓ ${names[0]} ${formatBytes(pair.down)} · ↑ ${names[1]} ${formatBytes(pair.up)}`}
      />
    );
  };
  const usage = (label: string, stat: { avg: string; max: string | null } | null | undefined) => {
    const avg = num(stat?.avg);
    return (
      <StatTile
        label={label}
        value={avg === null ? '—' : avg.toFixed(1)}
        unit={avg === null ? undefined : '%'}
        badge={!groups.system && <Flag>未开启</Flag>}
        foot={avg === null ? '暂无系统采样' : `区间均值 · 峰值 ${stat?.max ? percent(Number(stat.max)) : '—'}`}
      />
    );
  };
  const latencies = isps.map((isp) => num(summary?.probe[isp]?.latency));
  const known = latencies.filter((value): value is number => value !== null);
  const latency = known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
  return (
    <StatStrip className="lg:grid-cols-5">
      {traffic('网卡流量', network, groups.network, ['接收', '发送'])}
      {traffic('Xray 入站流量', xray, groups.xray, ['下载', '上传'])}
      {usage('CPU', summary?.system.cpu)}
      {usage('内存', summary?.system.memory)}
      <StatTile
        label="三网延迟"
        value={latency === null ? '—' : latency.toFixed(0)}
        unit={latency === null ? undefined : 'ms'}
        badge={!groups.probe && <Flag>未开启</Flag>}
        foot={isps
          .map(
            (isp, index) =>
              `${ispLabels[isp]} ${latencies[index] === null ? '—' : Math.round(latencies[index] as number)}`,
          )
          .join(' · ')}
      />
    </StatStrip>
  );
}

/* ---------------------------------------------------------------- system */

const resourceViews = {
  compute: {
    label: 'CPU · 内存',
    columns: [
      { key: 'cpu', match: byName('cpu.usage') },
      { key: 'memory', match: byName('memory.usage') },
    ],
    series: [
      { key: 'cpu', label: 'CPU', color: seriesColor('cpu') },
      { key: 'memory', label: '内存', color: seriesColor('memory') },
    ],
  },
  storage: {
    label: '磁盘 · Swap',
    columns: [
      { key: 'disk', match: byName('disk.usage') },
      { key: 'swap', match: byName('swap.usage') },
    ],
    series: [
      { key: 'disk', label: '磁盘', color: 'var(--data-amber)' },
      { key: 'swap', label: 'Swap', color: 'var(--data-sky)' },
    ],
  },
} satisfies Record<
  string,
  {
    label: string;
    columns: { key: string; match: (p: Pick<MetricPoint, 'name' | 'tags'>) => boolean }[];
    series: ChartSeries[];
  }
>;
type ResourceView = keyof typeof resourceViews;

function ResourcePanel(props: PanelProps) {
  const [view, setView] = useState<ResourceView>('compute');
  const query = useGroupHistory(props.clientId, props.window, 'system', props.interval, props.groups.system);
  const spec = resourceViews[view];
  const rows = useMemo(() => historyRows(query.data, props.window, spec.columns), [query.data, props.window, spec]);
  const stepText = resolutionLabel(query.data?.resolution_ms);
  return (
    <ChartPanel
      key={`${view}:${monitoringWindowKey(props.window)}`}
      title="资源使用"
      note={`各时段已观测样本的平均使用率 · ${windowLabel(props.window)}${stepText ? ` · ${stepText}` : ''}`}
      actions={
        <SegmentFilter
          label="资源指标"
          value={view}
          onChange={setView}
          options={(Object.keys(resourceViews) as ResourceView[]).map((key) => ({
            value: key,
            label: resourceViews[key].label,
          }))}
        />
      }
      kind="trend"
      rows={rows}
      series={spec.series}
      format={percent}
      connectGap={view === 'storage' ? 1 : 0}
      state={props.groups.system ? queryState(query) : {}}
      empty={props.groups.system ? '此范围暂无系统采样' : '系统监控未开启，可在系统设置的监控采集中开启'}
      footnote={historyNote(query.data)}
    />
  );
}

/* ---------------------------------------------------------------- network */

type Measure = 'speed' | 'volume';
const measures = [
  { value: 'speed' as const, label: '速度' },
  { value: 'volume' as const, label: '流量' },
];

function NetworkPanel(props: PanelProps) {
  const [measure, setMeasure] = useState<Measure>('speed');
  const [selected, setSelected] = useState('');
  const query = useGroupHistory(props.clientId, props.window, 'network', props.interval, props.groups.network);
  const interfaces = useMemo(
    () =>
      [
        ...new Set(
          (query.data?.items ?? []).filter((p) => p.name === 'network.rx.delta').map((p) => p.tags.interface_id),
        ),
      ]
        .filter(Boolean)
        .sort(),
    [query.data],
  );
  const id = interfaces.includes(selected) ? selected : (interfaces[0] ?? '');
  const columns = useMemo(
    () => [
      { key: 'down', match: byName('network.rx.delta', { interface_id: id }) },
      { key: 'up', match: byName('network.tx.delta', { interface_id: id }) },
    ],
    [id],
  );
  const rows = useMemo(
    () => historyRows(query.data, props.window, columns, measure === 'speed' ? 'observed_rate' : 'sum'),
    [query.data, props.window, columns, measure],
  );
  const stepText = resolutionLabel(query.data?.resolution_ms);
  return (
    <ChartPanel
      key={`${measure}:${id}:${monitoringWindowKey(props.window)}`}
      title="网卡"
      note={`${measure === 'speed' ? '按实际观测时长计算的平均速度' : '每个时段的接收与发送增量，跨边界采样按时长分配'}${stepText ? ` · ${stepText}` : ''}`}
      actions={
        <>
          {interfaces.length > 1 && (
            <SelectMenu
              ariaLabel="选择网卡"
              value={id}
              onChange={setSelected}
              options={interfaces.map((item) => ({ value: item, label: item }))}
              className="h-7 w-36"
            />
          )}
          <SegmentFilter label="网卡指标" value={measure} onChange={setMeasure} options={measures} />
        </>
      }
      kind={measure === 'speed' ? 'trend' : 'bars'}
      rows={rows}
      series={[
        { key: 'down', label: '接收', color: seriesColor('in') },
        { key: 'up', label: '发送', color: seriesColor('out') },
      ]}
      format={measure === 'speed' ? formatByteRate : (value: number) => formatBytes(value)}
      state={props.groups.network ? queryState(query) : {}}
      empty={props.groups.network ? '此范围暂无网卡采样' : '网卡监控未开启，可在系统设置的监控采集中开启'}
      footnote={historyNote(query.data, interfaces.length === 1 && `网卡 ${id}`)}
    />
  );
}

/* ---------------------------------------------------------------- probes */

type Target = { tags: Record<string, string>; engine: string; province: string };

/** 每个运营商只取区间内最新的探测目标：不同省份或探测方式的数据不可比较。 */
function latestTargets(history: MetricHistory | undefined) {
  const targets = {} as Partial<Record<Isp, Target & { last: number }>>;
  for (const point of history?.items ?? []) {
    const isp = point.tags.operator as Isp;
    if (!isps.includes(isp)) continue;
    const t = Date.parse(point.time);
    const current = targets[isp];
    if (
      !current ||
      t > current.last ||
      (t === current.last && BigInt(point.tags.target_revision) > BigInt(current.tags.target_revision))
    ) {
      const tags = Object.fromEntries(
        ['province', 'operator', 'engine', 'target_revision'].map((key) => [key, point.tags[key]]),
      );
      targets[isp] = { tags, engine: point.tags.engine, province: point.tags.province, last: t };
    }
  }
  return targets;
}

const engineRate = (engine: string) => (engine === 'icmp_echo' ? '丢包率' : '连接失败率');

function ProbePanel(props: PanelProps) {
  const [measure, setMeasure] = useState<'latency' | 'failure'>('latency');
  const query = useGroupHistory(props.clientId, props.window, 'probe', props.interval, props.groups.probe);
  const targets = useMemo(() => latestTargets(query.data), [query.data]);
  const active = useMemo(() => isps.filter((isp) => targets[isp]), [targets]);
  const rows = useMemo(() => {
    if (measure === 'latency')
      return historyRows(
        query.data,
        props.window,
        active.map((isp) => ({ key: isp, match: byName('probe.rtt', targets[isp]?.tags) })),
      );
    const sent = historyRows(
      query.data,
      props.window,
      active.map((isp) => ({ key: isp, match: byName('probe.sent', targets[isp]?.tags) })),
      'sum',
    );
    const received = historyRows(
      query.data,
      props.window,
      active.map((isp) => ({ key: isp, match: byName('probe.received', targets[isp]?.tags) })),
      'sum',
    );
    // 按该时段实际探测次数计算；未探测的时段保持未知。
    return sent.map((row, index) => {
      const next = { ...row };
      for (const isp of active) {
        const s = row[isp];
        const r = received[index]?.[isp];
        next[isp] =
          typeof s === 'number' && s > 0 && typeof r === 'number' && r >= 0 && r <= s ? ((s - r) / s) * 100 : null;
      }
      return next;
    });
  }, [query.data, props.window, measure, targets, active]);
  const engines = new Set(active.map((isp) => targets[isp]?.engine));
  const sameEngine = engines.size === 1 ? [...engines][0] : null;
  const series = active.map((isp) => ({
    key: isp,
    label:
      measure === 'failure' && !sameEngine
        ? `${ispLabels[isp]} ${targets[isp]?.engine === 'icmp_echo' ? '丢包' : '失败'}`
        : ispLabels[isp],
    color: ispColors[isp],
  }));
  // 区间汇总：成功探测的平均延迟与按次数计算的丢包 / 失败率
  const breakdown = active.map((isp) => {
    const target = targets[isp] as Target;
    const points = (query.data?.items ?? []).filter(byName('probe.rtt', target.tags));
    const rttSum = points.reduce((sum, p) => sum + (num(p.sum) ?? 0), 0);
    const rttCount = points.reduce((sum, p) => sum + Number(p.count ?? 0), 0);
    const sent = num(totalOf(query.data, byName('probe.sent', target.tags)));
    const received = num(totalOf(query.data, byName('probe.received', target.tags)));
    return {
      isp,
      target,
      latency: rttCount ? rttSum / rttCount : null,
      rate:
        sent !== null && sent > 0 && received !== null && received <= sent ? ((sent - received) / sent) * 100 : null,
      sent,
    };
  });
  const stepMs = query.data?.resolution_ms ?? 60_000;
  // 三网探测周期上限 300s，桥接 ≤ 6 分钟空档以兼容高周期抖动及改频过渡期，长时段断采仍断开。
  const probeConnectGap = Math.max(1, Math.ceil(360_000 / stepMs));
  const stepText = resolutionLabel(query.data?.resolution_ms);
  return (
    <ChartPanel
      key={`${measure}:${monitoringWindowKey(props.window)}`}
      title="三网质量"
      note={`${
        measure === 'latency'
          ? '成功探测的平均往返时间；每个运营商取区间内最新的探测目标'
          : `按各时段实际探测次数统计的${sameEngine ? engineRate(sameEngine) : '丢包率（ICMP）/ 连接失败率（TCP）'}`
      }${stepText ? ` · ${stepText}` : ''}`}
      actions={
        <SegmentFilter
          label="三网指标"
          value={measure}
          onChange={setMeasure}
          options={[
            { value: 'latency', label: '延迟' },
            { value: 'failure', label: sameEngine ? engineRate(sameEngine).replace('连接', '') : '丢包 / 失败' },
          ]}
        />
      }
      kind="trend"
      rows={rows}
      series={series}
      format={measure === 'latency' ? millis : percent}
      pointRadius={rows.length <= 24 ? 2.5 : 0}
      connectGap={probeConnectGap}
      state={props.groups.probe ? queryState(query) : {}}
      empty={
        props.groups.probe ? '此范围暂无三网探测，请确认已配置探测省份' : '三网监控未开启，可在系统设置的监控采集中开启'
      }
      footnote={historyNote(query.data)}
      aside={
        breakdown.length > 0 && (
          <ul aria-label="三网区间汇总" className="flex flex-col gap-2 xl:flex-1">
            {breakdown.map((item) => (
              <li
                key={item.isp}
                className="relative flex min-w-0 flex-col justify-center gap-2 overflow-hidden rounded-control bg-inset py-2.5 pr-3 pl-4 shadow-[inset_0_0_0_1px_var(--line-subtle)] xl:flex-1"
              >
                <span
                  aria-hidden
                  className="absolute inset-y-2 left-0 w-[3px] rounded-r-full"
                  style={{ backgroundColor: ispColors[item.isp] }}
                />
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="text-13 font-medium text-fg">{ispLabels[item.isp]}</span>
                  <span className="ml-auto min-w-0 truncate text-11 text-fg-3 tnum">
                    {item.target.province} · {item.target.engine === 'icmp_echo' ? 'ICMP' : 'TCP'} · {item.sent ?? '—'}{' '}
                    次
                  </span>
                </span>
                <span className="flex items-end justify-between gap-3 tnum">
                  <span className="flex min-w-0 flex-col">
                    <span className="text-11 text-fg-3">平均延迟</span>
                    <span className="text-16 font-medium figure text-fg">
                      {item.latency === null ? '—' : millis(item.latency)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'inline-flex h-5 shrink-0 items-center rounded-xs px-1.5 text-11',
                      item.rate === null
                        ? 'bg-raised text-fg-3'
                        : item.rate >= 1
                          ? 'bg-amber/12 text-amber'
                          : 'bg-teal/10 text-teal',
                    )}
                  >
                    {item.target.engine === 'icmp_echo' ? '丢包' : '失败'}{' '}
                    {item.rate === null ? '—' : percent(item.rate)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}

/* ---------------------------------------------------------------- view */

type PanelProps = {
  clientId: string;
  window: MonitoringWindow;
  interval: number;
  groups: ClientSummary['groups'];
};

/**
 * 客户端：区间汇总条 → 入站与用户流量（由调用方传入）→ 资源与网卡并排 → 三网质量（整行，宽屏时汇总在图表右侧）。
 * 同一行的卡片等高对齐；各卡按需加载对应监控组。
 */
export function ClientView({
  clientId,
  window,
  interval,
  summary,
  children,
}: {
  clientId: string;
  window: MonitoringWindow;
  interval: number;
  summary: ClientSummary | undefined;
  /** Placed right after the summary strip (the inbound and user traffic panel). */
  children?: ReactNode;
}) {
  const props: PanelProps = {
    clientId,
    window,
    interval,
    groups: summary?.groups ?? { system: true, network: true, probe: true, xray: true },
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ClientStats summary={summary} />
      {children}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ResourcePanel {...props} />
        <NetworkPanel {...props} />
      </div>
      <ProbePanel {...props} />
    </div>
  );
}
