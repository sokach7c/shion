import { ChartLineData02Icon as ChartLine, AlertCircleIcon as CircleAlert } from '@hugeicons/core-free-icons';
import type { ReactNode } from 'react';
import { useId, useMemo, useState } from 'react';
import type { ChartRow, ChartSeries } from '@/components/charts/charts';
import { StackedBars, TrendChart } from '@/components/charts/charts';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** 分析卡片：标题、说明与右侧操作，正文由调用方排布。 */
export function Panel({
  title,
  note,
  actions,
  bare,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  /** No card surface: for panels nested inside another card. */
  bare?: boolean;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'flex min-w-0 flex-col',
        !bare && 'rise-in rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        className,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pt-3.5">
        <div className="min-w-0">
          <h2 id={id} className="text-13 font-medium text-fg">
            {title}
          </h2>
          {note && <p className="mt-0.5 text-12 text-pretty text-fg-3">{note}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={cn('flex min-w-0 flex-1 flex-col', bodyClassName)}>{children}</div>
    </section>
  );
}

/** 横排指标条：等分格子，格间 1px 分隔。 */
export function StatStrip({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <dl
      className={cn(
        'grid grid-cols-2 overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)] lg:grid-cols-4 [&>*]:shadow-[inset_-1px_-1px_0_var(--line-subtle)]',
        className,
      )}
    >
      {children}
    </dl>
  );
}

/** 指标格：标签（可带状态标记）、主值与单位、底部说明；未知值显示 —。 */
export function StatTile({
  label,
  value,
  unit,
  badge,
  foot,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  badge?: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3.5">
      <dt className="flex min-w-0 items-center gap-2">
        <span className="truncate mono-label text-fg-3">{label}</span>
        {badge}
      </dt>
      <dd className="flex min-h-7 min-w-0 items-baseline gap-1 text-20 leading-7 font-medium figure text-fg tnum">
        <span className="truncate">{value}</span>
        {unit && <span className="truncate text-12 font-normal text-fg-3">{unit}</span>}
      </dd>
      {foot && <dd className="truncate text-12 text-fg-3 tnum">{foot}</dd>}
    </div>
  );
}

/** 小标记：不完整、未开启等状态。 */
export function Flag({ tone = 'muted', children }: { tone?: 'muted' | 'amber'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-xs px-1.5 text-11',
        tone === 'amber' ? 'bg-amber/12 text-amber' : 'bg-inset text-fg-3',
      )}
    >
      {children}
    </span>
  );
}

const valueAt = (row: ChartRow | undefined, key: string) =>
  typeof row?.[key] === 'number' ? (row[key] as number) : null;

function stats(rows: ChartRow[], key: string) {
  const values = rows.map((row) => valueAt(row, key)).filter((value): value is number => value !== null);
  if (!values.length) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return { total, avg: total / values.length, peak: Math.max(...values), last: values.at(-1) ?? null };
}

type ChartState = { loading?: boolean; error?: string | null; onRetry?: () => void };

/**
 * 图表卡片：上方为各系列读数（趋势图显示最新值与均值 / 峰值，柱图显示区间合计与单桶峰值），
 * 悬停或方向键移动时读数切换为该时刻的数值；加载、失败、无数据各有占位，高度不跳动。
 * 切换数据源时由调用方更换 `key`，十字线随之复位。
 */
