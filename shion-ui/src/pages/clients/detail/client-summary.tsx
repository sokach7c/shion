import {
  CalendarClockIcon as CalendarClock,
  AlertCircleIcon as CircleAlert,
  CopyIcon as Copy,
  PowerIcon as Power,
  Settings02Icon as Settings2,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { type ChartRow, type ChartSeries, seriesColor, TrendChart } from '@/components/charts/charts';
import { LoadingBlock } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { OverviewCard } from '@/pages/clients/detail/overview-card';
import { SummarySparkline } from '@/pages/clients/detail/summary';
import type { ClientActions } from '@/pages/clients/use-client-actions';
import { daysLeft, formatAgo, formatUptime, isReporting, usageRatio } from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { clientActions, clientHistory, useClientHistory } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';
import { formatBitRate, formatDate, formatGiB } from '@/utils/format';

/* ---------------------------------------------------------------------------
 * 提醒：接入、失联、到期、流量、CPU 与丢包，按严重程度排在概览顶部。
 * ------------------------------------------------------------------------- */

type Notice = {
  key: string;
  tone: 'rose' | 'amber';
  text: string;
  action?: {
    label: string;
    icon: ReactNode;
    run: () => void;
  };
};
function useNotices(server: Client, actions: ClientActions): Notice[] {
  const setAutoRenew = clientActions.setAutoRenew;
  const reporting = isReporting(server);
  const days = daysLeft(server.expiresAt);
  const traffic = server.trafficTotalGb ? (server.trafficUsedGb ?? 0) / server.trafficTotalGb : null;
  const edit = {
    label: '客户端设置',
    icon: <HugeiconsIcon aria-hidden="true" icon={Settings2} className="size-3" />,
    run: () => actions.edit(server),
  };
  const install = (label: string) => ({
    label,
    icon: <HugeiconsIcon aria-hidden="true" icon={Copy} className="size-3" />,
    run: () => void actions.install(server),
  });
  const candidates: (Notice | false)[] = [
    server.status === 'pending' && {
      key: 'pending',
      tone: 'amber',
      text: '等待探针首次上报',
      action: install('复制安装命令'),
    },
    !server.enabled && {
      key: 'disabled',
      tone: 'rose',
      text: '接入已停用，监控与告警已暂停',
      action: {
        label: '启用接入',
        icon: <HugeiconsIcon aria-hidden="true" icon={Power} className="size-3" />,
        run: () => void actions.toggleEnabled(server),
      },
    },
    server.enabled &&
      server.status === 'offline' && {
        key: 'offline',
        tone: 'rose',
        text: `探针已失联 ${formatAgo(server.lastReportSeconds).replace('前', '')}`,
        action: install('重新安装探针'),
      },
    days < 0 && {
      key: 'expired',
      tone: 'rose',
      text: `已过期 ${-days} 天`,
      action: edit,
    },
    days >= 0 &&
      days <= 14 && {
        key: 'expiring',
        tone: 'amber',
        text: `${days} 天后到期${server.autoRenew ? '，已标记自动续费' : '，未标记自动续费'}`,
        action: server.autoRenew
          ? undefined
          : {
              label: '标记自动续费',
              icon: <HugeiconsIcon aria-hidden="true" icon={CalendarClock} className="size-3" />,
              run: () =>
                void setAutoRenew(server.id, true).catch((error) => toast.error(errorMessage(error, '保存失败'))),
            },
      },
    traffic !== null &&
      traffic >= 0.75 && {
        key: 'traffic',
        tone: 'amber',
        text: `本月流量已用 ${(traffic * 100).toFixed(2)}%`,
        action: {
          ...edit,
          label: '调整流量限额',
        },
      },
    reporting &&
      server.collection.cpu &&
      server.cpuAvailable &&
      server.cpu !== null &&
      server.cpu >= 85 && {
        key: 'cpu',
        tone: 'amber',
        text: `CPU 占用 ${server.cpu.toFixed(2)}%`,
      },
  ];
  return candidates.filter((notice): notice is Notice => Boolean(notice));
}
const noticeStyle = {
  rose: {
    icon: CircleAlert,
    box: 'bg-rose/[0.07] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_24%,transparent)]',
    glyph: 'bg-rose/15 text-rose',
  },
  amber: {
    icon: TriangleAlert,
    box: 'bg-amber/[0.07] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_26%,transparent)]',
    glyph: 'bg-amber/15 text-amber',
  },
} as const;

/** 提醒横幅：首条为主提醒并带处理操作，其余以小标签列出；没有提醒时不渲染。 */
export function ClientNotices({ server, actions }: { server: Client; actions: ClientActions }) {
  const notices = useNotices(server, actions);
  const [first, ...rest] = notices;
  if (!first) return null;
  const style = noticeStyle[first.tone];
  return (
    <section
      aria-label="提醒"
      aria-live="polite"
      className={cn('flex rise-in flex-wrap items-center gap-x-4 gap-y-2.5 rounded-card px-4 py-3', style.box)}
    >
      <span
        aria-hidden="true"
        className={cn('flex size-8 shrink-0 items-center justify-center rounded-control', style.glyph)}
      >
        <HugeiconsIcon icon={style.icon} className="size-4" strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-14 font-medium text-fg">{first.text}</p>
        {rest.length > 0 && (
          <ul aria-label={`另有 ${rest.length} 项提醒`} className="flex flex-wrap items-center gap-1.5">
            {rest.map((notice) => (
              <li
                key={notice.key}
                className="inline-flex h-5 items-center gap-1.5 rounded-pill bg-raised/70 px-1.5 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
              >
                <span aria-hidden="true" className={cn('size-1.5 rounded-full', tintClasses[notice.tone].fill)} />
                {notice.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      {first.action && (
        <Button variant="outline" onClick={first.action.run} className="shrink-0 pl-2">
          {first.action.icon}
          {first.action.label}
        </Button>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------------------
 * 指标卡：实时网络 · 本月流量 · CPU / 内存 · 运行时间。
 * ------------------------------------------------------------------------- */

/** 指标卡：默认卡片，标题行右侧为简短说明；主体读数在上、辅助信息贴底。 */
function VitalCard({ label, aside, children }: { label: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <OverviewCard level={3} title={label} actions={aside} bodyClassName="flex flex-1 flex-col justify-between gap-2.5">
      {children}
    </OverviewCard>
  );
}

/** 大号读数：数值 + 单位。 */
function Figure({ value, unit, muted }: { value: ReactNode; unit?: ReactNode; muted?: boolean }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className={cn('truncate text-[22px] leading-7 figure tnum', muted ? 'text-fg-3' : 'text-fg')}>{value}</span>
      {unit && <span className="shrink-0 text-12 text-fg-3">{unit}</span>}
    </span>
  );
}

/** 贴底的辅助说明行。 */
function SubLine({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('flex min-w-0 items-center gap-2 text-12 text-fg-3', className)}>{children}</p>;
}
const usageSeries: ChartSeries[] = [
  {
    key: 'cpu',
    label: 'CPU',
    color: seriesColor('cpu'),
  },
  {
    key: 'memory',
    label: '内存',
    color: seriesColor('memory'),
  },
];

/** CPU / 内存折线图的时间标签。 */
function timeLabel(t: number) {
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
  return {
    label: hm,
    full: `${md} ${hm}`,
  };
}
const percentText = (value: number) => `${value.toFixed(2)}%`;
/** 图表坐标与峰值标注取整，读数保留两位小数。 */
const percentAxis = (value: number) => `${Math.round(value)}%`;
/** 折线图高度，与卡片内其余元素的 h-[88px] / min-h-[88px] 保持一致。 */
const CHART_HEIGHT = 88;

/**
 * CPU / 内存：近 1 小时两条使用率折线（1 分钟均值），图例与读数放在标题行右侧；
 * 读数默认为实时值，悬停或方向键移动十字线时切换为该时刻的数值。未采集的指标显示占位。
 */
function UsageTile({ server }: { server: Client }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const history = useClientHistory(server.id, '1h');
  const reporting = isReporting(server);
  const cpuOn = server.collection.cpu && server.cpuAvailable;
  const memoryOn = server.collection.memory && server.memoryAvailable;
  const rows: ChartRow[] = (history.data?.points ?? []).map((point) => ({
    ...timeLabel(point.t),
    cpu: cpuOn ? point.cpu : null,
    memory: memoryOn ? point.memory : null,
  }));
  const hasData = rows.some((row) => typeof row.cpu === 'number' || typeof row.memory === 'number');
  const hovered = hasData && cursor !== null ? rows[cursor] : undefined;
  const memoryRatio = memoryOn ? usageRatio(server.memoryUsedGb, server.memoryGb) : null;
  const live = {
    cpu: reporting && cpuOn ? server.cpu : null,
    memory: memoryRatio === null ? null : memoryRatio * 100,
  };
  const items = [
    {
      ...usageSeries[0],
      on: cpuOn,
      value: hovered ? hovered.cpu : live.cpu,
    },
    {
      ...usageSeries[1],
      on: memoryOn,
      value: hovered ? hovered.memory : live.memory,
    },
  ];
  const summary = items
    .map((item) =>
      typeof item.value === 'number' ? `${item.label} ${percentText(item.value)}` : `${item.label}无数据`,
    )
    .join('；');
  return (
    <VitalCard
      label="CPU / 内存"
      aside={
        <dl className="flex items-baseline gap-3">
          {items.map((item) => (
            <div key={item.key} className="flex items-baseline gap-1.5">
              <dt className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-[3px] w-2.5 rounded-full"
                  style={{
                    backgroundColor: item.color,
                  }}
                />
                {item.label}
              </dt>
              <dd className={cn('text-13 font-medium tnum', typeof item.value === 'number' ? 'text-fg' : 'text-fg-3')}>
                {!item.on ? '未采集' : typeof item.value === 'number' ? percentText(item.value) : '—'}
              </dd>
            </div>
          ))}
        </dl>
      }
    >
      <div className="-mx-1 -mb-1 min-h-[88px]">
        {history.isPending ? (
          <LoadingBlock label="" size={18} className="h-[88px] min-h-0" />
        ) : !hasData ? (
          <p className="flex h-[88px] items-center justify-center rounded-control bg-inset/60 text-12 text-fg-3">
            {history.error ? '指标加载失败' : cpuOn || memoryOn ? '近 1 小时暂无采样' : 'CPU 与内存未采集'}
          </p>
        ) : (
          <TrendChart
            rows={rows}
            series={usageSeries}
            format={percentAxis}
            height={CHART_HEIGHT}
            cursor={cursor}
            onCursor={setCursor}
            summary={summary}
          />
        )}
      </div>
    </VitalCard>
  );
}

/** 概览指标卡组：窄屏单列，中屏两列，宽屏四列。 */
export function ClientVitals({ server }: { server: Client }) {
  const reporting = isReporting(server);
  const network = reporting && !!server.networkAvailable;
  const total = server.trafficTotalGb ?? 0;
  const used = server.trafficUsedGb;
  const ratio = total > 0 && used !== null ? used / total : 0;
  const trafficTone = total > 0 && ratio >= 1 ? 'rose' : total > 0 && ratio >= 0.75 ? 'amber' : server.tint;
  const remaining = total > 0 && used !== null ? Math.max(0, total - used) : null;
  const uptime = server.uptimeSeconds;
  const bootedAt = reporting && uptime !== null && uptime > 0 ? new Date(Date.now() - uptime * 1000) : null;
  const history = useQuery({
    queryKey: queryKeys.clients.history(server.id, '7d'),
    queryFn: ({ signal }) => clientHistory(server.id, '7d', signal),
    refetchInterval: 60000,
  });
  // Running total of complete 7-day traffic samples (GiB).
  const trend: number[] = [];
  for (const p of history.data?.traffic ?? []) {
    if (p.rx !== null && p.tx !== null) trend.push((trend.at(-1) ?? 0) + p.rx + p.tx);
  }
  const week = trend.at(-1) ?? null;
  const percent = (value: number) => (Number.isFinite(value) ? `${value.toFixed(2)}%` : '—');
  const [usedFigure, usedUnit] = formatGiB(server.trafficUsedGb).split(' ');
  const rates = [
    {
      key: 'in',
      label: '下行',
      arrow: '↓',
      value: server.netIn,
    },
    {
      key: 'out',
      label: '上行',
      arrow: '↑',
      value: server.netOut,
    },
  ];
  const loads = ['1m', '5m', '15m'];
  return (
    <div className="grid grid-cols-1 gap-3 @min-[720px]:grid-cols-2 @min-[1280px]:grid-cols-[1fr_1.1fr_1.4fr_1fr]">
      <VitalCard
        label="实时网络"
        aside={
          reporting ? (
            <>
              <span aria-hidden="true" className="size-1.5 live-dot rounded-full" />
              网卡速率
            </>
          ) : server.enabled ? (
            '未上报'
          ) : (
            '已停用接入'
          )
        }
      >
        {/* 下行 / 上行并排一行，中间竖线分隔。 */}
        <dl className="grid grid-cols-2 divide-x divide-line-subtle">
          {rates.map((item) => {
            const [figure, unit] = network ? formatBitRate(item.value).split(' ') : ['—'];
            return (
              <div key={item.key} className="flex min-w-0 flex-col gap-0.5 px-3 first:pl-0 last:pr-0">
                <dt className="flex items-center gap-1 text-12 text-fg-3">
                  <span aria-hidden="true" className="font-mono text-fg-4">
                    {item.arrow}
                  </span>
                  {item.label}
                </dt>
                <dd>
                  <Figure value={figure} unit={unit} muted={!network} />
                </dd>
              </div>
            );
          })}
        </dl>
        <SubLine>
          合计
          <span className="text-fg-2 tnum">
            {network ? formatBitRate((server.netIn || 0) + (server.netOut || 0)) : '—'}
          </span>
        </SubLine>
      </VitalCard>

      <VitalCard label="本月流量" aside={total > 0 ? `限额 ${formatGiB(total)}` : '不限量'}>
        <div className="flex flex-col gap-2">
          <div className="flex min-w-0 items-baseline justify-between gap-3">
            <Figure value={usedFigure} unit={usedUnit} />
            {total > 0 && (
              <span
                className={cn(
                  'shrink-0 rounded-pill px-1.5 text-12 font-medium tnum',
                  tintClasses[trafficTone].soft,
                  tintClasses[trafficTone].text,
                )}
              >
                {percent(ratio * 100)}
              </span>
            )}
          </div>
          {remaining !== null && (
            <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-track">
              <span
                className={cn(
                  'block h-full rounded-full transition-[width] duration-500',
                  tintClasses[trafficTone].fill,
                )}
                style={{
                  width: `${Math.min(1, ratio) * 100}%`,
                }}
              />
            </span>
          )}
        </div>
        <SubLine>
          <span className="min-w-0 flex-1 truncate">
            {remaining !== null ? (
              <>
                剩余 <span className="text-fg-2 tnum">{formatGiB(remaining)}</span> ·{' '}
              </>
            ) : null}
            近 7 天 <span className="text-fg-2 tnum">{trend.length ? `+${formatGiB(week)}` : '暂无数据'}</span>
            {server.trafficIncomplete ? ' · 仅统计已观测流量' : ''}
          </span>
          {trend.length > 1 && (
            <span className="flex w-16 shrink-0 [&>span]:h-4">
              <SummarySparkline values={trend} tone={server.tint} />
            </span>
          )}
        </SubLine>
        <span className="sr-only">
          本月流量使用率 {total > 0 ? percent(ratio * 100) : '不限量'}
          {server.trafficIncomplete ? '，仅统计已观测流量' : ''}
        </span>
      </VitalCard>

      <UsageTile server={server} />

      <VitalCard label="运行时间" aside={bootedAt ? `启动于 ${formatDate(bootedAt)}` : undefined}>
        <Figure value={reporting ? formatUptime(server.uptimeSeconds) : '未上报'} muted={!reporting} />
        {reporting && (
          <SubLine>
            负载
            <ul aria-label="1 / 5 / 15 分钟负载" className="flex min-w-0 flex-wrap gap-1.5">
              {server.load.map((value, index) => (
                <li
                  key={loads[index]}
                  className="inline-flex h-5 items-center gap-1 rounded-pill bg-inset px-1.5 text-11 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
                >
                  <span className="text-fg-3">{loads[index]}</span>
                  <span className="font-mono text-fg-2 tnum">{value === null ? '—' : value.toFixed(2)}</span>
                </li>
              ))}
            </ul>
          </SubLine>
        )}
      </VitalCard>
    </div>
  );
}
