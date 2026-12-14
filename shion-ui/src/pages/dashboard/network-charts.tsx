import { ChartLineData02Icon as ChartLine, AlertCircleIcon as CircleAlert } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import type { ChartRow, ChartSeries } from '@/components/charts/charts';
import { StackedBars, seriesColor, TrendChart } from '@/components/charts/charts';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { Card } from '@/pages/dashboard/card';
import { formatBitRate, formatGiB } from '@/utils/format';

export type NetworkView = 'bandwidth' | 'traffic' | 'xray';

/** 每个视图的数据：行、是否不完整、加载与错误状态。 */
export type NetworkData = {
  rows: ChartRow[];
  incomplete?: boolean;
  loading: boolean;
  error?: boolean;
  onRetry?: () => void;
};

/** 与空 / 加载状态的 h-[232px] 一致，切换时卡片高度不跳动。 */
const CHART_HEIGHT = 232;

const views: Record<
  NetworkView,
  {
    label: string;
    note: string;
    kind: 'trend' | 'bars';
    series: ChartSeries[];
    format: (value: number) => string;
    empty: string;
  }
> = {
  bandwidth: {
    label: '带宽',
    note: '全部服务器网卡速率合计 · 近 1 小时 · 1 分钟均值',
    kind: 'trend',
    series: [
      { key: 'netIn', label: '入站', color: seriesColor('in') },
      { key: 'netOut', label: '出站', color: seriesColor('out') },
    ],
    format: formatBitRate,
    empty: '近 1 小时暂无网卡速率采样',
  },
  traffic: {
    label: '网卡流量',
    note: '全部服务器网卡收发合计 · 近 24 小时按整点汇总',
    kind: 'bars',
    series: [
      { key: 'rx', label: '接收', color: seriesColor('in') },
      { key: 'tx', label: '发送', color: seriesColor('out') },
    ],
    format: (value: number) => formatGiB(value),
    empty: '近 24 小时暂无网卡流量采样',
  },
  xray: {
    label: 'Xray 入站',
    note: '全部服务器 Xray 入站上传 / 下载合计 · 近 24 小时按整点汇总',
    kind: 'bars',
    series: [
      { key: 'down', label: '下载', color: seriesColor('in') },
      { key: 'up', label: '上传', color: seriesColor('out') },
    ],
    format: (value: number) => formatGiB(value),
    empty: '暂无 Xray 入站采样；需在系统设置开启 Xray 指标组，并为客户端发布统计配置',
  },
};

const valueAt = (row: ChartRow | undefined, key: string) =>
  typeof row?.[key] === 'number' ? (row[key] as number) : null;

function stats(rows: ChartRow[], key: string) {
  const values = rows.map((row) => valueAt(row, key)).filter((value): value is number => value !== null);
  if (!values.length) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return { total, avg: total / values.length, peak: Math.max(...values) };
}

