import { GaugeIcon as Gauge, RotateCcwIcon as RotateCcw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { StatusDot } from '@/components/display/cells';
import { CountryFlag } from '@/components/display/country-flag';
import { Pill } from '@/components/display/pill';
import { EmptyState } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import type { Tint } from '@/constants/tint';
import { cn } from '@/lib/utils';
import {
  assignmentState,
  daysUntil,
  type InboundUsage,
  type LimitOverrides,
  limitLabel,
  modeFactor,
  type PlanInbound,
  type ProxyPlan,
  type ProxyUser,
  type UserPlan,
  usageFor,
  usageStateMeta,
} from '@/services/plans/model';
import { planActions, usePlans } from '@/services/plans/queries';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { confirmDialog } from '@/stores/confirmation';
import { errorMessage } from '@/utils/errors';
import { formatDate, formatGiB, relativeTime } from '@/utils/format';

export type UserPlanRow = {
  user: ProxyUser;
  assignment: UserPlan;
  plan: ProxyPlan | undefined;
};
export function usageTint(ratio: number | null): Tint | null {
  if (ratio === null) return 'sky';
  return ratio >= 0.9 ? 'rose' : ratio >= 0.7 ? 'amber' : 'teal';
}
const barColor: Record<Tint, string> = {
  teal: 'var(--data-teal)',
  amber: 'var(--data-amber)',
  rose: 'var(--data-rose)',
  sky: 'var(--data-sky)',
  violet: 'var(--data-violet)',
  orange: 'var(--data-amber)',
  lime: 'var(--data-lime)',
};

/** 计费用量 / 额度进度条：≥70% 琥珀、≥90% 玫红；不限额度为斜纹满格，未上报为空槽。 */
export function QuotaBar({
  ratio,
  unlimited,
  available,
  label,
}: {
  ratio: number | null;
  unlimited: boolean;
  available: boolean;
  label: string;
}) {
  const color = barColor[usageTint(ratio) ?? 'sky'];
  const width = unlimited
    ? 100
    : !available || ratio === null
      ? 0
      : Math.max(ratio > 0 ? 2 : 0, Math.min(1, ratio) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={available && ratio !== null ? Math.round(Math.min(1, ratio) * 100) : undefined}
      aria-valuetext={unlimited ? '不限额度' : available ? undefined : '等待上报'}
      className="relative h-1.5 overflow-hidden rounded-full bg-track"
    >
      <span
        className={cn('absolute inset-y-0 left-0 rounded-full', !available && 'opacity-50')}
        style={{
          width: `${width}%`,
          background: unlimited
            ? `repeating-linear-gradient(135deg, color-mix(in oklab, ${color} 30%, transparent) 0 5px, color-mix(in oklab, ${color} 12%, transparent) 5px 10px)`
            : color,
        }}
      />
    </div>
  );
}
const percent = (ratio: number | null) => (ratio === null ? '—' : `${(ratio * 100).toFixed(ratio >= 0.1 ? 0 : 1)}%`);
const shortDate = (value: number | string) =>
  formatDate(value, {
    month: 'numeric',
    day: 'numeric',
  });
const hasOverride = (overrides: LimitOverrides | undefined) =>
  Boolean(overrides && Object.values(overrides).some((value) => value !== null));

/** 单个入站的用量卡：标题（服务器 / 入站 / 协议 / 状态）→ 计费用量与额度进度 → 上下行、连接、限速 → 计费公式与重置。 */
function InboundUsageCard({
  rule,
  usage,
  option,
  name,
  assignment,
  onReset,
}: {
  rule: PlanInbound;
  usage: InboundUsage;
  option: InboundOption | undefined;
  name: string;
  assignment: UserPlan;
  onReset: () => void;
}) {
  const meta = usageStateMeta[usage.state];
  const sample = assignment.usage?.[rule.key];
  const overridden = hasOverride(assignment.limit_overrides?.[rule.key]);
  const remaining = usage.limit ? Math.max(0, usage.limit - usage.billed) : null;
  const facts = [
    ['上行', usage.available ? formatGiB(usage.up) : '—'],
    ['下行', usage.available ? formatGiB(usage.down) : '—'],
    ['连接', `${usage.available ? usage.connections : '—'} / ${usage.rule.connection_limit || '不限'}`],
    ['限速', usage.rule.speed_limit_mbps ? `${usage.rule.speed_limit_mbps} Mbps` : '不限'],
  ];
  return (
    <section
      aria-label={name}
      className={cn(
        'flex h-full flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]',
        !usage.available && 'bg-raised/70',
      )}
    >
      <header className="flex flex-col gap-1 px-4 pt-3.5">
        <div className="flex min-w-0 items-center gap-2">
          {option && <CountryFlag country={option.country} className="size-3.5" />}
          <h3 className="min-w-0 flex-1 truncate text-13 font-medium">{option?.serverName ?? '入站已删除'}</h3>
          <StatusDot tint={meta.tint} label={meta.label} hollow={meta.hollow} />
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-mono text-11 text-fg-3">{option?.tag ?? rule.key}</span>
          {option && <Pill mono>{protocolLabels[option.protocol]}</Pill>}
          {overridden && (
            <span title="此用户对该入站设置了个人额度 / 限速 / 连接数覆盖">
              <Pill tone="violet">个人覆盖</Pill>
            </span>
          )}
        </div>
      </header>
      <div className="flex flex-1 flex-col gap-2 px-4 pt-3 pb-3.5">
        <div className="flex items-baseline justify-between gap-3 tnum">
          <p className="min-w-0 truncate text-12 text-fg-3">
            <span className="text-[20px] leading-7 font-semibold tracking-tight text-fg">
              {usage.available ? formatGiB(usage.billed) : '—'}
            </span>
            <span className="ml-1">/ {limitLabel(usage.limit)}</span>
          </p>
          <span className="shrink-0 text-12 font-medium text-fg-2">
            {usage.limit === 0 ? '∞' : percent(usage.ratio)}
          </span>
        </div>
        <QuotaBar
          ratio={usage.ratio}
          unlimited={usage.limit === 0}
          available={usage.available}
          label={`${name} 计费用量占额度`}
        />
        <p className="text-11 text-fg-3 tnum">
          {!usage.available
            ? sample?.reported_at
              ? `未及时上报 · 最近 ${relativeTime(sample.reported_at)}`
              : '等待 Agent 上报'
            : remaining === null
              ? '不限额度'
              : `剩余 ${formatGiB(remaining)}`}
        </p>
      </div>
      <dl className="grid grid-cols-4 border-t border-line-subtle [&>div+div]:border-l [&>div+div]:border-line-subtle">
        {facts.map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
            <dt className="text-11 text-fg-3">{label}</dt>
            <dd className="truncate text-12 tnum">{value}</dd>
          </div>
        ))}
      </dl>
      <footer className="flex items-center justify-between gap-3 border-t border-line-subtle bg-inset/40 py-1.5 pr-2 pl-4">
        <span className="min-w-0 truncate text-11 text-fg-3 tnum">
          ×{modeFactor(usage.mode)} ×{rule.multiplier} · 自 {shortDate(usage.since)}
          {usage.nextReset ? ` · ${shortDate(usage.nextReset)} 重置` : ''}
        </span>
        <Button variant="ghost" size="xs" className="text-fg-3" onClick={onReset}>
          <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
          重置
        </Button>
      </footer>
    </section>
  );
}

