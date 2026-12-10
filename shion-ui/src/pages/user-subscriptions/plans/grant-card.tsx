import {
  ArrowRight01Icon as ArrowRight,
  PencilIcon as Pencil,
  Unlink01Icon as Unlink,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useId } from 'react';
import type { DirectBinding } from '@/apis/plans';
import { Tag } from '@/components/display/cells';
import { CountryFlag } from '@/components/display/country-flag';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { SourceBindings } from '@/pages/user-subscriptions/plans/source-bindings';
import { QuotaBar } from '@/pages/user-subscriptions/plans/user-plans';
import type { SubscriberPanelActions } from '@/pages/user-subscriptions/subscriber-panel';
import { type InboundUsage, limitLabel, modeLabel, type PlanInbound, type TrafficMode } from '@/services/plans/model';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { formatDate, formatGiB } from '@/utils/format';

export type GrantEntry = {
  /** 同一入站不会同时来自套餐和直绑，来源前缀只用于稳定 key。 */
  id: string;
  key: string;
  option: InboundOption | undefined;
  binding: DirectBinding | null;
  /** 授权来源名称：套餐名或「直绑」。 */
  source: string;
  usage: Pick<InboundUsage, 'available' | 'billed' | 'limit' | 'ratio' | 'up' | 'down' | 'connections' | 'nextReset'>;
  /** 生效规则：套餐入站已合并用户覆盖。 */
  rule: PlanInbound;
  mode: TrafficMode;
  period: {
    enabled: boolean;
    expires_at: string;
    is_reset: boolean;
    reset_day: number;
  };
};
const directionLabels = {
  total: '上传 + 下载',
  upload: '仅上传',
  download: '仅下载',
};
const filterLabels = {
  off: '关闭',
  allow: '白名单',
  deny: '黑名单',
};
const longDate = (value: string | number) =>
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
function remainingLabel({ available, limit, billed }: GrantEntry['usage']) {
  if (!available) return '待确认用量';
  return limit === 0 ? '不限额度' : `剩余 ${formatGiB(Math.max(0, limit - billed))}`;
}
function FlagWell({ option, size = 'md' }: { option: InboundOption | undefined; size?: 'md' | 'lg' }) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        size === 'lg' ? 'size-9' : 'size-8',
      )}
    >
      {option && <CountryFlag country={option.country} className="size-4" />}
    </span>
  );
}

/** 入站授权卡片：只保留服务器、入站、来源和用量；整张卡片打开详情。 */
export function GrantCard({ entry, onOpen }: { entry: GrantEntry; onOpen: () => void }) {
  const titleId = useId();
  const { key, option, binding, usage, period } = entry;
  const name = option ? `${option.serverName} / ${option.tag}` : key;
  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        'group/grant relative flex flex-col gap-2.5 rounded-card bg-raised p-3 shadow-[inset_0_0_0_1px_var(--line)] transition-shadow duration-150 hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
        !period.enabled && 'opacity-80',
      )}
    >
      <header className="flex min-w-0 items-center gap-2.5">
        <FlagWell option={option} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 id={titleId} className="min-w-0 text-13 font-medium text-fg">
            <button
              type="button"
              onClick={onOpen}
              aria-haspopup="dialog"
              title="查看授权详情"
              className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
            >
              {option?.serverName ?? '入站已删除'}
            </button>
          </h4>
          <p className="flex min-w-0 items-center gap-1.5 text-11 text-fg-3">
            <span className="min-w-0 truncate font-mono">{option?.tag ?? key}</span>
            {option && <span className="shrink-0">· {protocolLabels[option.protocol]}</span>}
          </p>
        </div>
        {!period.enabled && <Tag>已暂停</Tag>}
        {binding ? <Tag tint="violet">直绑</Tag> : <Tag>套餐</Tag>}
        <HugeiconsIcon
          icon={ArrowRight}
          className="size-3.5 shrink-0 text-fg-4 transition-transform duration-150 group-hover/grant:translate-x-0.5 group-hover/grant:text-fg-2 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </header>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-3 text-12 text-fg-3 tnum">
          <span className="min-w-0 truncate">
            <span className="text-14 font-medium text-fg">{usage.available ? formatGiB(usage.billed) : '—'}</span> /{' '}
            {limitLabel(usage.limit)}
          </span>
          <span className="shrink-0">{remainingLabel(usage)}</span>
        </div>
        <QuotaBar
          ratio={usage.ratio}
          unlimited={usage.limit === 0}
          available={usage.available}
          label={`${name} 计费用量`}
        />
      </div>
    </article>
  );
}
function Fact({ label, value, wide, action }: { label: string; value: string; wide?: boolean; action?: ReactNode }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 bg-raised px-3 py-2', wide && 'sm:col-span-2')}>
      <dt className="text-11 text-fg-3">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2">
        <span className={cn('min-w-0 flex-1 text-12 text-fg-2 tnum', wide ? 'break-all' : 'truncate')} title={value}>
          {value}
        </span>
        {action && <span className="-my-1 flex shrink-0 items-center gap-1">{action}</span>}
      </dd>
    </div>
  );
}

