import { ArrowDown01Icon as ArrowDown, ArrowUp01Icon as ArrowUp } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { motion, useReducedMotion } from 'motion/react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { TintGlow } from '@/components/display/tint-glow';
import { RollingNumber } from '@/components/motion/rolling-number';
import { Badge } from '@/components/ui/badge';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import {
  assignmentState,
  type InboundUsage,
  type ProxyUser,
  type UsageSnapshot,
  type UserPlan,
  usageFor,
  usageStateMeta,
} from '@/services/plans/model';
import type { SubscriptionNode, SubscriptionOverview } from '@/services/subscription';
import { formatBytes, formatGiB } from '@/utils/format';

const GIB = 1024 ** 3;
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

const protocolNames: Record<string, string> = {
  vless: 'VLESS',
  vmess: 'VMess',
  trojan: 'Trojan',
  hysteria: 'Hysteria 2',
  hysteria2: 'Hysteria 2',
  shadowsocks: 'Shadowsocks',
  http: 'HTTP',
  mixed: 'Mixed',
};

const sourceMeta = {
  plan: { label: '套餐', tint: 'sky', hint: '来自当前套餐的入站' },
  direct: { label: '直绑', tint: 'orange', hint: '管理员单独绑定的入站，有效期独立于套餐' },
} as const satisfies Record<string, { label: string; tint: Tint; hint: string }>;

type Period = Pick<UserPlan, 'enabled' | 'starts_at' | 'expires_at' | 'is_reset'>;

export type NodeRow = {
  id: string;
  source: keyof typeof sourceMeta;
  node: SubscriptionNode;
  usage: InboundUsage;
  sample: UsageSnapshot | undefined;
  period: Period;
};

export function periodStatus(period: Period) {
  if (!period.enabled) return { label: '已暂停', active: false };
  const state = assignmentState(period);
  if (state === 'pending') return { label: '尚未开始', active: false };
  if (state === 'expired') return { label: '已到期', active: false };
  return { label: '已生效', active: true };
}

/** 合并套餐入站与直绑入站，两者使用同一计费读数口径；套餐在前。 */
export function nodeRows(data: SubscriptionOverview, owner: ProxyUser): NodeRow[] {
  const nodeOf = (key: string) => data.nodes.find((node) => node.key === key) ?? { key, name: key, protocol: '' };
  const { plan, assignment } = data;
  const planned: NodeRow[] =
    plan && assignment
      ? plan.inbounds.map((rule) => ({
          id: `plan:${rule.key}`,
          source: 'plan',
          node: nodeOf(rule.key),
          usage: usageFor(owner, assignment, plan, rule),
          sample: assignment.usage?.[rule.key],
          period: assignment,
        }))
      : [];
  const direct: NodeRow[] = (data.direct_bindings ?? []).map((binding) => {
    const sample = binding.usage ?? undefined;
    const ledger = { ...binding, usage: sample ? { [binding.key]: sample } : {}, limit_overrides: {} };
    return {
      id: `direct:${binding.id}`,
      source: 'direct',
      node: nodeOf(binding.key),
      usage: usageFor(owner, ledger, { traffic_mode: binding.traffic_mode ?? 'oneway' }, binding),
      sample,
      period: binding,
    };
  });
  return [...planned, ...direct];
}

const toneVar = { teal: '--data-teal', amber: '--data-amber', rose: '--data-rose' } as const;

