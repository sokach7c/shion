import {
  ChartLineData02Icon as ChartLine,
  Door01Icon as Door,
  Link02Icon as Link2,
  PackageIcon as Package,
  PencilIcon as Pencil,
  PlusIcon as Plus,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { DirectBinding } from '@/apis/plans';
import { StatusDot, Tag } from '@/components/display/cells';
import { Monogram } from '@/components/display/monogram';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { EmptyState } from '@/components/feedback/notice';
import { DetailField, DetailFields, DetailHeader, DetailPanel, DetailSection } from '@/components/panels/detail-panel';
import { Button, IconButton } from '@/components/ui/button';
import { useRetained } from '@/hooks/use-dialog-content';
import { directUsage, type SubscriberRow, subscriberStatusMeta } from '@/pages/user-subscriptions/model';
import { GrantCard, GrantDialog, type GrantEntry } from '@/pages/user-subscriptions/plans/grant-card';
import { PlanCard } from '@/pages/user-subscriptions/plans/plan-card';
import { daysUntil, limitLabel, usageFor } from '@/services/plans/model';
import type { InboundOption } from '@/services/xray/generate';
import { hueOf, initialsOf } from '@/utils/avatar';
import { formatDateTime, formatGiB } from '@/utils/format';

export type SubscriberPanelActions = {
  onPlan: () => void;
  onRenew: () => void;
  onUsage: () => void;
  onToggle: () => Promise<void>;
  onUnassign: () => Promise<void>;
  onBind: () => void;
  onEditBinding: (binding: DirectBinding) => void;
  onRemoveBinding: (binding: DirectBinding) => Promise<void>;
  onRotate: () => Promise<void>;
  onSubscription: () => void;
  onTraffic: () => void;
  onPortal: () => void;
};

/**
 * 用户订阅详情：概况 → 套餐卡片 → 入站授权（精简卡片，点击在弹窗查看规则、连接地址、已绑定 IP 与操作）→ 连接凭据；
 * 订阅外链与用户流量在顶栏图标打开的弹窗中查看，底栏只保留编辑 / 分配套餐。授权变更独立同步。
 */
export function SubscriberPanel({
  row,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  options,
  pending,
  canAssign,
  actions,
}: {
  row: SubscriberRow;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  options: InboundOption[];
  pending: boolean;
  canAssign: boolean;
  actions: SubscriberPanelActions;
}) {
  const { user, assignment, plan, bindings } = row;
  const status = subscriberStatusMeta[row.status];
  const entries: GrantEntry[] = [
    ...(assignment && plan
      ? plan.inbounds.map((rule) => {
          const usage = usageFor(user, assignment, plan, rule);
          return {
            id: `plan:${rule.key}`,
            key: rule.key,
            option: options.find((option) => option.key === rule.key),
            binding: null,
            source: plan.name,
            usage,
            rule: usage.rule,
            mode: usage.mode,
            period: assignment,
          };
        })
      : []),
    ...bindings.map((binding) => ({
      id: `direct:${binding.key}`,
      key: binding.key,
      option: options.find((option) => option.key === binding.key),
      binding,
      source: '直绑',
      usage: directUsage(binding),
      rule: binding,
      mode: binding.traffic_mode ?? 'oneway',
      period: binding,
    })),
  ];
  // 弹窗跟随实时数据；授权被移除时关闭，并用最后一份内容完成退场。
  const [grantId, setGrantId] = useState<string | null>(null);
  const grant = entries.find((entry) => entry.id === grantId);
  const shownGrant = useRetained(grant ?? null);

  return (
    <DetailPanel
      label={`${user.username} 订阅详情`}
      index={index}
      total={total}
      onPrev={onPrev}
      onNext={onNext}
      onClose={onClose}
      actions={
        <>
          <IconButton label={`查看 ${user.username} 的订阅`} title="查看订阅" onClick={actions.onSubscription}>
            <HugeiconsIcon aria-hidden="true" icon={Link2} strokeWidth={1.5} />
          </IconButton>
          <IconButton label={`查看 ${user.username} 的流量`} title="流量统计" onClick={actions.onTraffic}>
            <HugeiconsIcon aria-hidden="true" icon={ChartLine} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label={`查看 ${user.username} 的门户链接`}
            title={user.enabled ? '门户链接' : '账号已停用，门户链接不可用'}
            disabled={!user.enabled}
            onClick={actions.onPortal}
          >
            <HugeiconsIcon aria-hidden="true" icon={Door} strokeWidth={1.5} />
          </IconButton>
        </>
      }
      footer={
        <Button variant="primary" size="sm" disabled={!canAssign || pending} onClick={actions.onPlan}>
          <HugeiconsIcon aria-hidden="true" icon={Pencil} />
          {assignment ? '编辑套餐' : '分配套餐'}
        </Button>
      }
    >
      <DetailHeader
        mark={
          <Monogram
            label={user.username}
            initials={initialsOf(user.username)}
            hue={hueOf(user.username)}
            size={44}
            shape="circle"
          />
        }
        title={user.username}
        subtitle={<span className="truncate font-mono text-12 text-fg-3">{user.uuid}</span>}
        badges={
          <>
            <span className="inline-flex h-6 items-center rounded-control bg-inset px-2">
              <StatusDot tint={status.tint} label={status.label} hollow={status.hollow} />
            </span>
            {row.credentialVersion !== undefined && <Tag mono>凭据 v{row.credentialVersion}</Tag>}
          </>
        }
      />

      <DetailFields>
        <DetailField label="本期用量">
          <span className="tnum">
            {!row.usage.count
              ? '—'
              : row.usage.available
                ? `${formatGiB(row.usage.billed)} / ${limitLabel(row.usage.limit)}`
                : '待确认用量'}
          </span>
        </DetailField>
        <DetailField label="最近到期">
          <span className="tnum">
            {row.expiresAt ? formatDateTime(row.expiresAt) : '—'}
            {row.expiresAt && daysUntil(row.expiresAt) > 0 && (
              <span className="ml-2 text-12 text-fg-3">剩 {daysUntil(row.expiresAt)} 天</span>
            )}
          </span>
        </DetailField>
        <DetailField label="入站授权">
          <span className="tnum">
            套餐 {assignment ? (plan?.inbounds.length ?? 0) : 0} · 直绑 {bindings.length}
          </span>
        </DetailField>
      </DetailFields>

      <DetailSection title="套餐">
        {assignment ? (
          <PlanCard
            assignment={assignment}
            plan={plan}
            grants={entries.filter((entry) => !entry.binding)}
            pending={pending}
            actions={actions}
          />
        ) : (
          <EmptyState
            size="sm"
            icon={Package}
            title="未分配套餐"
            description="分配套餐后按套餐入站授权；也可只绑定单个入站。"
            action={
              <Button size="xs" variant="outline" disabled={!canAssign || pending} onClick={actions.onPlan}>
                分配套餐
              </Button>
            }
          />
        )}
      </DetailSection>

      <DetailSection
        title="入站授权"
        count={entries.length}
        action={
          <Button variant="ghost" size="xs" className="text-fg-2" disabled={pending} onClick={actions.onBind}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} />
            绑定入站
          </Button>
        }
      >
        {entries.length === 0 ? (
          <EmptyState size="sm" icon={Link2} title="暂无入站授权" description="分配套餐或直接绑定入站后列出。" />
        ) : (
          <div className="flex flex-col gap-2">
            {entries.map((entry) => (
              <GrantCard key={entry.id} entry={entry} onOpen={() => setGrantId(entry.id)} />
            ))}
          </div>
        )}
        {shownGrant && (
          <GrantDialog
            key={shownGrant.id}
            open={grant !== undefined}
            entry={shownGrant}
            userId={user.id}
            pending={pending}
            actions={actions}
            onClose={() => setGrantId(null)}
          />
        )}
      </DetailSection>

      <DetailSection title="连接凭据">
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-12 text-fg-3">
            当前版本 <span className="text-fg tnum">{row.credentialVersion ?? '—'}</span>
            。轮转后旧凭据随授权同步撤销，外链、用量和登录密码不变。
          </p>
          <ConfirmPopover
            title="轮转全部协议连接凭据？"
            description="旧凭据将随授权同步撤销；用户需更新订阅，使用该用户的中继出站需重新保存并发布。外链、用量和登录密码不变。"
            confirmText="轮转凭据"
            variant="warning"
            onConfirm={actions.onRotate}
            trigger={
              <Button size="xs" variant="outline" disabled={pending || row.credentialVersion === undefined}>
                轮转凭据
              </Button>
            }
          />
        </div>
      </DetailSection>
    </DetailPanel>
  );
}