/**
 * 入站授权详情：用量 → 信息列表（来源与操作、有效期、规则、来源名单、已绑定 IP）；
 * 直绑的编辑 / 解除与套餐入站的管理入口都在「授权来源」一行，底部只有关闭。
 */
export function GrantDialog({
  open,
  entry,
  userId,
  pending,
  actions,
  onClose,
}: {
  open: boolean;
  entry: GrantEntry;
  userId: string;
  pending: boolean;
  actions: SubscriberPanelActions;
  onClose: () => void;
}) {
  const { key, option, binding, usage, rule, mode, period } = entry;
  const name = option ? `${option.serverName} / ${option.tag}` : key;
  const filter = rule.ip_filter;
  const entries = filter.entries.filter(Boolean);
  const reset = period.is_reset
    ? `每月 ${period.reset_day} 日${usage.nextReset ? ` · 下次 ${monthDay(usage.nextReset)}` : ''}`
    : '不重置';
  const traffic = [
    {
      label: '上行',
      value: usage.available ? formatGiB(usage.up) : '—',
    },
    {
      label: '下行',
      value: usage.available ? formatGiB(usage.down) : '—',
    },
    {
      label: '连接',
      value: `${usage.available ? usage.connections : '—'} / ${rule.connection_limit || '不限'}`,
    },
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={560}
      icon={<FlagWell option={option} size="lg" />}
      title={option?.serverName ?? '入站已删除'}
      description={
        option ? `${option.tag} · ${protocolLabels[option.protocol]} · ${option.port}` : `${key} · 关联仍保留`
      }
      bodyClassName="flex flex-col gap-4 pb-5 [&>*]:shrink-0"
      footer={
        <>
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <section
        aria-label="计费用量"
        className="flex flex-col gap-2 rounded-control bg-inset/60 p-3.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
      >
        <div className="flex items-baseline justify-between gap-3 text-12 text-fg-3 tnum">
          <span className="min-w-0 truncate">
            <span className="text-20 leading-7 font-medium text-fg">
              {usage.available ? formatGiB(usage.billed) : '—'}
            </span>{' '}
            / {limitLabel(usage.limit)}
          </span>
          <span className="shrink-0">{remainingLabel(usage)}</span>
        </div>
        <QuotaBar
          ratio={usage.ratio}
          unlimited={usage.limit === 0}
          available={usage.available}
          label={`${name} 计费用量`}
        />
        <dl className="mt-1 grid grid-cols-3 gap-3">
          {traffic.map((item) => (
            <div key={item.label} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-11 text-fg-3">{item.label}</dt>
              <dd className="truncate text-13 font-medium text-fg tnum">{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <dl className="grid gap-px overflow-hidden rounded-control bg-line-subtle ring-1 ring-line-subtle sm:grid-cols-2">
        <Fact
          wide
          label="授权来源"
          value={binding ? '直绑入站' : `套餐 · ${entry.source}`}
          action={
            binding ? (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-fg-2"
                  disabled={pending}
                  onClick={() => {
                    onClose();
                    actions.onEditBinding(binding);
                  }}
                >
                  <HugeiconsIcon aria-hidden="true" icon={Pencil} />
                  编辑
                </Button>
                <ConfirmPopover
                  title="解除直绑入站？"
                  description="撤销此入站授权和旧外链，保留历史计费。"
                  confirmText="解除"
                  variant="destructive"
                  onConfirm={() => actions.onRemoveBinding(binding)}
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-fg-2 hover:bg-rose/10 hover:text-rose"
                      disabled={pending}
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Unlink} />
                      解除
                    </Button>
                  }
                />
              </>
            ) : (
              <ButtonLink to="/plans" variant="ghost" size="xs" className="text-fg-2" onClick={onClose}>
                管理套餐入站
              </ButtonLink>
            )
          }
        />
        <Fact label="有效期至" value={`${longDate(period.expires_at)}${period.enabled ? '' : ' · 已暂停'}`} />
        <Fact label="流量重置" value={reset} />
        <Fact label="限速" value={rule.speed_limit_mbps ? `${rule.speed_limit_mbps} Mbps` : '不限'} />
        <Fact
          label="计费方式"
          value={`${directionLabels[rule.traffic_direction ?? 'total']} · ${modeLabel(mode)} · ×${rule.multiplier}`}
        />
        <Fact
          wide
          label="来源名单"
          value={
            filter.mode === 'off'
              ? filterLabels.off
              : `${filterLabels[filter.mode]} · ${entries.join('、') || '无条目'}`
          }
        />
        {option ? (
          <SourceBindings user={userId} inbound={key} limit={rule.ip_limit} filter={filter} />
        ) : (
          <Fact wide label="已绑定 IP" value={`上限 ${rule.ip_limit ? `${rule.ip_limit} 个` : '不限'} · 入站已删除`} />
        )}
      </dl>

      <p className="text-11 text-fg-4">授权变更独立同步。</p>
    </Dialog>
  );
}
