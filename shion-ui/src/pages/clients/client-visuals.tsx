import type { ReactNode } from 'react';
import { SignalBars } from '@/components/display/cells';
import { RollingNumber } from '@/components/motion/rolling-number';
import { OperatingSystemIcon } from '@/constants/icons';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { networkProbeDescription, pingLevel, pingTint, statusMeta } from '@/services/clients/display';
import type { Client, ClientStatus } from '@/services/clients/model';
import type { ProbeValue } from '@/services/clients/monitoring';

/** 卡片四格指标之一：标题、右侧提示与下方图表 / 数值。 */
export function StatTile({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="@container flex min-w-0 flex-col px-3 pt-2 pb-2.5">
      <div className="flex h-3.5 items-center justify-between gap-2">
        <span className="truncate mono-label">{label}</span>
        <span className="shrink-0 text-11 whitespace-nowrap text-fg-3 @max-[120px]:hidden">{hint}</span>
      </div>
      <div className="mt-1.5 flex h-7 items-end justify-between gap-2">{children}</div>
    </div>
  );
}

/** 2×2 指标网格外框。 */
export const statGrid =
  'grid grid-cols-2 overflow-hidden rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line-subtle)] [&>*:nth-child(odd)]:shadow-[inset_-1px_0_0_var(--line-subtle)] [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(-n+2)]:border-line-subtle';

/** 客户端标记：操作系统 Logo，未识别时使用 Ubuntu。 */
export function ClientMark({
  server,
  className,
  iconClassName = 'size-5',
}: {
  server: Client;
  className?: string;
  iconClassName?: string;
}) {
  const tint = tintClasses[server.tint];
  return (
    <span
      aria-hidden
      className={cn(
        'relative flex size-9 shrink-0 items-center justify-center rounded-control ring-1 ring-current/20 ring-inset',
        tint.soft,
        tint.text,
        className,
      )}
    >
      <OperatingSystemIcon os={server.os} className={iconClassName} />
    </span>
  );
}

/** 状态（Crew 状态同款）：在线、高负载带脉冲，离线为空心圆。 */
export function ClientStatusLabel({ status }: { status: ClientStatus }) {
  const meta = statusMeta[status];
  const fill = meta.tint ? tintClasses[meta.tint].fill : 'bg-fg-3';
  return (
    <span className="flex items-center gap-1.5 text-12 text-fg-2">
      {status === 'offline' ? (
        <span className="size-2 rounded-full border-[1.5px] border-rose" aria-hidden />
      ) : status === 'pending' ? (
        <span className="size-2.5 rounded-full border border-dashed border-fg-3" aria-hidden />
      ) : (
        <span className="relative flex size-2 items-center justify-center" aria-hidden>
          {(status === 'online' || status === 'warning') && (
            <span
              className={cn('absolute size-2 animate-ping rounded-full opacity-50 motion-reduce:animate-none', fill)}
            />
          )}
          <span className={cn('size-1.5 rounded-full', fill)} />
        </span>
      )}
      {meta.label}
    </span>
  );
}

/** 单线路延迟：信号格 + 毫秒，超时标红。 */
export function PingValue({ ms }: { ms: number | null }) {
  const tint = pingTint(ms);
  return (
    <span className="flex items-center gap-1.5 tabular-nums">
      <SignalBars level={pingLevel(ms)} className={tintClasses[tint].text} />
      {ms === null ? <span className="text-rose">超时</span> : <span className="text-fg">{ms.toFixed(2)}</span>}
      {ms !== null && <span className="-ml-1 text-fg-3">ms</span>}
    </span>
  );
}

/** 卡片指标格（Crew 指标格同款）：标签、说明、可选左侧小图、滚动数字主值（可带单位）与右侧迷你图。 */
export function MetricCell({
  label,
  meta,
  value,
  unit,
  lead,
  children,
}: {
  label: string;
  meta: string;
  value: string;
  unit?: string;
  /** 主值左侧的小图（如使用率环），与 Crew 成功率格一致。 */
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const figure = (
    <span className="flex shrink-0 items-baseline gap-1 text-20 leading-6 font-medium figure text-fg">
      <RollingNumber value={value} />
      {unit && <span className="text-12 font-normal text-fg-3">{unit}</span>}
    </span>
  );
  return (
    <StatTile label={label} hint={meta}>
      {lead ? (
        <span className="flex min-w-0 items-center gap-2">
          {lead}
          {figure}
        </span>
      ) : (
        figure
      )}
      {children}
    </StatTile>
  );
}

/** 丢包率（按探测方式取 TCP 连接未成功比例或 ICMP 丢包率）；没有有效样本时保留未知状态。 */
export function NetworkLossValue({ value }: { value: ProbeValue | undefined }) {
  const valid = value && ['ok', 'timeout'].includes(value.status);
  const measured = value?.target?.engine === 'tcp_connect' ? value.failure_rate : value?.loss_rate;
  const rate =
    valid && !value.warming_up && typeof measured === 'number' && Number.isFinite(measured) ? measured : null;
  const states: Record<string, string> = {
    unconfigured: '未配置',
    disabled: '已关闭',
    pending: '采样中',
    stale: '已过期',
    unavailable: '不可用',
  };
  const label =
    rate !== null
      ? `${rate.toFixed(2)}%`
      : valid && value.warming_up
        ? '采样中'
        : (states[value?.status ?? 'pending'] ?? '—');
  const description = networkProbeDescription(value);
  return (
    <span
      role="status"
      className={cn(
        'tabular-nums',
        rate === null ? 'text-fg-3' : rate >= 10 ? 'text-rose' : rate > 0 ? 'text-amber' : 'text-fg-2',
      )}
      title={description}
      aria-label={`${label}，${description}`}
    >
      {label}
    </span>
  );
}
