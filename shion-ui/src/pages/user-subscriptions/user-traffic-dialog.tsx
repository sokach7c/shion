import {
  ChartLineData02Icon as ChartLine,
  ArrowDown01Icon as ChevronDown,
  UserIcon as UserMark,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  getUserHistoryApi,
  getUserTrafficApi,
  type MetricPoint,
  type MonitoringWindow,
  monitoringWindowKey,
  presetWindow,
  type UserTraffic,
  type UserTrafficQuery,
} from '@/apis/monitoring';
import { seriesColor } from '@/components/charts/charts';
import { ChartPanel, Flag, Panel, StatStrip, StatTile } from '@/components/charts/panel';
import { CountryFlag } from '@/components/display/country-flag';
import { Monogram } from '@/components/display/monogram';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { fieldControlClass } from '@/components/form/controls';
import { IconWell } from '@/components/panels/settings';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Popover } from '@/components/ui/popover';
import { SegmentFilter } from '@/components/ui/segmented';
import { TimeRangePicker } from '@/features/monitoring/time-range-picker';
import { cn } from '@/lib/utils';
import { useClientList } from '@/services/clients/queries';
import { historyRows, num, resolutionLabel, sumBytes, windowLabel } from '@/services/monitoring/history';
import { historyAvailabilityNote, xrayMetricStatuses } from '@/services/monitoring/model';
import { useMonitoringInterval } from '@/services/monitoring/queries';
import type { ProxyUser } from '@/services/plans/model';
import { queryKeys } from '@/services/query-keys';
import { hueOf, initialsOf } from '@/utils/avatar';
import { formatByteRate, formatBytes } from '@/utils/format';

/** 明细取流量前 100 条用户 × 入站记录（接口上限）。 */
const PAGE = 100;
const ALL = '';
type Measure = 'volume' | 'speed';
const measures = [
  { value: 'volume' as const, label: '流量' },
  { value: 'speed' as const, label: '速度' },
];

const rowTotal = (row: UserTraffic) =>
  row.uplink === null || row.downlink === null ? null : num(sumBytes([row.uplink, row.downlink]));
const sumKnown = (values: (number | null)[]) => {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
};
const deltaColumn =
  (direction: 'uplink' | 'downlink', inbound: string) => (point: Pick<MetricPoint, 'name' | 'tags'>) =>
    point.name === `xray.user_inbound.${direction}.delta` && (!inbound || point.tags.object_id === inbound);

/* ---------------------------------------------------------------- user picker */

/** 单选用户：可按用户名或 UUID 搜索，列表按用户名排序。 */
function UserPicker({ users, value, onChange }: { users: ProxyUser[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = users.find((user) => user.id === value);
  const keyword = query.trim().toLowerCase();
  const visible = [...users]
    .sort((a, b) => a.username.localeCompare(b.username))
    .filter((user) => !keyword || `${user.username} ${user.uuid}`.toLowerCase().includes(keyword));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      side="bottom"
      align="start"
      ariaLabel="选择用户"
      className="flex w-72 flex-col p-0"
      trigger={
        <button
          type="button"
          aria-label={`选择用户，当前为 ${current?.username ?? '未选择'}`}
          className={cn(fieldControlClass, 'h-8 w-56 justify-between gap-2 max-sm:w-full')}
        >
          {current ? (
            <Monogram
              label={current.username}
              initials={initialsOf(current.username)}
              hue={hueOf(current.username)}
              size={18}
              shape="circle"
            />
          ) : (
            <HugeiconsIcon aria-hidden="true" icon={UserMark} strokeWidth={1.75} className="size-4 text-fg-3" />
          )}
          <span className={cn('min-w-0 flex-1 truncate text-left', !current && 'text-fg-3')}>
            {current?.username ?? '选择用户'}
          </span>
          <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.75} className="size-3.5 text-fg-3" />
        </button>
      }
    >
      <div className="border-b border-line-subtle p-2">
        <TableSearch
          value={query}
          onChange={setQuery}
          label="搜索用户"
          placeholder="搜索用户名或 UUID"
          shortcut={false}
          className="w-full"
        />
      </div>
      <ul aria-label="用户" className="max-h-72 overflow-y-auto overscroll-contain p-1">
        {visible.map((user) => (
          <li key={user.id}>
            <button
              type="button"
              aria-current={user.id === value || undefined}
              onClick={() => {
                onChange(user.id);
                setOpen(false);
                setQuery('');
              }}
              className={cn(
                'flex h-8 w-full items-center gap-2.5 rounded-control px-2 text-left text-13 text-fg outline-none hover:bg-hover focus-visible:bg-hover',
                user.id === value && 'bg-accent-soft',
              )}
            >
              <Monogram
                label={user.username}
                initials={initialsOf(user.username)}
                hue={hueOf(user.username)}
                size={18}
                shape="circle"
              />
              <span className="min-w-0 flex-1 truncate">{user.username}</span>
              {!user.enabled && <span className="shrink-0 text-11 text-fg-3">已停用</span>}
            </button>
          </li>
        ))}
        {!visible.length && <li className="px-2 py-6 text-center text-12 text-fg-3">没有匹配的用户</li>}
      </ul>
    </Popover>
  );
}

