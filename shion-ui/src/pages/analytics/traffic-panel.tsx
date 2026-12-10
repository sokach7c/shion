import { ArrowDown01Icon as ChevronDown, UserMultiple02Icon as Users } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  getMonitoringHistoryApi,
  getUserTrafficApi,
  type MetricHistory,
  type MonitoringWindow,
  monitoringWindowKey,
  type UserTraffic,
  type UserTrafficQuery,
} from '@/apis/monitoring';
import { getXrayMetricSummaryApi } from '@/apis/xray';
import { type ChartRow, type ChartSeries, TrendChart } from '@/components/charts/charts';
import { Panel } from '@/components/charts/panel';
import { LoadingBlock } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { TableSearch, toolbarChipClass } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover } from '@/components/ui/popover';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import {
  byName,
  columnValues,
  type MetricColumn,
  mergeRows,
  num,
  pairTotal,
  resolutionLabel,
  sumBytes,
  totalOf,
  windowLabel,
} from '@/services/monitoring/history';
import { historyAvailabilityNote } from '@/services/monitoring/model';
import { queryKeys } from '@/services/query-keys';
import { formatByteRate, formatBytes } from '@/utils/format';

/**
 * 单个客户端的 Xray 入站与用户流量合在一张图：虚线为入站合计，默认每位用户一条曲线；右上角的用户筛选与
 * 下方排行都可增减显示的用户。用户曲线按客户端一次取回全部用户 × 入站序列，再按用户合并。
 */

/** 排行与用户名称取流量前 100 条用户 × 入站记录（接口上限）。 */
const PAGE = 100;
const palette = [
  'var(--data-sky)',
  'var(--data-violet)',
  'var(--data-teal)',
  'var(--data-amber)',
  'var(--data-rose)',
  'var(--data-lime)',
  'var(--accent)',
  'var(--fg-2)',
];
const ALL = '';
type Measure = 'volume' | 'speed';

const rowTotal = (row: UserTraffic) =>
  num(pairTotal({ down: row.downlink, up: row.uplink, incomplete: row.incomplete }));
const share = (part: number, whole: number) => `${((part / whole) * 100).toFixed(part / whole >= 0.1 ? 0 : 1)}%`;
const userColumn = (inboundId: string): MetricColumn => ({
  key: 'v',
  match: (point) =>
    (point.name === 'xray.user_inbound.downlink.delta' || point.name === 'xray.user_inbound.uplink.delta') &&
    (!inboundId || point.tags.object_id === inboundId),
});
/** 前 8 位用数据色，其后按黄金角分布色相，颜色按用户在排行中的位置固定。 */
const colorAt = (index: number) =>
  index < palette.length ? palette[index] : `oklch(0.7 0.13 ${Math.round((index * 137.5) % 360)})`;
const inboundColumn = (inboundId: string): MetricColumn => ({
  key: 'v',
  match: (point) =>
    (point.name === 'xray.inbound.downlink.delta' || point.name === 'xray.inbound.uplink.delta') &&
    (!inboundId || point.tags.object_id === inboundId),
});
/** 采样正常或等待首个采样的入站，无数据即为 0；采集关闭、失败、过期等保持未知。 */
const zeroable = (status: string | null) => status === null || status === 'ok' || status === 'pending';

/** 把客户端的用户明细历史按 user_id 拆开，每位用户只保留自己的序列，避免每次取值都遍历全部用户。 */
function splitByUser(history: MetricHistory | undefined) {
  const result = new Map<string, MetricHistory>();
  if (!history) return result;
  const part = (id: string) => {
    let value = result.get(id);
    if (!value) {
      value = { ...history, items: [], availability: [] };
      result.set(id, value);
    }
    return value;
  };
  for (const point of history.items) if (point.tags.user_id) part(point.tags.user_id).items.push(point);
  for (const item of history.availability) if (item.tags.user_id) part(item.tags.user_id).availability.push(item);
  return result;
}

/** 同一用户在范围内的全部入站记录，按用户合并；仅出现在历史中的用户没有排行记录（rows 为空）。 */
type UserLine = {
  id: string;
  name: string;
  username: string;
  rows: UserTraffic[];
  total: number | null;
  down: string | null;
  up: string | null;
  rate: number | null;
  status: string;
  incomplete: boolean;
};

