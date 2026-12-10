import { ArrowDown01Icon as ArrowDown, ArrowUp01Icon as ArrowUp } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { getXrayMetricHistoryApi, xraySpan } from '@/apis/monitoring';
import { resetXrayMetricsApi, type XrayMetricObject } from '@/apis/xray';
import { type ChartRow, seriesColor, TrendChart } from '@/components/charts/charts';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { historyAvailabilityNote, metricRows, trafficColumns, xrayMetricStatuses } from '@/services/monitoring/model';
import { queryKeys } from '@/services/query-keys';
import { formatByteRate, formatBytes, formatDate, formatDateTime } from '@/utils/format';

type Range = 'hour' | 'day' | 'week';
const spans: Record<
  Range,
  {
    span: number;
    step: number;
    label: string;
    note: string;
  }
> = {
  hour: {
    ...xraySpan['1h'],
    label: '1 小时',
    note: '近 1 小时 · 每分钟平均速度',
  },
  day: {
    ...xraySpan['24h'],
    label: '24 小时',
    note: '近 24 小时 · 15 分钟平均速度',
  },
  week: {
    ...xraySpan['7d'],
    label: '7 天',
    note: '近 7 天 · 2 小时平均速度',
  },
};
const rangeOptions = (Object.keys(spans) as Range[]).map((value) => ({
  value,
  label: spans[value].label,
}));
const series = [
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
const rate = formatByteRate;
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
  return range === 'week'
    ? {
        label: md,
        full: `${md} ${hm}`,
      }
    : {
        label: hm,
        full: `${md} ${hm}`,
      };
}

/** 单个入站按实际观测时长计算速度，缺失样本保持未知。 */
function useInboundSpeed(id: string, item: XrayMetricObject, range: Range) {
  const query = useQuery({
    queryKey: queryKeys.xrayMetrics.history(id, item.id, range),
    queryFn: ({ signal }) => getXrayMetricHistoryApi(id, item, range, signal),
    refetchInterval: range === 'hour' ? 30000 : range === 'day' ? 60000 : 300000,
  });
  const rows = metricRows(query.data, trafficColumns('xray.inbound'), 'observed_rate').map(({ t, values, notes }) => ({
    t,
    up: values.up,
    down: values.down,
    ...timeLabels(t, range),
    full: [timeLabels(t, range).full, ...notes].join(' · '),
  }));
  return {
    query,
    rows,
  };
}
type Stats = {
  avg: number;
  peak: number;
  peakAt: string;
} | null;
function statsOf(rows: ChartRow[], key: 'up' | 'down'): Stats {
  let sum = 0;
  let count = 0;
  let peak = -1;
  let peakAt = '';
  for (const row of rows) {
    const value = row[key];
    if (typeof value !== 'number') continue;
    sum += value;
    count += 1;
    if (value > peak) {
      peak = value;
      peakAt = String(row.full ?? '');
    }
  }
  return count
    ? {
        avg: sum / count,
        peak,
        peakAt,
      }
    : null;
}

/** 读数格：系列色竖条 + 方向图标、当前值，下方为区间均值与峰值（含峰值时刻）。 */
function Reading({
  icon,
  label,
  value,
  color,
  stats,
}: {
  icon: typeof ArrowUp;
  label: string;
  value: string;
  color: string;
  stats: Stats;
}) {
  return (
    <div className="relative flex min-w-0 flex-col gap-0.5 pl-3">
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0 w-[3px] rounded-full"
        style={{
          backgroundColor: color,
        }}
      />
      <dt className="flex items-center gap-1 text-12 text-fg-3">
        <HugeiconsIcon
          icon={icon}
          className="size-3.5"
          style={{
            color,
          }}
          strokeWidth={2}
          aria-hidden="true"
        />
        {label}
      </dt>
      <dd className="truncate text-16 leading-7 font-medium text-fg tnum">{value}</dd>
      <dd className="truncate text-11 text-fg-3 tnum" title={stats ? `峰值时刻 ${stats.peakAt}` : undefined}>
        {stats ? `均值 ${rate(stats.avg)} · 峰值 ${rate(stats.peak)}` : '区间内暂无有效采样'}
      </dd>
    </div>
  );
}

