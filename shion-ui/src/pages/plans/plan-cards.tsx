import {
  CheckIcon as Check,
  EllipsisIcon as Ellipsis,
  NetworkIcon as Network,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  SparklesIcon as Sparkles,
  StarIcon as Star,
  TrashIcon as Trash2,
  UsersIcon as Users,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useLayoutEffect, useRef } from 'react';
import { CountryFlag } from '@/components/display/country-flag';
import { addTileClass } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import { billingLabel, limitRange, type ProxyPlan, resolveLimits } from '@/services/plans/model';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { formatGiB } from '@/utils/format';

export type PlanCardActions = {
  onEdit: (plan: ProxyPlan) => void;
  onInbounds: (plan: ProxyPlan) => void;
  onDelete: (plan: ProxyPlan) => void;
  onFavorite: (plan: ProxyPlan) => void;
};

/** Inbound sync: applied / total; a missing, unauthorisable or blocked inbound counts as blocked. */
export function planSync(plan: ProxyPlan, options: InboundOption[]) {
  const linked = plan.inbounds.map((rule) => options.find((option) => option.key === rule.key));
  const applied = linked.filter(
    (option) => option?.enabled && option.serverEnabled && !option.authError && option.sync === 'applied',
  ).length;
  const blocked = linked.filter(
    (option) => !option?.enabled || !option.serverEnabled || option.authError || option.sync === 'blocked',
  ).length;
  return { total: linked.length, applied, blocked };
}

/** 各入站独立计额，混合套餐单独标出不限额入站。 */
export function planQuota(plan: ProxyPlan) {
  if (!plan.inbounds.length) return null;
  const quotas = plan.inbounds.map((rule) => rule.traffic_limit_gb ?? plan.traffic_limit_gb);
  if (quotas.every((value) => value === 0)) return { value: '不限', unit: '流量' };
  if (quotas.includes(0)) return { value: '部分不限', unit: '' };
  const [value, unit] = formatGiB(quotas.reduce((sum, quota) => sum + quota, 0)).split(' ');
  return { value, unit };
}

function cycleLabel(days: number) {
  if (days === 365) return '年';
  if (days === 30) return '月';
  if (days === 7) return '周';
  return `${days} 天`;
}

/** Plan-wide limits, read across the inbound rules. */
function limitFeatures(plan: ProxyPlan) {
  const rules = plan.inbounds.length ? plan.inbounds.map((rule) => resolveLimits(plan, rule)) : [plan];
  const speed = limitRange(
    rules.map((rule) => rule.speed_limit_mbps),
    'Mbps',
    '不限速',
  );
  const connection = limitRange(
    rules.map((rule) => rule.connection_limit),
    '个连接',
    '不限并发连接',
  );
  const filters = new Set(rules.map((rule) => rule.ip_filter.mode));
  const billing = new Set(rules.map(billingLabel));
  return [
    { key: 'billing', label: billing.size === 1 ? billingLabel(rules[0]) : '按入站分别计费' },
    { key: 'reset', label: plan.is_reset ? `每月 ${plan.reset_day} 日重置流量` : '周期内不重置流量' },
    { key: 'speed', label: speed },
    { key: 'conn', label: connection },
    {
      key: 'ip',
      label: `历史 IP 上限 · ${limitRange(
        rules.map((rule) => rule.ip_limit),
        '个',
        '不限',
      )}`,
    },
    {
      key: 'filter',
      label: `来源名单 · ${filters.size > 1 ? '按入站设置' : { off: '关闭', allow: '白名单', deny: '黑名单' }[rules[0].ip_filter.mode]}`,
    },
  ];
}

const VISIBLE_INBOUNDS = 4;