function groupUsers(items: UserTraffic[]): UserLine[] {
  const byUser = new Map<string, UserTraffic[]>();
  for (const item of items) byUser.set(item.user_id, [...(byUser.get(item.user_id) ?? []), item]);
  return [...byUser.values()]
    .map((rows) => {
      const first = rows[0];
      const totals = rows.map(rowTotal);
      const sampled = rows.filter((row) => row.status === 'ok');
      return {
        id: first.user_id,
        name: first.nickname || first.username,
        username: first.username,
        rows: [...rows].sort((a, b) => (rowTotal(b) ?? -1) - (rowTotal(a) ?? -1)),
        total: totals.every((value) => value === null) ? null : totals.reduce<number>((sum, v) => sum + (v ?? 0), 0),
        down: sumBytes(rows.map((row) => row.downlink)),
        up: sumBytes(rows.map((row) => row.uplink)),
        rate: sampled.length
          ? sampled.reduce((sum, row) => sum + (num(row.downlink_rate) ?? 0) + (num(row.uplink_rate) ?? 0), 0)
          : null,
        status: sampled.length ? 'ok' : first.status,
        incomplete: rows.some((row) => row.incomplete),
      };
    })
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
}

/* ---------------------------------------------------------------- inbound picker */

type InboundOption = { id: string; label: string; status: string | null; total: number | null };

/**
 * 入站选择条：横向排列的选择卡，「全部入站」在首位，其余按区间流量降序；左右方向键移动并选中，窄屏横向滚动。
 */
