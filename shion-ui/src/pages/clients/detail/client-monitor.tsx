import {
  ChartHistogramIcon as ChartHistogram,
  AlertCircleIcon as CircleAlert,
  CopyIcon as Copy,
  Settings02Icon as Settings2,
  SignalIcon as Signal,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { getClientMetricConfigApi, getXraySpeedHistoryApi } from '@/apis/monitoring';
import { type ChartRow, type ChartSeries, StackedBars, seriesColor, TrendChart } from '@/components/charts/charts';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { OverviewCard } from '@/pages/clients/detail/overview-card';
import { isReporting } from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { historyRefetch, type Range, rangeSpec, trafficStep } from '@/services/clients/monitoring';
import { useClientTraffic } from '@/services/clients/queries';
import { historyAvailabilityNote, metricRows, trafficColumns } from '@/services/monitoring/model';
import { useMonitoringInterval } from '@/services/monitoring/queries';
import { queryKeys } from '@/services/query-keys';
import { formatByteRate, formatDate, formatGiB } from '@/utils/format';

const xraySeries: ChartSeries[] = [
  {
    key: 'down',
    label: '下载',
    color: seriesColor('in'),
  },
  {
    key: 'up',
    label: '上传',
    color: seriesColor('out'),
  },
];

/** 全部入站按各自观测时长计算速度；每个方向独立核对序列是否齐全。 */
function useXraySpeed(id: string, range: Range) {
  const query = useQuery({
    queryKey: queryKeys.clients.xraySpeed(id, range),
    queryFn: ({ signal }) => getXraySpeedHistoryApi(id, range, signal),
    refetchInterval: historyRefetch(range),
  });
  const rows = metricRows(query.data, trafficColumns('xray.inbound'), 'observed_rate').map(({ t, values, notes }) => ({
    t,
    up: values.up,
    down: values.down,
    ...timeLabels(t, range),
    full: [timeLabels(t, range).full, ...notes].join(' · '),
  }));
  const empty = !rows.some((row) => typeof row.up === 'number' || typeof row.down === 'number');
  return {
    query,
    rows,
    empty,
  };
}
const trafficSeries: [ChartSeries, ChartSeries] = [
  {
    key: 'rx',
    label: '接收',
    color: seriesColor('in'),
  },
  {
    key: 'tx',
    label: '发送',
    color: seriesColor('out'),
  },
];
type Row = ChartRow;
function timeLabels(t: number, range: Range) {
  const date = new Date(t);
  const hm = date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const md = formatDate(date, {
    month: '2-digit',
    day: '2-digit',
  });
  return range === '7d'
    ? {
        label: md,
        full: `${md} ${hm}`,
      }
    : {
        label: hm,
        full: `${md} ${hm}`,
      };
}
const traffic = (value: number) => formatGiB(value);
function stats(rows: Row[], key: string) {
  const values = rows.map((row) => row[key]).filter((value): value is number => typeof value === 'number');
  if (!values.length) return null;
  return {
    last: typeof rows.at(-1)?.[key] === 'number' ? (rows.at(-1)?.[key] as number) : null,
    avg: values.reduce((sum, value) => sum + value, 0) / values.length,
    peak: Math.max(...values),
    sum: values.reduce((sum, value) => sum + value, 0),
  };
}

/** 图表副标题：采样粒度；采样缺口不显示警告，说明保留在悬停提示和读屏文本中。 */
function ChartNote({ note, issues }: { note: string; issues: string[] }) {
  return (
    <p className="mt-0.5 text-12 text-fg-3" title={issues.length ? issues.join('\n') : undefined}>
      {note}
      {issues.length > 0 && <span className="sr-only">：{issues.join('；')}</span>}
    </p>
  );
}

/**
 * 监控趋势卡：标题与采样说明，下方为各系列读数（滚动数值 + 均值 / 峰值），
 * 悬停或方向键移动十字线时读数切换为该时刻的数值。
 */
function MonitorChart({
  title,
  note,
  rows,
  series,
  format,
  issues,
}: {
  title: string;
  note: string;
  rows: Row[];
  series: ChartSeries[];
  format: (value: number) => string;
  issues: string[];
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const row = cursor === null ? null : rows[cursor];
  const summary = series
    .map((item) => {
      const s = stats(rows, item.key);
      return s
        ? `${item.label}当前 ${s.last === null ? '未知' : format(s.last)}，均值 ${format(s.avg)}，峰值 ${format(s.peak)}`
        : `${item.label}无数据`;
    })
    .join('；');
  return (
    <section className="flex min-w-0 flex-col bg-raised">
      <header className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <h3 className="text-13 font-medium text-fg">{title}</h3>
          <ChartNote note={note} issues={issues} />
        </div>
        <p className="flex h-5 shrink-0 items-center gap-1.5 text-12 text-fg-3 tnum" aria-live="polite">
          {row?.full}
        </p>
      </header>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3 px-4">
        {series.map((item) => {
          const s = stats(rows, item.key);
          const current = row ? row[item.key] : s?.last;
          return (
            <div key={item.key} className="min-w-0">
              <dt className="flex items-center gap-1.5 text-12 text-fg-2">
                <span
                  aria-hidden="true"
                  className="h-[3px] w-3 rounded-full"
                  style={{
                    backgroundColor: item.color,
                  }}
                />
                {item.label}
              </dt>
              <dd className="mt-1 flex items-baseline gap-2">
                <span className="text-20 leading-7 font-medium figure text-fg tnum">
                  {typeof current === 'number' ? format(current) : '—'}
                </span>
                {s && (
                  <span className="text-11 text-fg-3 tnum">
                    均值 {format(s.avg)} · 峰值 {format(s.peak)}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="px-2 pt-2 pb-2">
        <TrendChart
          rows={rows}
          series={series}
          format={format}
          cursor={cursor}
          onCursor={setCursor}
          summary={summary}
        />
      </div>
    </section>
  );
}
const bucketLabel = (step: number) =>
  step >= 3600000 ? (step === 3600000 ? '每小时' : `每 ${step / 3600000} 小时`) : `每 ${step / 60000} 分钟`;

/** 流量增量：网卡接收 / 发送的分桶增量柱状图，读数为区间合计与单桶峰值（版式与速度趋势卡一致）。 */
function TrafficChart({
  rows,
  range,
  onEdit,
  loading,
  issues,
}: {
  rows: Row[];
  range: Range;
  onEdit: () => void;
  loading: boolean;
  issues: string[];
}) {
  const rx = stats(rows, 'rx');
  const tx = stats(rows, 'tx');
  const empty = !rx && !tx;
  const note = `${bucketLabel(trafficStep(range))}${loading ? ' · 加载中' : ''}`;
  return (
    <section className="flex min-w-0 flex-col bg-raised">
      <header className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <h3 className="text-13 font-medium text-fg">流量增量</h3>
          <ChartNote note={note} issues={issues} />
        </div>
      </header>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3 px-4">
        {trafficSeries.map((item) => {
          const s = item.key === 'rx' ? rx : tx;
          return (
            <div key={item.key} className="min-w-0">
              <dt className="flex items-center gap-1.5 text-12 text-fg-2">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-xs"
                  style={{
                    backgroundColor: item.color,
                  }}
                />
                {item.label}
              </dt>
              <dd className="mt-1 flex items-baseline gap-2">
                <span className="text-20 leading-7 font-medium figure text-fg tnum">{s ? traffic(s.sum) : '—'}</span>
                {s && <span className="text-11 text-fg-3 tnum">峰值 {traffic(s.peak)}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="px-2 pt-2 pb-2">
        {empty && !loading ? (
          <EmptyState
            framed={false}
            size="sm"
            icon={ChartHistogram}
            description="该区间暂无网卡流量采样"
            className="h-[200px]"
            action={
              <Button variant="outline" size="xs" onClick={onEdit}>
                <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                调整采集策略
              </Button>
            }
          />
        ) : (
          <StackedBars
            rows={rows}
            series={trafficSeries}
            format={traffic}
            height={200}
            summary={`接收合计 ${rx ? traffic(rx.sum) : '—'}，发送合计 ${tx ? traffic(tx.sum) : '—'}`}
          />
        )}
      </div>
    </section>
  );
}

/** 监控（Companies 时间线标题栏同款切换器）：流量增量与 Xray 网络速度，接入真实采集配置。 */
export function ClientMonitor({
  server,
  onEdit,
  onInstall,
}: {
  server: Client;
  onEdit: () => void;
  onInstall: () => void;
}) {
  const [range, setRange] = useState<Range>('1h');
  const reporting = isReporting(server);
  const samples = useClientTraffic(server.id, range);
  const history = samples.data;
  const trafficRows: Row[] = (history?.traffic ?? []).map((point) => ({
    ...point,
    ...timeLabels(point.t, range),
  }));
  const xray = useXraySpeed(server.id, range);
  let body: ReactNode;
  if (samples.isPending) {
    body = <LoadingBlock label="正在加载指标…" className="min-h-56" />;
  } else if (samples.error) {
    body = (
      <EmptyState
        framed={false}
        className="min-h-56 py-10"
        tone="danger"
        icon={CircleAlert}
        title="指标加载失败"
        description={samples.error.message}
        action={
          <Button variant="outline" onClick={() => void samples.refetch()}>
            重试
          </Button>
        }
      />
    );
  } else if (server.status === 'pending') {
    body = (
      <EmptyState
        framed={false}
        className="min-h-56 py-10"
        icon={Signal}
        title="等待探针首次上报"
        description="运行安装命令后，这里会显示监控数据。"
      >
        <code className="block max-w-full truncate rounded-control bg-inset px-2.5 py-2 font-mono text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {'点击「复制安装命令」查看专属命令'}
        </code>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={onInstall}>
          <HugeiconsIcon aria-hidden="true" icon={Copy} />
          复制安装命令
        </Button>
      </EmptyState>
    );
  } else {
    const trafficIssues = [
      historyAvailabilityNote(history),
      history?.incomplete && '当前区间存在缺失或过期数据，流量为已观测值',
      history?.provisional && '最近聚合桶仍在更新',
      !reporting && '探针失联后的时段没有采样',
    ].filter((item): item is string => Boolean(item));
    const xrayIssues = [
      historyAvailabilityNote(xray.query.data),
      xray.query.data?.incomplete && '入站速度按已观测时长计算，区间覆盖不足',
    ].filter((item): item is string => Boolean(item));
    body = (
      // 两张图共用一张卡片，中间以分割线隔开（窄屏上下排列时为横线）
      <div className="grid grid-cols-1 gap-px bg-line-subtle @min-[1480px]:grid-cols-2">
        <TrafficChart
          rows={trafficRows}
          range={range}
          onEdit={onEdit}
          loading={samples.isFetching && !history}
          issues={trafficIssues}
        />
        {xray.query.error ? (
          <section className="flex min-h-72 flex-col items-center justify-center bg-raised">
            <EmptyState
              framed={false}
              size="sm"
              tone="danger"
              icon={CircleAlert}
              title="Xray 网络速度"
              description="速度数据加载失败"
              action={
                <Button variant="outline" size="xs" onClick={() => void xray.query.refetch()}>
                  重试
                </Button>
              }
            />
          </section>
        ) : (
          <MonitorChart
            title="Xray 网络速度"
            note={`全部入站 · ${bucketLabel(rangeSpec[range].step)}平均${xray.query.isPending ? ' · 加载中' : xray.empty ? ' · 暂无采样' : ''}`}
            rows={xray.rows}
            series={xraySeries}
            format={formatByteRate}
            issues={xrayIssues}
          />
        )}
      </div>
    );
  }
  return (
    <OverviewCard
      title={
        <>
          监控
          <ClientMonitoringStatus id={server.id} />
        </>
      }
      flush
      actions={
        <SegmentFilter
          label="监控时间范围"
          value={range}
          onChange={setRange}
          options={(Object.keys(rangeSpec) as Range[]).map((key) => ({
            value: key,
            label: rangeSpec[key].label,
          }))}
        />
      }
    >
      {body}
    </OverviewCard>
  );
}

/**
 * 监控配置的应用状态（紧凑行内）：已应用时只显示圆点，采集周期收进悬停提示；
 * 未应用、协议不支持、客户端停用或读取失败时才显示文字。
 */
function ClientMonitoringStatus({ id }: { id: string }) {
  const interval = useMonitoringInterval();
  const query = useQuery({
    queryKey: queryKeys.monitoring.config(id),
    queryFn: ({ signal }) => getClientMetricConfigApi(id, signal),
    refetchInterval: interval,
    staleTime: interval,
    refetchIntervalInBackground: false,
  });
  if (query.isError)
    return (
      <span role="alert" className="inline-flex items-center gap-1 text-12 font-normal text-rose">
        监控状态加载失败
        <Button size="xs" variant="ghost" onClick={() => void query.refetch()}>
          重试
        </Button>
      </span>
    );
  const cfg = query.data;
  if (!cfg) return null;
  const detail = `采速 ${cfg.speed_interval_seconds} 秒 · 上报 ${cfg.report_interval_seconds} 秒 · 用户明细${cfg.user_details ? '开启' : '关闭'}`;
  const applied = cfg.applied_revision === cfg.config_revision;
  const problem = !cfg.client_enabled
    ? '客户端已停用'
    : cfg.group_status.apply === 'unsupported'
      ? 'Agent 监控协议不支持，请配套更新'
      : applied
        ? null
        : '等待 Agent 应用监控配置';
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-12 font-normal', problem ? 'text-amber' : 'text-fg-3')}
      title={`${problem ?? 'Agent 已应用监控配置'} · ${detail}`}
      aria-live="polite"
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', problem ? 'bg-amber' : 'bg-teal')} />
      {problem ?? <span className="sr-only">Agent 已应用监控配置，{detail}</span>}
    </span>
  );
}