function PlanCard({
  plan,
  index,
  users,
  options,
  actions,
  featured,
  pending,
}: {
  plan: ProxyPlan;
  index: number;
  users: number;
  options: InboundOption[];
  actions: PlanCardActions;
  /** 是否推荐；切换请求进行中时为目标状态。 */
  featured: boolean;
  pending: boolean;
}) {
  const sync = planSync(plan, options);
  const quota = planQuota(plan);
  // 只在本次操作切换后播放星标动画，首次加载已推荐的套餐不播放。
  const toggled = useRef(false);
  const headingId = `plan-${plan.id}`;
  const syncTone = !sync.total
    ? 'bg-fg-4'
    : sync.blocked
      ? 'bg-rose'
      : sync.applied === sync.total
        ? 'bg-teal'
        : 'bg-amber';

  return (
    <article
      data-plan-id={plan.id}
      aria-labelledby={headingId}
      style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
      className={cn(
        'group/card relative flex rise-in flex-col rounded-panel bg-raised transition-[box-shadow,translate] duration-300 ease-[var(--ease-out)] hover:-translate-y-0.5 hover:shadow-popover motion-reduce:transition-none motion-reduce:hover:translate-y-0',
        featured ? 'ring-2 ring-accent' : 'ring-1 ring-line hover:ring-line-strong',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 h-40 rounded-t-panel bg-[linear-gradient(180deg,var(--accent-soft),transparent)] transition-opacity duration-500 ease-[var(--ease-out)] motion-reduce:transition-none',
          featured ? 'opacity-100' : 'opacity-0',
        )}
      />

      <header className="flex items-start gap-2 px-5 pt-5">
        <div className="min-w-0 flex-1">
          <p className="flex h-5 items-center gap-2">
            <span className="truncate mono-label text-fg-3">{plan.group_name || '未分组'}</span>
            {/* 推荐标记：宽度从 0 展开并淡入，取消时收起。 */}
            <span
              aria-hidden={!featured}
              className={cn(
                'inline-grid shrink-0 transition-[grid-template-columns,opacity,scale] duration-300 ease-[var(--ease-out)] motion-reduce:transition-none',
                featured ? 'grid-cols-[1fr] opacity-100' : 'scale-90 grid-cols-[0fr] opacity-0',
              )}
            >
              <span className="min-w-0 overflow-hidden">
                <span className="inline-flex h-5 items-center gap-1 rounded-pill bg-accent px-2 text-11 font-medium whitespace-nowrap text-on-accent">
                  <HugeiconsIcon icon={Sparkles} className="size-3" strokeWidth={2} aria-hidden="true" />
                  推荐
                </span>
              </span>
            </span>
          </p>
          <h3 id={headingId} className="mt-1.5 truncate text-16 leading-6 font-medium text-fg">
            <button
              type="button"
              onClick={() => actions.onEdit(plan)}
              className="outline-none after:absolute after:inset-0 after:z-[1] after:rounded-panel focus-visible:after:ring-2 focus-visible:after:ring-accent"
            >
              {plan.name}
            </button>
          </h3>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-pressed={featured}
          aria-label={`${featured ? '取消推荐' : '设为推荐'} ${plan.name}`}
          title={featured ? '取消推荐' : '设为推荐（置顶并突出显示）'}
          aria-busy={pending || undefined}
          className={cn('relative z-10', featured ? 'text-amber' : 'text-fg-3')}
          onClick={() => {
            if (pending) return;
            toggled.current = true;
            actions.onFavorite(plan);
          }}
        >
          <HugeiconsIcon
            key={featured ? 'on' : 'off'}
            aria-hidden="true"
            icon={Star}
            strokeWidth={1.75}
            className={cn(featured && 'fill-current', toggled.current && (featured ? 'star-pop' : 'star-drop'))}
          />
        </Button>
        <MenuRoot>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`${plan.name} 操作`}
                className="relative z-10 -mr-1.5 text-fg-3"
              />
            }
          >
            <HugeiconsIcon aria-hidden="true" icon={Ellipsis} strokeWidth={1.75} />
          </MenuTrigger>
          <MenuContent align="end" className="min-w-36">
            <MenuGroup>
              <MenuItem onClick={() => actions.onEdit(plan)}>
                <HugeiconsIcon aria-hidden="true" icon={Pencil} strokeWidth={1.5} />
                编辑套餐
              </MenuItem>
              <MenuItem onClick={() => actions.onInbounds(plan)}>
                <HugeiconsIcon aria-hidden="true" icon={Network} strokeWidth={1.5} />
                管理入站
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => actions.onDelete(plan)}>
              <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
              删除套餐
            </MenuItem>
          </MenuContent>
        </MenuRoot>
      </header>

      <p className="relative mx-5 mt-1 line-clamp-2 min-h-10 text-13 leading-5 text-pretty text-fg-3">
        {plan.description || '没有填写描述。'}
      </p>

      <div className="relative mx-5 mt-5 flex items-baseline gap-1.5">
        {quota ? (
          <>
            <span className="text-[34px] leading-none font-semibold tracking-tight text-fg tnum">{quota.value}</span>
            <span className="text-14 font-medium text-fg-2">{quota.unit}</span>
          </>
        ) : (
          <span className="text-[34px] leading-none font-semibold tracking-tight text-fg-4">—</span>
        )}
        <span className="ml-0.5 text-13 text-fg-3">/ {plan.is_reset ? '月' : cycleLabel(plan.cycle_days)}</span>
      </div>
      <p className="relative mx-5 mt-2 text-12 text-fg-3 tnum">
        {quota
          ? `${plan.cycle_days} 天有效 · ${plan.inbounds.length} 个入站独立计额`
          : '尚未关联入站，用户暂无访问授权'}
      </p>

      <div className="relative mx-5 mt-5">
        <Button
          variant={featured ? 'primary' : 'outline'}
          size="md"
          className="relative z-10 w-full"
          onClick={() => actions.onInbounds(plan)}
        >
          <HugeiconsIcon aria-hidden="true" icon={Network} strokeWidth={1.75} />
          管理入站
        </Button>
      </div>

      <div className="relative mx-5 mt-5 flex flex-1 flex-col gap-4 border-t border-line-subtle pt-4">
        <section aria-label="包含的入站" className="flex flex-col gap-2">
          <h4 className="mono-label text-fg-3">包含线路</h4>
          {plan.inbounds.length === 0 ? (
            <p className="text-12 text-fg-3">在「管理入站」中选择服务器入站。</p>
          ) : (
            <ul className="flex flex-col gap-2 text-13">
              {plan.inbounds.slice(0, VISIBLE_INBOUNDS).map((rule) => {
                const option = options.find((item) => item.key === rule.key);
                return (
                  <li key={rule.key} className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded-full',
                        option ? 'bg-accent-soft text-accent-text' : 'bg-rose-soft text-rose',
                      )}
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Check} className="size-2.5" strokeWidth={3} />
                    </span>
                    {option && <CountryFlag country={option.country} className="size-3.5" />}
                    <span
                      className="min-w-0 flex-1 truncate text-fg-2"
                      title={option ? `${option.serverName} · ${option.tag}` : rule.key}
                    >
                      {option ? (
                        <>
                          {option.serverName}
                          <span className="text-fg-3"> · {protocolLabels[option.protocol]}</span>
                        </>
                      ) : (
                        <span className="text-rose">入站已删除</span>
                      )}
                    </span>
                    <span className="shrink-0 text-12 text-fg-3 tnum">
                      {(rule.traffic_limit_gb ?? plan.traffic_limit_gb) === 0
                        ? '不限'
                        : formatGiB(rule.traffic_limit_gb ?? plan.traffic_limit_gb)}
                      {(rule.multiplier ?? plan.multiplier) !== 1 && (
                        <span className="ml-1 text-amber">×{rule.multiplier ?? plan.multiplier}</span>
                      )}
                    </span>
                  </li>
                );
              })}
              {plan.inbounds.length > VISIBLE_INBOUNDS && (
                <li className="pl-6.5 text-12 text-fg-3">另有 {plan.inbounds.length - VISIBLE_INBOUNDS} 条线路</li>
              )}
            </ul>
          )}
        </section>

        <section aria-label="计费与限制" className="flex flex-col gap-2">
          <h4 className="mono-label text-fg-3">计费与限制</h4>
          <ul className="flex flex-col gap-2 text-13 text-fg-2">
            {limitFeatures(plan).map((feature) => (
              <li key={feature.key} className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex size-4 shrink-0 items-center justify-center rounded-full bg-inset text-fg-2"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Check} className="size-2.5" strokeWidth={3} />
                </span>
                {feature.label}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <footer className="relative mt-5 flex items-center justify-between gap-3 border-t border-line-subtle px-5 py-3 text-12 text-fg-3 tnum">
        <span className="flex items-center gap-1.5">
          <HugeiconsIcon icon={Users} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {users ? `${users} 位用户在用` : '暂无用户'}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', syncTone)} />
          <span className="truncate">
            {sync.total
              ? `同步 ${sync.applied}/${sync.total}${sync.blocked ? ` · 阻塞 ${sync.blocked}` : ''}`
              : '未关联入站'}
          </span>
        </span>
      </footer>
    </article>
  );
}

/** Pricing-style plan cards: recommended plans first, then by group and name; a trailing card adds a plan. */
export function PlanCards({
  plans,
  userCounts,
  options,
  actions,
  favoritePending = {},
  onCreate,
}: {
  plans: ProxyPlan[];
  userCounts: Record<string, number>;
  options: InboundOption[];
  actions: PlanCardActions;
  /** 推荐切换请求进行中的套餐 → 目标状态，先按目标状态显示与排序。 */
  favoritePending?: Record<string, boolean>;
  onCreate: () => void;
}) {
  const collator = new Intl.Collator('zh-CN', { numeric: true });
  const featured = (plan: ProxyPlan) => favoritePending[plan.id] ?? plan.is_favorite;
  const ordered = [...plans].sort(
    (a, b) =>
      Number(featured(b)) - Number(featured(a)) ||
      (a.group_name === '' ? 1 : 0) - (b.group_name === '' ? 1 : 0) ||
      collator.compare(a.group_name, b.group_name) ||
      a.cycle_days - b.cycle_days ||
      collator.compare(a.name, b.name),
  );
  const grid = useRef<HTMLDivElement>(null);
  const layout = useRef<{ order: string; positions: Map<string, { x: number; y: number }> } | null>(null);
  const order = ordered.map((plan) => plan.id).join(',');
  // 顺序变化（例如设为推荐后置顶）时，卡片从原位置平滑移动到新位置（FLIP）。只在顺序变化时动画，
  // 轮询刷新、窗口尺寸变化不会触发；位置相对网格计算，不受页面滚动影响。
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const cards = [...element.querySelectorAll<HTMLElement>(':scope > [data-plan-id]')];
    const positions = new Map(
      cards.map((card) => [card.dataset.planId ?? '', { x: card.offsetLeft, y: card.offsetTop }]),
    );
    const previous = layout.current;
    layout.current = { order, positions };
    if (!previous || previous.order === order || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const card of cards) {
      const from = previous.positions.get(card.dataset.planId ?? '');
      const to = positions.get(card.dataset.planId ?? '');
      if (!from || !to) continue;
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      // 移动距离最远的（通常是刚置顶的）卡片浮在上层。
      card.style.zIndex = String(Math.round(Math.hypot(dx, dy)));
      const animation = card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
        duration: 460,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      });
      const reset = () => {
        card.style.zIndex = '';
      };
      animation.onfinish = reset;
      animation.oncancel = reset;
    }
  });
  return (
    <div ref={grid} className="relative grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {ordered.map((plan, index) => (
        <PlanCard
          key={plan.id}
          plan={plan}
          index={index}
          users={userCounts[plan.id] ?? 0}
          options={options}
          actions={actions}
          featured={featured(plan)}
          pending={plan.id in favoritePending}
        />
      ))}
      <button
        type="button"
        onClick={onCreate}
        style={{ animationDelay: `${Math.min(ordered.length, 12) * 40}ms` }}
        className={cn(
          addTileClass,
          'flex min-h-64 rise-in flex-col items-center justify-center gap-3 rounded-panel text-13 outline-none focus-visible:ring-2 focus-visible:ring-accent',
        )}
      >
        <span className="flex size-9 items-center justify-center rounded-full bg-inset shadow-[inset_0_0_0_1px_var(--line)]">
          <HugeiconsIcon icon={Plus} className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        新增套餐
      </button>
    </div>
  );
}
