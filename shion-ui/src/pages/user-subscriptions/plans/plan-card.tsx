import {
  CalendarClockIcon as CalendarClock,
  GaugeIcon as Gauge,
  PackageIcon as Package,
  PauseIcon as Pause,
  PlayIcon as Play,
  Unlink01Icon as Unlink,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { StatusDot } from '@/components/display/cells';
import { TintGlow } from '@/components/display/tint-glow';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { HelpPopover } from '@/components/feedback/help-popover';
import { Button } from '@/components/ui/button';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import type { GrantEntry } from '@/pages/user-subscriptions/plans/grant-card';
import type { SubscriberPanelActions } from '@/pages/user-subscriptions/subscriber-panel';
import {
  assignmentState,
  daysUntil,
  modeLabel,
  type ProxyPlan,
  stateMeta,
  type UserPlan,
} from '@/services/plans/model';
import { formatDate } from '@/utils/format';

const fullDate = (value: string) =>
  formatDate(value, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
const monthDay = (value: number) =>
  formatDate(value, {
    month: 'numeric',
    day: 'numeric',
  });

/** 有效期读数：按状态显示剩余、开始或已到期的天数。 */
function periodReading(assignment: UserPlan, state: ReturnType<typeof assignmentState>, now: number) {
  if (state === 'pending')
    return {
      label: '距离开始',
      value: String(daysUntil(assignment.starts_at, now)),
      unit: '天',
    };
  if (state === 'expired') {
    const days = Math.abs(daysUntil(assignment.expires_at, now));
    return days
      ? {
          label: '已到期',
          value: String(days),
          unit: '天',
        }
      : {
          label: '已到期',
          value: '今天',
          unit: '',
        };
  }
  return {
    label: '剩余',
    value: String(daysUntil(assignment.expires_at, now)),
    unit: '天',
  };
}

/** 套餐卡片：名称与状态、有效期进度、入站与计费摘要，以及续期、用量、暂停和解绑。 */
export function PlanCard({
  assignment,
  plan,
  grants,
  pending,
  actions,
}: {
  assignment: UserPlan;
  plan: ProxyPlan | undefined;
  /** 此套餐带来的入站授权（不含直绑）。 */
  grants: GrantEntry[];
  pending: boolean;
  actions: SubscriberPanelActions;
}) {
  const now = Date.now();
  const state = assignmentState(assignment, now);
  const left = daysUntil(assignment.expires_at, now);
  const paused = !assignment.enabled;
  const tint: Tint | null = paused
    ? null
    : !plan || state === 'expired'
      ? 'rose'
      : state === 'pending'
        ? 'sky'
        : left <= 7
          ? 'amber'
          : 'teal';
  const starts = Date.parse(assignment.starts_at);
  const span = Date.parse(assignment.expires_at) - starts;
  const elapsed = span > 0 ? Math.min(1, Math.max(0, (now - starts) / span)) : 1;
  const reading = periodReading(assignment, state, now);
  const resets = grants.map((grant) => grant.usage.nextReset).filter((value): value is number => value !== null);
  const nextReset = resets.length
    ? monthDay(Math.min(...resets))
    : assignment.is_reset
      ? `每月 ${assignment.reset_day} 日`
      : '不重置';
  const reported = grants.filter((grant) => grant.usage.available).length;
  const stats = [
    {
      label: '入站',
      value: plan ? String(plan.inbounds.length) : '—',
    },
    {
      label: '计费',
      value: plan ? modeLabel(plan.traffic_mode) : '—',
    },
    {
      label: '下次重置',
      value: nextReset,
    },
    {
      label: '已上报',
      value: plan ? `${reported} / ${grants.length}` : '—',
      warn: reported < grants.length,
    },
  ];
  const subtitle = plan
    ? [plan.group_name, `${plan.cycle_days} 天周期`].filter(Boolean).join(' · ')
    : '套餐已删除，授权记录仍保留';
  return (
    <article aria-label={`套餐 ${plan?.name ?? '已删除'}`} className="group/card glass-card flex flex-col rounded-card">
      {tint && <TintGlow tint={tint} />}
      <div className="flex flex-col gap-4 p-4">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={cn(
              'flex size-9 shrink-0 items-center justify-center rounded-control',
              tint ? cn(tintClasses[tint].soft, tintClasses[tint].text) : 'bg-inset text-fg-3',
            )}
          >
            <HugeiconsIcon icon={Package} className="size-4.5" strokeWidth={1.5} />
          </span>
          <div className="min-w-0 flex-1">
            <h4 className={cn('truncate text-14 leading-5 font-medium', plan ? 'text-fg' : 'text-rose')}>
              {plan?.name ?? '套餐已删除'}
            </h4>
            <p className="mt-0.5 truncate text-12 text-fg-3">{subtitle}</p>
          </div>
          <span className="shrink-0 pt-0.5">
            {paused ? (
              <StatusDot label="已暂停" hollow />
            ) : (
              <StatusDot tint={stateMeta[state].tint} label={stateMeta[state].label} hollow={stateMeta[state].hollow} />
            )}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <p className="flex items-baseline gap-1.5 text-12 text-fg-3">
            {reading.label}
            <span
              className={cn(
                'text-[26px] leading-8 font-medium tracking-tight tnum',
                tint ? tintClasses[tint].text : 'text-fg-2',
              )}
            >
              {reading.value}
            </span>
            {reading.unit}
          </p>
          <div
            role="progressbar"
            aria-label="套餐有效期进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(elapsed * 100)}
            className="h-1.5 overflow-hidden rounded-full bg-track"
          >
            <span
              className={cn('block h-full rounded-full', tint ? tintClasses[tint].fill : 'bg-fg-4')}
              style={{
                width: `${elapsed * 100}%`,
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 text-11 text-fg-3 tnum">
            <span>{fullDate(assignment.starts_at)}</span>
            <span>{fullDate(assignment.expires_at)}</span>
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-4 divide-x divide-line-subtle border-t border-line-subtle">
        {stats.map((item) => (
          <div key={item.label} className="flex min-w-0 flex-col gap-0.5 px-3 py-2 max-sm:px-2">
            <dt className="truncate text-11 text-fg-3">{item.label}</dt>
            <dd
              className={cn('truncate text-12 font-medium tnum', item.warn ? 'text-amber' : 'text-fg')}
              title={item.value}
            >
              {item.value}
            </dd>
          </div>
        ))}
      </dl>

      <footer className="flex items-center gap-0.5 border-t border-line-subtle bg-inset/40 px-2 py-1.5">
        <Button variant="ghost" size="xs" className="text-fg-2" onClick={actions.onRenew}>
          <HugeiconsIcon aria-hidden="true" icon={CalendarClock} />
          续期
        </Button>
        <Button variant="ghost" size="xs" className="text-fg-2" onClick={actions.onUsage}>
          <HugeiconsIcon aria-hidden="true" icon={Gauge} />
          用量
        </Button>
        <span className="flex-1" />
        <HelpPopover label="暂停与解绑说明" align="end">
          暂停与解绑只影响套餐，直绑入站与已用量保留。
        </HelpPopover>
        <Button
          variant="ghost"
          size="xs"
          className="text-fg-2"
          disabled={pending}
          onClick={() => void actions.onToggle()}
        >
          <HugeiconsIcon aria-hidden="true" icon={paused ? Play : Pause} />
          {paused ? '启用' : '暂停'}
        </Button>
        <ConfirmPopover
          title="解除套餐关联？"
          description="撤销套餐授权和旧订阅外链，直绑入站与历史用量保留。"
          confirmText="解除"
          variant="destructive"
          onConfirm={actions.onUnassign}
          trigger={
            <Button variant="ghost" size="xs" className="text-fg-2" disabled={pending}>
              <HugeiconsIcon aria-hidden="true" icon={Unlink} />
              解绑
            </Button>
          }
        />
      </footer>
    </article>
  );
}