function InboundPicker({
  options,
  value,
  grand,
  zero,
  onChange,
}: {
  options: InboundOption[];
  value: string;
  grand: number | null;
  zero: boolean;
  onChange: (id: string) => void;
}) {
  const totalOfItem = (item: InboundOption) => item.total ?? (zero && zeroable(item.status) ? 0 : null);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const ids = [ALL, ...options.map((item) => item.id)];
  function onKeyDown(event: KeyboardEvent) {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = ids[(ids.indexOf(value) + delta + ids.length) % ids.length];
    onChange(next);
    refs.current.get(next)?.focus();
  }
  const tile = (id: string, label: ReactNode, total: number | null, ratio: number | null, title?: string) => {
    const on = value === id;
    return (
      // biome-ignore lint/a11y/useSemanticElements: 卡片式单选，沿用 button + role=radio 的 ARIA 模式
      <button
        key={id || 'all'}
        ref={(node) => {
          if (node) refs.current.set(id, node);
          else refs.current.delete(id);
        }}
        type="button"
        role="radio"
        aria-checked={on}
        tabIndex={on ? 0 : -1}
        title={title}
        onClick={() => onChange(id)}
        className={cn(
          'flex w-40 shrink-0 pressable snap-start flex-col gap-1 rounded-control px-3 py-2 text-left transition-[background-color,box-shadow] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
          on
            ? 'bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_55%,transparent)]'
            : 'bg-inset shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:shadow-[inset_0_0_0_1px_var(--line)]',
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-12">{label}</span>
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-13 font-medium text-fg tnum">{formatBytes(total)}</span>
          {ratio !== null && <span className="text-11 text-fg-3 tnum">{Math.round(ratio * 100)}%</span>}
        </span>
        <span aria-hidden className="h-1 overflow-hidden rounded-full bg-track">
          <span
            className="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${(ratio ?? (id === ALL ? 1 : 0)) * 100}%` }}
          />
        </span>
      </button>
    );
  };
  return (
    <div
      role="radiogroup"
      aria-label="选择入站"
      onKeyDown={onKeyDown}
      className="flex snap-x [scrollbar-width:thin] gap-2 overflow-x-auto px-4 pb-1"
    >
      {tile(
        ALL,
        <>
          <span className="font-medium text-fg">全部入站</span>
          <span className="ml-auto text-11 text-fg-3 tnum">{options.length} 个</span>
        </>,
        grand,
        null,
      )}
      {options.map((item) => {
        const total = totalOfItem(item);
        return tile(
          item.id,
          <>
            <span
              aria-hidden
              className={cn('size-1.5 shrink-0 rounded-full', item.status === 'ok' ? 'bg-teal' : 'bg-fg-4')}
            />
            <span className="min-w-0 flex-1 truncate text-fg-2">{item.label}</span>
          </>,
          total,
          total !== null && grand ? total / grand : null,
          `${item.label}${item.status && item.status !== 'ok' ? ` · 采集状态 ${item.status}` : ''}`,
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- user filter */

/** 卡片右上角的用户筛选：默认全部用户，可搜索、逐个勾选或一键全选 / 清空。 */
function UserFilter({
  lines,
  colors,
  picked,
  onChange,
}: {
  lines: UserLine[];
  colors: Map<string, string>;
  /** null 为全部用户。 */
  picked: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const chosen = new Set(picked ?? lines.map((line) => line.id));
  const count = lines.filter((line) => chosen.has(line.id)).length;
  const keyword = query.trim().toLowerCase();
  const visible = keyword
    ? lines.filter((line) => `${line.name} ${line.username}`.toLowerCase().includes(keyword))
    : lines;
  const toggle = (id: string) => {
    const next = lines.map((line) => line.id).filter((item) => (item === id ? !chosen.has(id) : chosen.has(item)));
    onChange(next.length === lines.length ? null : next);
  };
  const label = picked === null ? '全部用户' : count === 0 ? '未选用户' : `${count} 位用户`;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      side="bottom"
      align="end"
      ariaLabel="筛选用户"
      className="flex w-72 flex-col p-0"
      trigger={
        <button type="button" className={cn(toolbarChipClass, 'text-fg-2')} disabled={!lines.length}>
          <HugeiconsIcon aria-hidden="true" icon={Users} strokeWidth={1.75} className="size-3.5" />
          <span className="tnum">{label}</span>
          <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.75} className="size-3 text-fg-3" />
        </button>
      }
    >
      <div className="border-b border-line-subtle p-2">
        <TableSearch
          value={query}
          onChange={setQuery}
          label="搜索用户"
          placeholder="搜索用户名或昵称"
          shortcut={false}
          className="w-full"
        />
      </div>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: wraps a Base UI checkbox, which renders its own input */}
      <label className="flex h-9 shrink-0 cursor-default items-center gap-2.5 border-b border-line-subtle px-3 text-13 text-fg hover:bg-hover">
        <Checkbox
          checked={picked === null}
          indeterminate={picked !== null && count > 0}
          onCheckedChange={(checked) => onChange(checked ? null : [])}
        />
        <span className="flex-1">全部用户</span>
        <span className="text-12 text-fg-3 tnum">
          {count} / {lines.length}
        </span>
      </label>
      <ul className="max-h-72 overflow-y-auto overscroll-contain p-1">
        {visible.map((line) => (
          <li key={line.id}>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: wraps a Base UI checkbox, which renders its own input */}
            <label className="flex h-8 cursor-default items-center gap-2.5 rounded-control px-2 text-13 text-fg hover:bg-hover">
              <Checkbox checked={chosen.has(line.id)} onCheckedChange={() => toggle(line.id)} />
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: colors.get(line.id) }}
              />
              <span className="min-w-0 flex-1 truncate">{line.name}</span>
              <span className="shrink-0 text-12 text-fg-3 tnum">{formatBytes(line.total)}</span>
            </label>
          </li>
        ))}
        {!visible.length && <li className="px-2 py-6 text-center text-12 text-fg-3">没有匹配的用户</li>}
      </ul>
    </Popover>
  );
}

/* ---------------------------------------------------------------- top users */

/** 排行侧栏显示的用户数。 */
const TOP_USERS = 5;

/** 图表右侧的流量前 5 位：只读列表，颜色与图中曲线一致。 */
function TopUsers({ lines, colors, grand }: { lines: UserLine[]; colors: Map<string, string>; grand: number | null }) {
  return (
    <ol aria-label={`流量前 ${TOP_USERS} 位用户`} className="flex flex-col">
      {lines.slice(0, TOP_USERS).map((line, index) => (
        <li
          key={line.id}
          className="grid grid-cols-[1rem_minmax(0,1fr)_auto_2.5rem] items-center gap-x-2 rounded-control px-2 py-2"
        >
          <span className={cn('text-11 font-medium tnum', index < 3 ? 'text-accent-text' : 'text-fg-3')}>
            {index + 1}
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: colors.get(line.id) ?? 'var(--fg-4)' }}
            />
            <span className="min-w-0 truncate text-12 text-fg" title={line.username}>
              {line.name}
            </span>
          </span>
          <span className="text-12 font-medium text-fg tnum">
            {formatBytes(line.total)}
            {line.incomplete && line.total !== null && <span className="ml-0.5 text-amber">*</span>}
          </span>
          <span className="text-right text-11 text-fg-3 tnum">
            {line.total !== null && grand ? share(line.total, grand) : ''}
          </span>
        </li>
      ))}
    </ol>
  );
}

/* ---------------------------------------------------------------- panel */

export type TrafficScope = { inboundId: string; userId: string };

/** 图例最多列出的用户数；其余用户仍在图中，悬停时按该时刻数值排序。 */
const LEGEND_USERS = 8;

const pointValue = (row: ChartRow | undefined, key: string) =>
  typeof row?.[key] === 'number' ? (row[key] as number) : null;

export function TrafficPanel({
  clientId,
  window,
  interval,
  historyInterval,
  xray,
  userDetails,
  scope,
  onScope,
}: {
  clientId: string;
  window: MonitoringWindow;
  interval: number;
  historyInterval: number;
  /** 客户端的 Xray 监控组是否开启。 */
  xray: boolean;
  /** 用户明细是否开启（未知时按开启处理）。 */
  userDetails: boolean;
  scope: TrafficScope;
  onScope: (values: Partial<TrafficScope>) => void;
}) {
  const [measure, setMeasure] = useState<Measure>('volume');
  /** 图中显示的用户；null 为全部用户（默认）。 */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const { inboundId, userId } = scope;
  const field = measure === 'speed' ? 'observed_rate' : 'sum';
  const windowKey = monitoringWindowKey(window);
  const live = window.kind === 'preset';

  // 入站合计与选择条
  const inboundHistory = useQuery({
    queryKey: queryKeys.monitoring.clientHistory(clientId, windowKey, 'inbound'),
    queryFn: ({ signal }) => getMonitoringHistoryApi(clientId, window, 'inbound', undefined, signal),
    enabled: xray,
    refetchInterval: live ? historyInterval : false,
    refetchIntervalInBackground: false,
    staleTime: 60000,
  });
  const inboundSummary = useQuery({
    queryKey: queryKeys.xrayMetrics.summary(clientId),
    queryFn: ({ signal }) => getXrayMetricSummaryApi(clientId, signal),
    enabled: xray,
    staleTime: 60000,
  });
  const options = useMemo<InboundOption[]>(() => {
    const known = new Map((inboundSummary.data?.items ?? []).map((item) => [item.id, item]));
    const ids = new Set([
      ...known.keys(),
      ...(inboundHistory.data?.items ?? []).map((point) => point.tags.object_id).filter(Boolean),
    ]);
    return [...ids]
      .map((id) => {
        const down = totalOf(inboundHistory.data, byName('xray.inbound.downlink.delta', { object_id: id }));
        const up = totalOf(inboundHistory.data, byName('xray.inbound.uplink.delta', { object_id: id }));
        const item = known.get(id);
        return {
          id,
          label: item ? item.tag || id : `已移除的入站 ${id}`,
          status: item?.status ?? null,
          total: num(sumBytes([down, up])),
        };
      })
      .sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
  }, [inboundHistory.data, inboundSummary.data]);
  const inbound = inboundId && options.some((item) => item.id === inboundId) ? inboundId : ALL;
  const zero =
    xray &&
    inboundHistory.isSuccess &&
    inboundSummary.isSuccess &&
    !historyAvailabilityNote(inboundHistory.data) &&
    (inbound === ALL || zeroable(options.find((item) => item.id === inbound)?.status ?? null));
  const grand =
    zero || options.some((item) => item.total !== null)
      ? options.reduce((sum, item) => sum + (item.total ?? 0), 0)
      : null;

  // 用户排行：按流量排序的用户 × 入站记录，按用户合并
  const request: UserTrafficQuery = {
    scope: { clientId, inboundId: inboundId || undefined, userId: userId || undefined },
    window,
    search: '',
    sort: 'traffic',
    offset: 0,
    limit: PAGE,
  };
  const users = useQuery({
    queryKey: queryKeys.monitoring.users(request),
    queryFn: ({ signal }) => getUserTrafficApi(request, signal),
    refetchInterval: live ? interval : false,
    refetchIntervalInBackground: false,
    staleTime: interval,
    placeholderData: (previous) => previous,
  });

  // 用户曲线：一次取回客户端全部用户 × 入站序列
  const histories = useQuery({
    queryKey: queryKeys.monitoring.clientHistory(clientId, windowKey, 'users'),
    queryFn: ({ signal }) => getMonitoringHistoryApi(clientId, window, 'users', undefined, signal),
    enabled: userDetails,
    refetchInterval: live ? historyInterval : false,
    refetchIntervalInBackground: false,
    staleTime: 60000,
  });
  const perUser = useMemo(() => splitByUser(histories.data), [histories.data]);

  const lines = useMemo(() => {
    const ranked = groupUsers(users.data?.items ?? []);
    if (userId) return ranked;
    // 历史中有序列、但不在排行前 100 条内的用户也画出，名称以 ID 代替。
    const known = new Set(ranked.map((line) => line.id));
    const extra = [...perUser.entries()]
      .filter(([id]) => !known.has(id))
      .map(([id, history]): UserLine => {
        return {
          id,
          name: `用户 ${id}`,
          username: `用户 ${id}`,
          rows: [],
          total: num(totalOf(history, userColumn(ALL).match)),
          down: null,
          up: null,
          rate: null,
          status: '',
          incomplete: true,
        };
      })
      .sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
    return [...ranked, ...extra];
  }, [users.data, perUser, userId]);
  const usersGrand = users.data
    ? num(pairTotal({ down: users.data.summary.downlink, up: users.data.summary.uplink, incomplete: false }))
    : null;
  // 颜色按用户在排行中的位置固定，筛选增减用户时不变色。
  const colors = useMemo(() => new Map(lines.map((line, index) => [line.id, colorAt(index)])), [lines]);
  const shownLines = useMemo(
    () => (picked === null ? lines : lines.filter((line) => picked.includes(line.id))),
    [picked, lines],
  );

  const series: ChartSeries[] = [
    {
      key: 'total',
      label: inbound === ALL ? '入站合计' : `${options.find((item) => item.id === inbound)?.label ?? '入站'} 合计`,
      color: 'var(--fg-3)',
      dashed: true,
    },
    // 曲线按用户 ID 取键：增减其他用户时已有曲线不重绘，新加入的曲线单独描出。
    ...shownLines.map((line) => ({ key: `u:${line.id}`, label: line.name, color: colors.get(line.id) as string })),
  ];
  const resolutionMs = inboundHistory.data?.resolution_ms ?? histories.data?.resolution_ms;
  const rows = useMemo<ChartRow[]>(() => {
    const chartLines: { key: string; values: Map<number, number | null> }[] = [];
    if (xray) {
      let values = columnValues(inboundHistory.data, inboundColumn(inbound), field);
      if (zero && [...values.values()].every((value) => value === null))
        values = new Map([...values.keys()].map((t) => [t, 0]));
      chartLines.push({ key: 'total', values });
    }
    const column = userColumn(inbound);
    for (const line of shownLines) {
      const history = perUser.get(line.id);
      chartLines.push({ key: `u:${line.id}`, values: history ? columnValues(history, column, field) : new Map() });
    }
    return mergeRows(window, chartLines, resolutionMs);
  }, [xray, inboundHistory.data, inbound, field, zero, shownLines, perUser, window, resolutionMs]);
  const aggregates = new Map<string, number | null>();
  for (const item of series) {
    const values = rows.map((row) => pointValue(row, item.key)).filter((value): value is number => value !== null);
    const sum = values.reduce((total, value) => total + value, 0);
    aggregates.set(item.key, values.length ? (measure === 'volume' ? sum : sum / values.length) : null);
  }
  const aggregate = (key: string) => aggregates.get(key) ?? null;
  const hasData = series.some((item) => aggregate(item.key) !== null);
  const hovered = hasData && cursor !== null ? rows[cursor] : undefined;
  const format = measure === 'speed' ? formatByteRate : (value: number) => formatBytes(value);
  const loading =
    users.isPending || (xray && inboundHistory.isPending) || (userDetails && histories.isPending && !hasData);
  const historyError = histories.error ?? inboundHistory.error;
  const summaryText = series
    .map((item) => {
      const value = aggregate(item.key);
      return `${item.label}${measure === 'volume' ? '合计' : '均值'} ${value === null ? '未知' : format(value)}`;
    })
    .join('；');
  // 图例：合计线在前，用户按读数降序，最多列出 LEGEND_USERS 位。
  const readout = (key: string) => (hovered ? pointValue(hovered, key) : aggregate(key));
  const userSeries = series
    .filter((item) => item.key !== 'total')
    .sort((a, b) => (readout(b.key) ?? -1) - (readout(a.key) ?? -1));
  const legend = [...series.filter((item) => item.key === 'total'), ...userSeries.slice(0, LEGEND_USERS)];
  const hidden = userSeries.length - LEGEND_USERS;

  let chart: ReactNode;
  if (loading && !hasData) chart = <LoadingBlock label="正在加载流量…" className="min-h-0" />;
  else if (!hasData)
    chart = (
      <p className="px-6 text-center text-12 text-pretty text-fg-3">
        {!xray
          ? 'Xray 监控未开启，可在系统设置的监控采集中开启'
          : picked !== null && !shownLines.length
            ? '未选择用户，可在右上角的用户筛选中选择'
            : '此范围暂无入站或用户的流量采样；需为客户端发布开启统计的 Xray 配置'}
      </p>
    );
  else
    chart = (
      <TrendChart
        rows={rows}
        series={series}
        format={format}
        height={280}
        areas={series.length <= 2}
        cursor={cursor}
        onCursor={setCursor}
        summary={summaryText}
      />
    );

  let ranking: ReactNode;
  if (users.isPending) ranking = <LoadingBlock label="正在加载用户…" className="min-h-32" />;
  else if (users.isError && !users.data)
    ranking = (
      <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
        <p className="text-12 text-fg-3">用户流量加载失败：{users.error.message}</p>
        <Button size="xs" variant="outline" onClick={() => void users.refetch()}>
          重试
        </Button>
      </div>
    );
  else if (!lines.length)
    ranking = <p className="px-2 py-6 text-center text-12 text-fg-3">用户获得已发布入站的套餐授权后列出。</p>;
  else ranking = <TopUsers lines={lines} colors={colors} grand={usersGrand} />;

  const footnote = [
    users.data && users.data.total > PAGE && `排行取流量前 ${PAGE} 条用户入站，其余有采样的用户以 ID 显示`,
    historyAvailabilityNote(inboundHistory.data),
    (users.data?.incomplete || inboundHistory.data?.incomplete) && '部分时段覆盖不足，按已观测数据展示',
  ]
    .filter(Boolean)
    .join('；');

  const stepText = resolutionLabel(resolutionMs);

  return (
    <Panel
      title="Xray 入站 · 用户流量"
      note={`虚线为入站合计，实线为各用户 · ${windowLabel(window)}${stepText ? ` · ${stepText}` : ''}`}
      actions={
        <>
          {(users.isFetching && !users.isPending) || (histories.isFetching && hasData) ? (
            <span className="text-12 text-fg-3" aria-live="polite">
              正在更新…
            </span>
          ) : null}
          <UserFilter
            lines={lines}
            colors={colors}
            picked={picked}
            onChange={(value) => {
              setPicked(value);
              setCursor(null);
            }}
          />
          <SegmentFilter
            label="流量指标"
            value={measure}
            onChange={(value) => {
              setMeasure(value);
              setCursor(null);
            }}
            options={[
              { value: 'volume', label: '流量' },
              { value: 'speed', label: '速度' },
            ]}
          />
        </>
      }
    >
      {xray && (zero || options.length > 0) && (
        <div className="mt-3 min-w-0">
          <InboundPicker
            options={options}
            value={inbound}
            grand={grand}
            zero={zero}
            onChange={(id) => {
              onScope({ inboundId: id });
              setPicked(null);
              setCursor(null);
            }}
          />
        </div>
      )}

      {!userDetails && (
        <Notice
          tone="warn"
          title="用户明细未开启"
          className="mx-4 mt-3"
          action={
            <Link to="/system/settings#probe" className="text-12 text-accent-text hover:underline">
              前往设置
            </Link>
          }
        >
          需在系统设置开启 Xray 监控与用户明细后才会采样用户曲线，下方仅列出已授权的用户入站。
        </Notice>
      )}

      {/* 左侧图表，右侧流量前 5 位；窄屏时排行移到图表下方。 */}
      <div className="mt-3 flex flex-col border-t border-line-subtle pt-3 lg:flex-row">
        <div className="min-w-0 flex-1">
          {/* 图例与读数：未悬停时为区间合计（流量）或均值（速度），悬停时为该时刻的数值。 */}
          <div className="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 px-4">
            <dl className="flex min-w-0 flex-wrap gap-x-6 gap-y-2.5">
              {legend.map((item) => {
                const value = readout(item.key);
                return (
                  <div key={item.key} className="min-w-0 fade-in motion-reduce:animate-none">
                    <dt className="flex max-w-40 items-center gap-1.5 text-12 text-fg-2">
                      <span
                        aria-hidden
                        className="h-0 w-3 shrink-0 border-t-2"
                        style={{ borderColor: item.color, borderTopStyle: item.dashed ? 'dashed' : 'solid' }}
                      />
                      <span className="truncate">{item.label}</span>
                    </dt>
                    <dd className="mt-0.5 text-16 font-medium figure text-fg tnum">
                      {value === null ? '—' : format(value)}
                    </dd>
                  </div>
                );
              })}
              {hidden > 0 && (
                <div className="flex items-end pb-0.5 text-12 text-fg-3 tnum">
                  另 {hidden} 位{hovered ? '读数较低' : '流量较低'}
                </div>
              )}
            </dl>
            <p className="h-5 max-w-full shrink-0 truncate text-12 text-fg-3 tnum" aria-live="polite">
              {hovered ? hovered.full : measure === 'volume' ? '区间合计' : '区间均值'}
            </p>
          </div>
          <div className="flex items-center justify-center px-2 pt-3 pb-1" style={{ minHeight: 288 }}>
            {/* 切换指标或入站时整张图淡入，曲线重新描出。 */}
            <div key={`${measure}:${inbound}`} className="w-full min-w-0 fade-in motion-reduce:animate-none">
              {chart}
            </div>
          </div>
          {historyError && hasData && (
            <p role="status" className="px-4 pb-2 text-12 text-amber">
              部分曲线刷新失败，显示上次结果
            </p>
          )}
        </div>
        <aside
          aria-label="用户排行"
          className="mx-4 mt-2 flex flex-col border-t border-line-subtle pt-3 lg:mx-0 lg:mt-0 lg:w-72 lg:shrink-0 lg:border-t-0 lg:border-l lg:px-3 lg:pt-0"
        >
          <div className="flex items-center gap-2 px-2 pb-2">
            <h3 className="text-12 font-medium text-fg-2">用户排行</h3>
            <span className="text-11 text-fg-3 tnum">
              前 {Math.min(TOP_USERS, lines.length)} / {lines.length} 位
            </span>
          </div>
          {users.isError && users.data && (
            <p role="status" className="px-2 pb-2 text-12 text-amber">
              用户流量刷新失败，当前显示上次结果
            </p>
          )}
          {ranking}
          {userId && (
            <Button
              size="xs"
              variant="outline"
              className="mx-2 mt-2 self-start"
              onClick={() => {
                onScope({ userId: '' });
                setPicked(null);
              }}
            >
              已限定用户 · 清除
            </Button>
          )}
        </aside>
      </div>
      {footnote ? (
        <p className="mt-2 px-4 pt-1 pb-3 text-11 text-pretty text-fg-3">{footnote}。</p>
      ) : (
        <div className="pb-3" />
      )}
    </Panel>
  );
}