/* ---------------------------------------------------------------- body */

const breakdownColumns =
  'grid-cols-[minmax(0,1fr)_6.5rem] sm:grid-cols-[minmax(0,1.5fr)_5.5rem_5.5rem_minmax(7rem,1fr)_5.5rem_3.5rem]';

/**
 * 某用户在选定范围内的流量：汇总条（区间流量、当前速度、连接、活跃入站）→ 趋势图（全部入站或选中的入站）→
 * 逐「客户端 × 入站」明细，点击明细只看该入站的曲线，再次点击恢复全部入站。
 */
function TrafficBody({ userId, window, measure }: { userId: string; window: MonitoringWindow; measure: Measure }) {
  const interval = useMonitoringInterval();
  // 历史聚合按分钟更新，刷新不快于每分钟一次；自定义固定区间不自动轮询。
  const historyInterval = Math.max(60000, interval);
  const clients = useClientList(false);
  const [inbound, setInbound] = useState(ALL);
  const windowKey = monitoringWindowKey(window);
  const livePolling = window.kind === 'preset';
  const request: UserTrafficQuery = {
    scope: { userId },
    window,
    search: '',
    sort: 'traffic',
    offset: 0,
    limit: PAGE,
  };
  const traffic = useQuery({
    queryKey: queryKeys.monitoring.users(request),
    queryFn: ({ signal }) => getUserTrafficApi(request, signal),
    refetchInterval: livePolling ? interval : false,
    refetchIntervalInBackground: false,
    staleTime: interval,
    placeholderData: (previous) => previous,
  });
  const history = useQuery({
    queryKey: queryKeys.monitoring.userHistory(userId, windowKey),
    queryFn: ({ signal }) => getUserHistoryApi(userId, window, signal),
    refetchInterval: livePolling ? historyInterval : false,
    refetchIntervalInBackground: false,
    staleTime: 60000,
  });

  const items = traffic.data?.items ?? [];
  const selected = items.find((item) => item.inbound_id === inbound);
  const scope = selected ? inbound : ALL;
  const columns = [
    { key: 'down', match: deltaColumn('downlink', scope) },
    { key: 'up', match: deltaColumn('uplink', scope) },
  ];
  const chartRows = historyRows(history.data, window, columns, measure === 'speed' ? 'observed_rate' : 'sum');

  if (traffic.isPending) return <LoadingBlock label="正在加载流量…" className="min-h-80" />;
  if (traffic.isError && !traffic.data)
    return (
      <Notice
        tone="error"
        title="用户流量加载失败"
        action={
          <Button size="xs" variant="outline" onClick={() => void traffic.refetch()}>
            重试
          </Button>
        }
      >
        {traffic.error.message}
      </Notice>
    );
  if (!items.length)
    return (
      <EmptyState
        icon={ChartLine}
        title="暂无流量观测"
        description="用户获得已发布入站的授权，并在系统设置开启 Xray 监控与用户明细后显示。"
        action={
          <Link to="/system/settings#probe" className="text-12 text-accent-text hover:underline">
            前往监控设置
          </Link>
        }
      />
    );

  const summary = traffic.data?.summary;
  const grand =
    summary?.uplink == null || summary.downlink == null ? null : num(sumBytes([summary.uplink, summary.downlink]));
  const live = items.filter((item) => item.status === 'ok');
  const down = sumKnown(live.map((item) => num(item.downlink_rate)));
  const up = sumKnown(live.map((item) => num(item.uplink_rate)));
  const speed = down === null && up === null ? null : (down ?? 0) + (up ?? 0);
  const connections = sumKnown(live.map((item) => item.connections));
  const active = items.filter((item) => (rowTotal(item) ?? 0) > 0).length;
  const clientCount = new Set(items.map((item) => item.client_id)).size;
  const disabled = items.every((item) => item.status === 'disabled');
  const [grandValue, grandUnit] = grand === null ? ['—', undefined] : formatBytes(grand).split(' ');
  const countryOf = (id: string) => clients.data?.find((client) => client.id === id)?.country ?? '';
  const footnote = [
    traffic.data && traffic.data.total > PAGE && `明细取流量前 ${PAGE} 条入站记录`,
    historyAvailabilityNote(history.data),
    (traffic.data?.incomplete || history.data?.incomplete) && '部分时段覆盖不足，按已观测数据统计',
  ]
    .filter(Boolean)
    .join('；');

  return (
    <div className="flex flex-col gap-4">
      {disabled && (
        <Notice
          tone="warn"
          title="用户明细未开启"
          action={
            <Link to="/system/settings#probe" className="text-12 text-accent-text hover:underline">
              前往设置
            </Link>
          }
        >
          需在系统设置开启 Xray 监控与用户明细后才会采样用户流量，下方仅列出已授权的入站。
        </Notice>
      )}
      {traffic.isError && (
        <p role="status" className="text-12 text-amber">
          用户流量刷新失败，当前显示上次结果
        </p>
      )}

      <StatStrip>
        <StatTile
          label="区间流量"
          value={grandValue}
          unit={grandUnit}
          badge={traffic.data?.incomplete && grand !== null && <Flag tone="amber">覆盖不足</Flag>}
          foot={`↓ 下载 ${formatBytes(summary?.downlink)} · ↑ 上传 ${formatBytes(summary?.uplink)}`}
        />
        <StatTile
          label="当前速度"
          value={speed === null ? '—' : formatByteRate(speed)}
          foot={`↓ ${down === null ? '—' : formatByteRate(down)} · ↑ ${up === null ? '—' : formatByteRate(up)}`}
        />
        <StatTile
          label="在线连接"
          value={connections ?? '—'}
          foot={live.length ? `${live.length} 个入站正在采集` : '暂无采集中的入站'}
        />
        <StatTile label="活跃入站" value={active} unit={`/ ${items.length}`} foot={`分布在 ${clientCount} 台客户端`} />
      </StatStrip>

      <ChartPanel
        key={`${measure}:${scope}:${windowKey}`}
        title={selected ? `${selected.client_name} · ${selected.inbound_label}` : '全部入站'}
        note={`${measure === 'speed' ? '按实际观测时长计算的平均速度' : '每个时段的下载与上传增量'} · ${windowLabel(window)}${history.data?.resolution_ms ? ` · ${resolutionLabel(history.data.resolution_ms)}` : ''}`}
        actions={
          selected && (
            <Button size="xs" variant="outline" onClick={() => setInbound(ALL)}>
              查看全部入站
            </Button>
          )
        }
        kind={measure === 'speed' ? 'trend' : 'bars'}
        rows={chartRows}
        series={[
          { key: 'down', label: '下载', color: seriesColor('in') },
          { key: 'up', label: '上传', color: seriesColor('out') },
        ]}
        format={measure === 'speed' ? formatByteRate : formatBytes}
        height={280}
        state={{
          loading: history.isPending,
          error: history.isError ? history.error.message : null,
          onRetry: () => void history.refetch(),
        }}
        empty={disabled ? '用户明细未开启，暂无流量曲线' : '此范围暂无该用户的流量采样'}
      />

      <Panel title="入站明细" note="按区间流量排序 · 点击只看该入站的曲线" bodyClassName="pb-2">
        <div
          aria-hidden="true"
          className={cn('mt-3 grid items-center gap-x-3 px-4 pb-1.5 text-11 text-fg-3 md:px-5', breakdownColumns)}
        >
          <span>客户端 · 入站</span>
          <span className="text-right max-sm:hidden">下载</span>
          <span className="text-right max-sm:hidden">上传</span>
          <span className="text-right">区间流量</span>
          <span className="text-right max-sm:hidden">速度</span>
          <span className="text-right max-sm:hidden">连接</span>
        </div>
        <ul aria-label="入站明细" className="flex flex-col px-2">
          {items.map((item) => {
            const total = rowTotal(item);
            const ratio = total !== null && grand ? total / grand : null;
            const on = item.inbound_id === scope;
            const itemRate = item.status === 'ok' ? sumKnown([num(item.downlink_rate), num(item.uplink_rate)]) : null;
            return (
              <li key={`${item.client_id}:${item.inbound_id}`}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => setInbound(on ? ALL : item.inbound_id)}
                  className={cn(
                    'grid w-full items-center gap-x-3 rounded-control px-2 py-2 text-left text-12 tnum outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)] md:px-3',
                    breakdownColumns,
                    on ? 'bg-accent-soft' : 'hover:bg-hover',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <CountryFlag country={countryOf(item.client_id)} className="size-3.5" />
                    <span className="min-w-0 truncate text-13 text-fg">{item.client_name}</span>
                    <span className="min-w-0 truncate text-fg-3">{item.inbound_label}</span>
                    <span
                      aria-hidden="true"
                      title={xrayMetricStatuses[item.status] ?? item.status}
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        item.status === 'ok' ? 'bg-teal' : item.status === 'error' ? 'bg-rose' : 'bg-fg-4',
                      )}
                    />
                    <span className="sr-only">{xrayMetricStatuses[item.status] ?? item.status}</span>
                  </span>
                  <span className="text-right text-fg-2 max-sm:hidden">{formatBytes(item.downlink)}</span>
                  <span className="text-right text-fg-2 max-sm:hidden">{formatBytes(item.uplink)}</span>
                  <span className="flex min-w-0 items-center justify-end gap-2">
                    <span className="h-1 max-w-16 min-w-0 flex-1 overflow-hidden rounded-full bg-track max-md:hidden">
                      <span
                        className="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none"
                        style={{ width: `${(ratio ?? 0) * 100}%` }}
                      />
                    </span>
                    <span className="shrink-0 text-fg">
                      {total === null ? '—' : formatBytes(total)}
                      {item.incomplete && total !== null && <span className="ml-0.5 text-amber">*</span>}
                    </span>
                  </span>
                  <span className="text-right text-fg-2 max-sm:hidden">
                    {itemRate === null ? '—' : formatByteRate(itemRate)}
                  </span>
                  <span className="text-right text-fg-2 max-sm:hidden">{item.connections ?? '—'}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {footnote && <p className="px-4 pt-1 pb-2 text-11 text-pretty text-fg-3 md:px-5">{footnote}。</p>}
      </Panel>
    </div>
  );
}

/* ---------------------------------------------------------------- dialog */

/**
 * 用户流量弹窗：顶部选择用户、时间范围与指标，下方为该用户在全部客户端、全部入站的观测流量。
 * 观测流量来自 Agent 采样，与套餐计费用量分开核算；计费用量见「套餐用量」。
 */
export function UserTrafficDialog({
  users,
  userId,
  onUserChange,
  onClose,
}: {
  users: ProxyUser[];
  userId: string;
  onUserChange: (id: string) => void;
  onClose: () => void;
}) {
  const [window, setWindow] = useState<MonitoringWindow>(() => presetWindow('24h'));
  const [measure, setMeasure] = useState<Measure>('volume');
  const user = users.find((item) => item.id === userId);
  return (
    <Dialog
      open
      onClose={onClose}
      width={1280}
      className="max-h-[min(920px,calc(100vh-48px))]"
      icon={<IconWell icon={ChartLine} />}
      title={`用户流量${user ? ` · ${user.username}` : ''}`}
      description="Agent 观测到的用户 × 入站流量，最长可选 365 天；与套餐计费用量分开核算。"
      bodyClassName="flex flex-col gap-4 pb-5 [&>*]:shrink-0"
      footer={
        <>
          <p className="min-w-0 flex-1 truncate text-12 text-fg-3">计费用量与额度请在「套餐用量」中查看。</p>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <UserPicker users={users} value={userId} onChange={onUserChange} />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <SegmentFilter label="流量指标" value={measure} onChange={setMeasure} options={measures} />
          <TimeRangePicker value={window} onChange={setWindow} ariaLabel="时间范围" />
        </span>
      </div>
      {user ? (
        <TrafficBody key={userId} userId={userId} window={window} measure={measure} />
      ) : (
        <EmptyState icon={UserMark} title="用户不存在" description="该用户可能已被删除，请重新选择。" />
      )}
    </Dialog>
  );
}