/** 读数：每个系列一列，色条 + 大号数值 + 次要说明；悬停图表时切换为该时刻的数值。 */
function Readouts({ view, rows, cursor }: { view: NetworkView; rows: ChartRow[]; cursor: number | null }) {
  const spec = views[view];
  const hovered = cursor === null ? undefined : rows[cursor];
  let latestObserved: ChartRow | undefined;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (spec.series.some((item) => valueAt(rows[i], item.key) !== null)) {
      latestObserved = rows[i];
      break;
    }
  }
  const latest = latestObserved ?? rows.at(-1);
  const focus = hovered ?? (spec.kind === 'trend' ? latest : undefined);
  const caption = hovered
    ? hovered.full
    : spec.kind === 'trend'
      ? latest
        ? `最近 ${latest.label}`
        : '最近'
      : '24 小时合计';
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 px-4">
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        {spec.series.map((item) => {
          const s = stats(rows, item.key);
          const value = focus ? valueAt(focus, item.key) : (s?.total ?? null);
          const share =
            hovered && spec.kind === 'bars' && s && s.total > 0 && value !== null
              ? `占全天 ${Math.round((value / s.total) * 100)}%`
              : null;
          return (
            <div key={item.key} className="min-w-0">
              <dt className="flex items-center gap-1.5 text-12 text-fg-2">
                <span
                  aria-hidden="true"
                  className={cn(spec.kind === 'trend' ? 'h-[3px] w-3 rounded-full' : 'size-2 rounded-xs')}
                  style={{ backgroundColor: item.color }}
                />
                {item.label}
              </dt>
              <dd className="mt-1 flex items-baseline gap-2">
                <span className="text-20 leading-7 font-medium figure text-fg tnum">
                  {value === null ? '—' : spec.format(value)}
                </span>
                {s && (
                  <span className="text-11 text-fg-3 tnum">
                    {share ??
                      (spec.kind === 'trend'
                        ? `均值 ${spec.format(s.avg)} · 峰值 ${spec.format(s.peak)}`
                        : `峰值小时 ${spec.format(s.peak)}`)}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="h-5 shrink-0 text-12 text-fg-3 tnum" aria-live="polite">
        {caption}
      </p>
    </div>
  );
}

/** 当前视图的读数、图表与脚注；按视图重新挂载，切换时十字线复位。 */
function NetworkPane({ view, data }: { view: NetworkView; data: NetworkData }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const spec = views[view];
  const hasData = data.rows.some((row) => spec.series.some((item) => valueAt(row, item.key) !== null));
  const totals = spec.series.map((item) => {
    const s = stats(data.rows, item.key);
    return `${item.label}${s ? (spec.kind === 'trend' ? `峰值 ${spec.format(s.peak)}` : `合计 ${spec.format(s.total)}`) : '无数据'}`;
  });
  const summary = `${spec.note}：${totals.join('，')}`;
  const notes = [
    spec.kind === 'bars' && '最后一根为进行中的当前小时',
    data.incomplete && '部分客户端或时段缺少采样，展示已观测数据，不代表完整合计',
  ].filter(Boolean);

  let chart = null;
  if (data.loading && !hasData) chart = <LoadingBlock label="正在加载指标…" className="h-[232px]" />;
  else if (data.error && !hasData)
    chart = (
      <EmptyState
        framed={false}
        size="sm"
        tone="danger"
        icon={CircleAlert}
        title="指标加载失败"
        className="h-[232px]"
        action={
          data.onRetry && (
            <Button variant="outline" size="xs" onClick={data.onRetry}>
              重试
            </Button>
          )
        }
      />
    );
  else if (!hasData)
    chart = <EmptyState framed={false} size="sm" icon={ChartLine} description={spec.empty} className="h-[232px]" />;
  else
    chart =
      spec.kind === 'trend' ? (
        <TrendChart
          rows={data.rows}
          series={spec.series}
          format={spec.format}
          height={CHART_HEIGHT}
          cursor={cursor}
          onCursor={setCursor}
          summary={summary}
        />
      ) : (
        <StackedBars
          rows={data.rows}
          series={spec.series as [ChartSeries, ChartSeries]}
          format={spec.format}
          height={CHART_HEIGHT}
          maxBar={22}
          cursor={cursor}
          onCursor={setCursor}
          summary={summary}
        />
      );

  return (
    <>
      <div className="mt-3">
        <Readouts view={view} rows={data.rows} cursor={hasData ? cursor : null} />
      </div>
      <div className="px-2 pt-3 pb-1">{chart}</div>
      {data.error && hasData && (
        <div role="status" className="flex items-center gap-2 px-4 pb-3 text-12 text-amber">
          部分数据刷新失败，当前显示已取得的数据
          {data.onRetry && (
            <Button size="xs" variant="outline" onClick={data.onRetry}>
              重试
            </Button>
          )}
        </div>
      )}
      {notes.length > 0 && <p className="px-4 pb-3 text-11 text-fg-3">{notes.join(' · ')}。</p>}
    </>
  );
}

/**
 * 全网流量：一张卡片三个视图——近 1 小时带宽曲线、近 24 小时网卡流量与 Xray 入站流量柱。
 * 读数在图表上方，悬停或方向键移动时显示该时刻的数值；缺失时段保持空白，不当作 0。
 */
export function NetworkCard({
  view,
  onView,
  data,
  className,
}: {
  view: NetworkView;
  onView: (view: NetworkView) => void;
  data: NetworkData;
  className?: string;
}) {
  return (
    <Card className={cn('gap-0 p-0 pt-3.5', className)} aria-labelledby="network-card-title">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4">
        <div className="min-w-0">
          <h2 id="network-card-title" className="text-13 font-medium text-fg">
            全网流量
          </h2>
          <p className="mt-0.5 text-12 text-fg-3">{views[view].note}</p>
        </div>
        <SegmentFilter
          label="全网流量视图"
          value={view}
          onChange={onView}
          options={(Object.keys(views) as NetworkView[]).map((key) => ({ value: key, label: views[key].label }))}
        />
      </div>
      <NetworkPane key={view} view={view} data={data} />
    </Card>
  );
}