/**
 * 用户用量弹窗：顶部为套餐有效期、下次重置与上报情况（不汇总合计，额度按入站独立）；
 * 下方逐入站卡片显示计费用量、额度进度、上下行、连接数、限速与计费公式，可单独重置。
 */
export function UsageDialog({
  row,
  options,
  onClose,
}: {
  row: UserPlanRow;
  options: InboundOption[];
  onClose: () => void;
}) {
  const resetUsage = planActions.resetUsage;
  const assignment = usePlans().data.userPlans.find((item) => item.id === row.assignment.id) ?? row.assignment;
  const { user, plan } = row;
  const reset = async (key: string, name: string) => {
    const ok = await confirmDialog({
      title: `重置「${name}」的用量？`,
      description: '重新发放本周期额度，只影响当前用户的此入站，其他入站不变。探针下次拉取后执行。',
      confirmText: '确认重置',
      variant: 'warning',
    });
    if (!ok) return;
    try {
      await resetUsage(assignment.id, key);
      toast.success('已提交重置，等待 Agent 确认');
    } catch (error) {
      toast.error(errorMessage(error, '重置失败'));
    }
  };
  const items = (plan?.inbounds ?? []).map((rule) => {
    const usage = usageFor(user, assignment, plan as ProxyPlan, rule);
    const option = options.find((item) => item.key === rule.key);
    return {
      rule,
      usage,
      option,
      name: option ? `${option.serverName} · ${option.tag}` : rule.key,
    };
  });
  const reported = items.filter((item) => item.usage.available).length;
  const resets = items.map((item) => item.usage.nextReset).filter((value): value is number => value !== null);
  const nextReset = resets.length ? Math.min(...resets) : null;
  const daysLeft = daysUntil(assignment.expires_at);
  const state = assignmentState(assignment);
  const meta = [
    {
      label: '套餐',
      value: plan?.name ?? '已删除',
    },
    {
      label: '有效期至',
      value: shortDate(assignment.expires_at),
      hint: state === 'expired' ? '已到期' : state === 'pending' ? '未开始' : `剩 ${daysLeft} 天`,
      warn: state !== 'active' || daysLeft <= 7,
    },
    {
      label: '下次重置',
      value: nextReset ? shortDate(nextReset) : assignment.is_reset ? '待上报' : '不重置',
    },
    {
      label: '已上报',
      value: `${reported} / ${items.length}`,
      warn: reported < items.length,
    },
  ];
  return (
    <Dialog
      open
      onClose={onClose}
      width={1180}
      icon={<IconWell icon={Gauge} />}
      title={`用量 · ${user.username}`}
      description="探针本地计费的最近一次真实上报；额度按「用户 × 入站」独立计算，不跨入站共享。"
      bodyClassName="flex flex-col gap-4 pb-5 [&>*]:shrink-0"
      footer={
        <>
          <p className="min-w-0 flex-1 truncate text-12 text-fg-3">重置只影响该用户的单个入站，需等待 Agent 确认。</p>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-4 overflow-hidden rounded-card bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)] max-sm:grid-cols-2 [&>div+div]:border-l [&>div+div]:border-line-subtle">
        {meta.map((item) => (
          <div key={item.label} className="flex min-w-0 flex-col gap-0.5 px-3.5 py-2.5">
            <dt className="truncate text-11 text-fg-3">{item.label}</dt>
            <dd className={cn('truncate text-13 font-medium tnum', item.warn ? 'text-amber' : 'text-fg')}>
              {item.value}
              {item.hint && <span className="ml-1.5 text-11 font-normal text-fg-3">{item.hint}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {items.length === 0 ? (
        <EmptyState size="sm" icon={Gauge} title="没有关联入站" description="当前套餐还没有关联入站，暂无用量。" />
      ) : (
        <div className="grid max-h-[492px] [scrollbar-gutter:stable] auto-rows-[240px] gap-3 overflow-y-auto overscroll-contain sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <InboundUsageCard
              key={item.rule.key}
              {...item}
              assignment={assignment}
              onReset={() => void reset(item.rule.key, item.name)}
            />
          ))}
        </div>
      )}
    </Dialog>
  );
}