/** 额度读数：大号已用量、占比、载入时从左滑入的进度条；≥75% 琥珀、≥90% 玫红，不限额度为淡色斜纹。 */
function UsageMeter({
  billed,
  limit,
  ratio,
  tone,
  stale,
  delay,
}: {
  billed: number | null;
  limit: number;
  ratio: number | null;
  tone: keyof typeof toneVar | null;
  stale: boolean;
  delay: number;
}) {
  const reduce = useReducedMotion();
  const color = tone ? `var(${toneVar[tone]})` : 'var(--fg-4)';
  const unlimited = limit === 0;
  const width = unlimited ? 100 : ratio === null ? 0 : Math.max(ratio > 0 ? 2 : 0, Math.min(1, ratio) * 100);
  const remaining = billed !== null && limit > 0 ? Math.max(0, limit - billed) : null;
  return (
    <div className={cn('flex flex-col gap-2', stale && 'opacity-70')}>
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-11 text-fg-3">已计费</span>
          <strong className="text-[24px] leading-8 font-medium tracking-tight text-fg">
            {billed === null ? '—' : <RollingNumber value={formatGiB(billed)} />}
          </strong>
        </div>
        <span className="shrink-0 pb-1 text-13 font-medium tnum" style={{ color: ratio === null ? undefined : color }}>
          {unlimited ? '不限' : ratio === null ? '—' : `${(ratio * 100).toFixed(ratio >= 0.1 ? 0 : 1)}%`}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="计费用量占额度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={ratio === null ? undefined : Math.round(Math.min(1, ratio) * 100)}
        aria-valuetext={unlimited ? '不限额度' : ratio === null ? '等待上报' : undefined}
        className="relative h-1.5 overflow-hidden rounded-full bg-track"
      >
        <motion.span
          className="absolute inset-0 rounded-full"
          initial={reduce ? false : { x: '-100%' }}
          animate={{ x: `${width - 100}%` }}
          transition={reduce ? { duration: 0 } : { duration: 0.8, delay: delay + 0.12, ease: EASE_OUT }}
          style={{
            background: unlimited
              ? `repeating-linear-gradient(135deg, color-mix(in oklab, ${color} 28%, transparent) 0 6px, color-mix(in oklab, ${color} 14%, transparent) 6px 12px)`
              : `linear-gradient(90deg, color-mix(in oklab, ${color} 55%, transparent), ${color})`,
          }}
        />
      </div>
      <div className="flex items-center justify-between gap-3 text-11 text-fg-3 tnum">
        <span>{unlimited ? '不限额度' : `额度 ${formatGiB(limit)}`}</span>
        <span>
          {[stale && '最近上报', !unlimited && (remaining === null ? '等待用量上报' : `剩余 ${formatGiB(remaining)}`)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
    </div>
  );
}

/** 实际上下行读数与占比条；没有上报时保持未知。 */
function TrafficSplit({ sample }: { sample: UsageSnapshot | undefined }) {
  const known = Boolean(sample?.reported_at);
  const up = known ? (sample?.uplink ?? 0) : 0;
  const down = known ? (sample?.downlink ?? 0) : 0;
  const total = up + down;
  const value = (bytes: number) => (known ? formatBytes(bytes) : '—');
  return (
    <div className="flex flex-col gap-2 rounded-control bg-inset/60 px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <dl className="grid grid-cols-2 gap-3 text-12">
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="flex items-center gap-1 text-fg-3">
            <HugeiconsIcon icon={ArrowUp} className="size-3 text-violet" strokeWidth={1.75} aria-hidden="true" />
            实际上行
          </dt>
          <dd className="truncate text-14 font-medium text-fg tnum">{value(up)}</dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="flex items-center gap-1 text-fg-3">
            <HugeiconsIcon icon={ArrowDown} className="size-3 text-teal" strokeWidth={1.75} aria-hidden="true" />
            实际下行
          </dt>
          <dd className="truncate text-14 font-medium text-fg tnum">{value(down)}</dd>
        </div>
      </dl>
      <span aria-hidden="true" className="flex h-1 gap-0.5 overflow-hidden rounded-full bg-track">
        {total > 0 && (
          <>
            <span
              className="rounded-full bg-violet transition-[flex-grow] duration-500"
              style={{ flexGrow: up / total }}
            />
            <span
              className="rounded-full bg-teal transition-[flex-grow] duration-500"
              style={{ flexGrow: down / total }}
            />
          </>
        )}
      </span>
    </div>
  );
}

/** 卡片与列表共用的节点状态：授权周期 → 节点启停与在线 → 重置 → 用量，以及计费读数与进度条色调。 */
function nodeState(row: NodeRow) {
  const { node, usage, sample, period } = row;
  const active = periodStatus(period).active;
  const resetPending = Boolean(sample && BigInt(sample.reset_sequence) < BigInt(sample.requested_reset_sequence));
  const hasSample = Boolean(sample?.reported_at);
  const label = !active
    ? periodStatus(period).label
    : node.enabled === false
      ? '节点暂停'
      : node.connected === false
        ? '节点离线'
        : resetPending
          ? '等待额度重置'
          : !hasSample
            ? '等待用量上报'
            : usageStateMeta[usage.state].label;
  const tint: Tint | null =
    !active || node.enabled === false
      ? null
      : node.connected === false || resetPending
        ? 'amber'
        : !hasSample
          ? null
          : usageStateMeta[usage.state].tint;
  const billed = hasSample && sample ? sample.billed_bytes / GIB : null;
  const ratio = billed !== null && usage.limit > 0 ? billed / usage.limit : null;
  const barTone: keyof typeof toneVar | null =
    !active || node.enabled === false ? null : ratio === null || ratio < 0.75 ? 'teal' : ratio < 0.9 ? 'amber' : 'rose';
  return { active, resetPending, hasSample, label, tint, billed, ratio, barTone, stale: hasSample && !usage.available };
}

function StatusLabel({ label, tint }: { label: string; tint: Tint | null }) {
  const live = tint === 'teal';
  return (
    <span className={cn('flex items-center gap-1.5 text-12', tint ? tintClasses[tint].text : 'text-fg-3')}>
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-full', live ? 'live-dot' : 'bg-current')}
        style={live ? { background: 'var(--data-teal)' } : undefined}
      />
      {label}
    </span>
  );
}

/**
 * 节点用量卡：来源标识区分套餐与直绑；载入时错峰上浮、进度条滑入、数字滚动，
 * 悬停轻微抬起并增强泛光。遵循系统「减少动态效果」设置。
 */
export function NodeUsageCard({ row, index }: { row: NodeRow; index: number }) {
  const reduce = useReducedMotion();
  const { node, usage, sample, period, source } = row;
  const meta = sourceMeta[source];
  const { resetPending, label, tint, billed, ratio, barTone, stale } = nodeState(row);
  const delay = Math.min(index, 8) * 0.05;

  return (
    <motion.article
      aria-label={`${meta.label}入站 ${node.name}`}
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? { duration: 0 } : { duration: 0.32, delay, ease: EASE_OUT }}
      className="group/card relative isolate flex min-w-0 flex-col overflow-hidden rounded-card bg-surface shadow-[inset_0_0_0_1px_var(--line)] transition-[translate,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_26%,var(--line)),0_12px_28px_-20px_rgb(0_0_0/0.35)] motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      <TintGlow tint={tint ?? meta.tint} />
      <div className="flex flex-col gap-2 px-5 pt-5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            title={meta.hint}
            className={cn('shadow-none', tintClasses[meta.tint].soft, tintClasses[meta.tint].text)}
          >
            {meta.label}
          </Badge>
          <Badge variant="secondary" className="font-mono uppercase">
            {protocolNames[node.protocol] ?? (node.protocol || '未知协议')}
          </Badge>
          {usage.rule.multiplier !== 1 && <Badge className="font-normal tnum">×{usage.rule.multiplier} 倍率</Badge>}
          <span className="ml-auto">
            <StatusLabel label={label} tint={tint} />
          </span>
        </div>
        <p className="text-16 font-medium wrap-anywhere text-fg">{node.name}</p>
        <p className="text-12 wrap-anywhere text-fg-3">{node.region || '节点信息待上报'}</p>
      </div>
      <div className="flex flex-col gap-3.5 px-5 pt-4 pb-4">
        <UsageMeter billed={billed} limit={usage.limit} ratio={ratio} tone={barTone} stale={stale} delay={delay} />
        <TrafficSplit sample={sample} />
        {resetPending && <p className="text-12 text-amber">重置处理中，当前仍显示重置前的上报数据。</p>}
      </div>
      <dl className="mt-auto flex flex-col gap-1.5 border-t border-line-subtle px-5 py-3 text-12 tnum">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-3">统计开始</dt>
          <dd className="text-fg-2">{dateTime(sample?.period_start)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-3">下次重置</dt>
          <dd className="text-fg-2">{period.is_reset ? dateTime(sample?.next_reset) : '不自动重置'}</dd>
        </div>
        {source === 'direct' && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-3">绑定到期</dt>
            <dd className="text-fg-2">{dateTime(period.expires_at)}</dd>
          </div>
        )}
      </dl>
    </motion.article>
  );
}

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

/** 列表视图的一行：名称与协议 → 用量条与上下行 → 状态与周期；窄屏时纵向堆叠。 */
export function NodeUsageRow({ row, index }: { row: NodeRow; index: number }) {
  const reduce = useReducedMotion();
  const { node, usage, sample, period, source } = row;
  const meta = sourceMeta[source];
  const { resetPending, label, tint, billed, ratio, barTone, stale } = nodeState(row);
  const unlimited = usage.limit === 0;
  const color = barTone ? `var(${toneVar[barTone]})` : 'var(--fg-4)';
  const width = unlimited ? 100 : ratio === null ? 0 : Math.max(ratio > 0 ? 2 : 0, Math.min(1, ratio) * 100);
  const known = Boolean(sample?.reported_at);
  const status = <StatusLabel label={label} tint={tint} />;
  return (
    <motion.li
      aria-label={`${meta.label}入站 ${node.name}`}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? { duration: 0 } : { duration: 0.26, delay: Math.min(index, 8) * 0.04, ease: EASE_OUT }}
      className="grid gap-3 px-4 py-3.5 transition-colors hover:bg-hover/40 sm:px-5 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_9rem] md:items-center md:gap-8"
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-14 font-medium text-fg" title={node.name}>
            {node.name}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge
              title={meta.hint}
              className={cn('shadow-none', tintClasses[meta.tint].soft, tintClasses[meta.tint].text)}
            >
              {meta.label}
            </Badge>
            <Badge variant="secondary" className="font-mono uppercase">
              {protocolNames[node.protocol] ?? (node.protocol || '未知协议')}
            </Badge>
            {usage.rule.multiplier !== 1 && <Badge className="font-normal tnum">×{usage.rule.multiplier}</Badge>}
            <span className="truncate text-12 text-fg-3">{node.region || '节点信息待上报'}</span>
          </div>
        </div>
        <div className="shrink-0 md:hidden">{status}</div>
      </div>

      <div className={cn('flex min-w-0 flex-col gap-1.5', stale && 'opacity-70')}>
        <div className="flex items-baseline justify-between gap-3 tnum">
          <span className="text-13 text-fg-3">
            <span className="text-14 font-medium text-fg">{billed === null ? '—' : formatGiB(billed)}</span>
            {unlimited ? ' · 不限额度' : ` / ${formatGiB(usage.limit)}`}
          </span>
          {ratio !== null && (
            <span className="text-12 font-medium" style={{ color }}>
              {`${(ratio * 100).toFixed(ratio >= 0.1 ? 0 : 1)}%`}
            </span>
          )}
        </div>
        <div
          role="progressbar"
          aria-label="计费用量占额度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={ratio === null ? undefined : Math.round(Math.min(1, ratio) * 100)}
          aria-valuetext={unlimited ? '不限额度' : ratio === null ? '等待上报' : undefined}
          className="relative h-1.5 overflow-hidden rounded-full bg-track"
        >
          <span
            className="absolute inset-y-0 left-0 rounded-full"
            style={{
              width: `${width}%`,
              background: unlimited
                ? `repeating-linear-gradient(135deg, color-mix(in oklab, ${color} 28%, transparent) 0 6px, color-mix(in oklab, ${color} 14%, transparent) 6px 12px)`
                : `linear-gradient(90deg, color-mix(in oklab, ${color} 55%, transparent), ${color})`,
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-11 text-fg-3 tnum">
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1" title="实际上行">
              <HugeiconsIcon icon={ArrowUp} className="size-3 text-violet" strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">实际上行</span>
              {known ? formatBytes(sample?.uplink ?? 0) : '—'}
            </span>
            <span className="flex items-center gap-1" title="实际下行">
              <HugeiconsIcon icon={ArrowDown} className="size-3 text-teal" strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">实际下行</span>
              {known ? formatBytes(sample?.downlink ?? 0) : '—'}
            </span>
          </span>
          <span>
            {[
              stale && '最近上报',
              !unlimited && (billed === null ? '等待用量上报' : `剩余 ${formatGiB(Math.max(0, usage.limit - billed))}`),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {resetPending && <p className="text-12 text-amber">重置处理中，当前仍显示重置前的上报数据。</p>}
      </div>

      <div className="hidden flex-col items-end gap-1 text-right md:flex">
        {status}
        <span className="text-11 text-fg-3 tnum">
          {source === 'direct'
            ? `绑定至 ${dateTime(period.expires_at, shortDate)}`
            : period.is_reset
              ? sample?.next_reset
                ? `${dateTime(sample.next_reset, shortDate)} 重置`
                : '按周期重置'
              : '不自动重置'}
        </span>
      </div>
    </motion.li>
  );
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function dateTime(value: string | null | undefined, format: Intl.DateTimeFormat = dateFormat) {
  if (!value) return '—';
  const time = Date.parse(value);
  return Number.isFinite(time) && time > 0 ? format.format(time) : '—';
}

/** 门户卡片：实色表面 + 细描边，不加投影。 */
export const panelClass = 'min-w-0 rounded-card bg-surface shadow-[inset_0_0_0_1px_var(--line)]';

export function Panel({
  className,
  children,
  ...rest
}: { className?: string; children?: ReactNode } & Omit<ComponentPropsWithoutRef<'section'>, 'className' | 'children'>) {
  return (
    <section className={cn(panelClass, className)} {...rest}>
      {children}
    </section>
  );
}