/** 入站速度面板：当前（或悬停时刻）上下行速度与展示累计，下方为可切换区间的速度曲线。 */
export function MetricHistory({ id, item }: { id: string; item: XrayMetricObject }) {
  const [range, setRange] = useState<Range>('hour');
  const [cursor, setCursor] = useState<number | null>(null);
  const cache = useQueryClient();
  const { query, rows } = useInboundSpeed(id, item, range);
  const hovered = cursor === null ? null : rows[cursor];
  const ok = item.status === 'ok';
  const current = {
    up: hovered ? (hovered.up as number | null) : ok && item.uplink_rate !== null ? Number(item.uplink_rate) : null,
    down: hovered
      ? (hovered.down as number | null)
      : ok && item.downlink_rate !== null
        ? Number(item.downlink_rate)
        : null,
  };
  const sampled = rows.filter((row) => typeof row.up === 'number' || typeof row.down === 'number').length;
  const empty = sampled === 0;
  const downStats = statsOf(rows, 'down');
  const upStats = statsOf(rows, 'up');
  const resetting = useMutation({
    mutationFn: () => resetXrayMetricsApi(id, item),
    onSuccess: async () => {
      await cache.invalidateQueries({
        queryKey: queryKeys.xrayMetrics.summary(id),
      });
      toast.success('展示基线已重置');
    },
  });
  const busy = resetting.isPending;
  const reset = () => resetting.mutateAsync().catch(() => undefined);
  return (
    <section
      aria-label="入站速度"
      className="flex min-w-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
    >
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3">
        <div className="min-w-0">
          <h4 className="flex items-center gap-2 text-13 font-medium text-fg">
            速度
            {!ok && <span className="text-12 font-normal text-fg-3">{xrayMetricStatuses[item.status] ?? '未知'}</span>}
          </h4>
          <p className="mt-0.5 text-12 text-fg-3 tnum">
            {hovered ? hovered.full : spans[range].note}
            {!hovered && query.isPending
              ? ' · 加载中'
              : !hovered && empty
                ? ' · 暂无采样'
                : !hovered && sampled < rows.length
                  ? ` · ${sampled} / ${rows.length} 个时段有采样`
                  : ''}
          </p>
        </div>
        <SegmentFilter
          label="速度区间"
          value={range}
          onChange={(next) => {
            setCursor(null);
            setRange(next);
          }}
          options={rangeOptions}
        />
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 pt-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <Reading
          icon={ArrowDown}
          label={hovered ? '下载' : '当前下载'}
          value={rate(current.down)}
          color={series[0].color}
          stats={downStats}
        />
        <Reading
          icon={ArrowUp}
          label={hovered ? '上传' : '当前上传'}
          value={rate(current.up)}
          color={series[1].color}
          stats={upStats}
        />
        <div className="col-span-2 flex min-w-0 flex-col gap-0.5 border-t border-line-subtle pt-3 sm:col-span-1 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
          <dt className="text-12 text-fg-3">展示累计</dt>
          <dd className="flex min-w-0 flex-col text-13 leading-6 text-fg tnum">
            <span className="truncate">↓ {formatBytes(item.downlink)}</span>
            <span className="truncate">↑ {formatBytes(item.uplink)}</span>
          </dd>
        </div>
      </dl>

      <div className="px-2 pt-2">
        {query.isError ? (
          <div role="alert" className="flex h-[180px] items-center justify-center gap-2 text-12 text-rose">
            曲线加载失败
            <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          <TrendChart
            summary={`入站 ${item.tag} 上下行速度`}
            rows={rows}
            series={series}
            format={(n) => rate(n)}
            height={180}
            cursor={cursor}
            onCursor={setCursor}
          />
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle bg-inset/40 px-4 py-2 text-12 text-fg-3">
        <span className={cn('min-w-0 truncate tnum')}>
          {historyAvailabilityNote(query.data)}
          {query.data?.incomplete ? ' 已观测数据，历史覆盖不足 · ' : ''}
          {query.data?.provisional ? '当前聚合桶暂定 · ' : ''}
          累计起点 {item.since ? formatDateTime(item.since) : '等待采样'}
        </span>
        <ConfirmPopover
          title="重置展示累计？"
          description="仅更新此入站上下行的展示起点，保留历史曲线、月流量和套餐账本。"
          confirmText="重置展示"
          onConfirm={reset}
          trigger={
            <Button size="xs" variant="ghost" disabled={busy || !ok}>
              重置展示累计
            </Button>
          }
        />
      </footer>
    </section>
  );
}