export function ChartPanel({
  title,
  note,
  actions,
  kind,
  rows,
  series,
  format,
  state = {},
  empty,
  footnote,
  height = 220,
  pointRadius = 0,
  connectGap = 0,
  className,
  toolbar,
  aside,
  bare,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  /** Full-width row between the header and the readouts (e.g. an object selector). */
  toolbar?: ReactNode;
  kind: 'trend' | 'bars';
  rows: ChartRow[];
  series: ChartSeries[];
  format: (value: number) => string;
  state?: ChartState;
  empty: ReactNode;
  footnote?: ReactNode;
  height?: number;
  pointRadius?: number;
  connectGap?: number;
  className?: string;
  /** Side column next to the readouts and chart on wide screens (below them otherwise), e.g. a breakdown. */
  aside?: ReactNode;
  /** No card surface (nested inside another card). */
  bare?: boolean;
  /** Extra content between the chart and the footnote. */
  children?: ReactNode;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  // 汇总只随数据变化；悬停只改变读数，不重新遍历全部样本。
  const { hasData, latest, perSeries, summary } = useMemo(() => {
    const perSeries = series.map((item) => stats(rows, item.key));
    let latestObserved: ChartRow | undefined;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (series.some((item) => valueAt(rows[i], item.key) !== null)) {
        latestObserved = rows[i];
        break;
      }
    }
    return {
      hasData: perSeries.some((s) => s !== null),
      latest: latestObserved ?? rows.at(-1),
      perSeries,
      summary: series
        .map((item, index) => {
          const s = perSeries[index];
          if (!s) return `${item.label}无数据`;
          return kind === 'trend'
            ? `${item.label}最新 ${s.last === null ? '未知' : format(s.last)}，均值 ${format(s.avg)}，峰值 ${format(s.peak)}`
            : `${item.label}合计 ${format(s.total)}，单桶峰值 ${format(s.peak)}`;
        })
        .join('；'),
    };
  }, [rows, series, kind, format]);
  const hovered = hasData && cursor !== null ? rows[cursor] : undefined;
  const caption = hovered ? hovered.full : kind === 'trend' ? (latest ? `最新 ${latest.label}` : '最新') : '区间合计';

  let chart: ReactNode;
  if (state.loading && !hasData) chart = <LoadingBlock label="正在加载…" className="min-h-0" />;
  else if (state.error && !hasData)
    chart = (
      <EmptyState
        framed={false}
        size="sm"
        tone="danger"
        icon={CircleAlert}
        description={state.error}
        action={
          state.onRetry && (
            <Button variant="outline" size="xs" onClick={state.onRetry}>
              重试
            </Button>
          )
        }
      />
    );
  else if (!hasData) chart = <EmptyState framed={false} size="sm" icon={ChartLine} description={empty} />;
  else
    chart =
      kind === 'trend' ? (
        <TrendChart
          rows={rows}
          series={series}
          format={format}
          height={height}
          pointRadius={pointRadius}
          connectGap={connectGap}
          cursor={cursor}
          onCursor={setCursor}
          summary={summary}
        />
      ) : (
        <StackedBars
          rows={rows}
          series={series as [ChartSeries, ChartSeries]}
          format={format}
          height={height}
          maxBar={20}
          cursor={cursor}
          onCursor={setCursor}
          summary={summary}
        />
      );

  return (
    <Panel title={title} note={note} actions={actions} bare={bare} className={className}>
      {toolbar && <div className="mt-3 min-w-0">{toolbar}</div>}
      <div className={cn('min-w-0', aside && 'grid xl:grid-cols-[minmax(0,1fr)_19rem]')}>
        <div className="min-w-0">
          <div className="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 px-4">
            <dl className="flex min-w-0 flex-wrap gap-x-8 gap-y-3">
              {series.map((item, index) => {
                const s = perSeries[index];
                const value = hovered
                  ? valueAt(hovered, item.key)
                  : kind === 'trend'
                    ? (s?.last ?? null)
                    : (s?.total ?? null);
                return (
                  <div key={item.key} className="min-w-0">
                    <dt className="flex items-center gap-1.5 text-12 text-fg-2">
                      <span
                        aria-hidden="true"
                        className={cn(kind === 'trend' ? 'h-[3px] w-3 rounded-full' : 'size-2 rounded-xs')}
                        style={{ backgroundColor: item.color }}
                      />
                      {item.label}
                    </dt>
                    <dd className="mt-1 flex items-baseline gap-2">
                      <span className="text-20 leading-7 font-medium figure text-fg tnum">
                        {value === null ? '—' : format(value)}
                      </span>
                      {s && !hovered && (
                        <span className="text-11 text-fg-3 tnum">
                          {kind === 'trend'
                            ? `均值 ${format(s.avg)} · 峰值 ${format(s.peak)}`
                            : `单桶峰值 ${format(s.peak)}`}
                        </span>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="h-5 max-w-full shrink-0 truncate text-12 text-fg-3 tnum" aria-live="polite">
              {caption}
            </p>
          </div>
          <div className="flex items-center justify-center px-2 pt-3 pb-1" style={{ minHeight: height + 8 }}>
            {/* 加载 → 图表、切换指标时淡入，曲线由图表自身描出。 */}
            <div key={hasData ? 'chart' : 'state'} className="w-full min-w-0 fade-in motion-reduce:animate-none">
              {chart}
            </div>
          </div>
          {state.error && hasData && (
            <div role="status" className="flex items-center gap-2 px-4 pb-3 text-12 text-amber">
              刷新失败，当前显示上次查询结果
              {state.onRetry && (
                <Button size="xs" variant="outline" onClick={state.onRetry}>
                  重试
                </Button>
              )}
            </div>
          )}
        </div>
        {aside && (
          // 宽屏时侧栏与图表同高：内容可用 flex-1 撑满。
          <div className="flex min-w-0 flex-col px-4 pb-3 xl:mt-3 xl:border-l xl:border-line-subtle xl:pl-4">
            {aside}
          </div>
        )}
      </div>
      {children}
      {footnote && <p className="px-4 pb-3 text-11 text-pretty text-fg-3">{footnote}</p>}
    </Panel>
  );
}
