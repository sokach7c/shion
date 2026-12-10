import {
  CalendarClockIcon as CalendarClock,
  ChartLineData02Icon as ChartLine,
  Door01Icon as Door,
  EllipsisIcon as Ellipsis,
  GaugeIcon as Gauge,
  Link02Icon as Link2,
  PackageAddIcon as PackageAdd,
  PauseIcon as Pause,
  PencilIcon as Pencil,
  PlayIcon as Play,
  PlusIcon as Plus,
  Unlink01Icon as Unlink,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Dash, PrimaryCell, StatusDot, Tag, TimeCell } from '@/components/display/cells';
import { RowActionButton } from '@/components/table/data-table';
import type { DataColumn } from '@/components/table/hooks/use-data-view';
import { IconButton } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import {
  type GrantSource,
  grantSourceLabels,
  type SubscriberRow,
  type SubscriberStatus,
  subscriberStatusMeta,
} from '@/pages/user-subscriptions/model';
import { QuotaBar } from '@/pages/user-subscriptions/plans/user-plans';
import { daysUntil, limitLabel, type ProxyPlan } from '@/services/plans/model';
import { formatGiB } from '@/utils/format';

export type SubscriberColumn =
  'user' | 'status' | 'plan' | 'grants' | 'usage' | 'expires_at' | 'reset' | 'credential' | 'uuid';

export type SubscriberActions = {
  onSubscription: (row: SubscriberRow) => void;
  onTraffic: (row: SubscriberRow) => void;
  onPortal: (row: SubscriberRow) => void;
  onPlan: (row: SubscriberRow) => void;
  onRenew: (row: SubscriberRow) => void;
  onUsage: (row: SubscriberRow) => void;
  onBind: (row: SubscriberRow) => void;
  onToggle: (row: SubscriberRow) => void;
  onUnassign: (row: SubscriberRow) => void;
};

const statusOrder = Object.keys(subscriberStatusMeta) as SubscriberStatus[];

/** 合计用量：数值在上、额度条在下；不限额度为斜纹满格，未及时上报时显示待确认。 */
function UsageCell({ row }: { row: SubscriberRow }) {
  const { usage } = row;
  if (!usage.count) return <Dash />;
  const label = usage.available ? `${formatGiB(usage.billed)} / ${limitLabel(usage.limit)}` : '待确认用量';
  return (
    <span className="flex w-full min-w-0 flex-col gap-1" title="计费用量合计 / 额度合计">
      <span className={cn('truncate text-12 tnum', usage.available ? 'text-fg-2' : 'text-fg-3')}>{label}</span>
      <QuotaBar
        ratio={usage.ratio}
        unlimited={usage.limit === 0}
        available={usage.available}
        label={`${row.user.username} 计费用量占额度`}
      />
    </span>
  );
}

/** 用户订阅表格列：状态、套餐与授权来源可筛选与分组。 */
export function subscriberColumns(plans: ProxyPlan[]): DataColumn<SubscriberRow, SubscriberColumn>[] {
  return [
    {
      id: 'user',
      label: '用户',
      locked: true,
      sortValue: (row) => row.user.username,
      cell: (row) => (
        <PrimaryCell
          title={row.user.username}
          badge={row.user.enabled ? undefined : <Tag>已停用</Tag>}
          subtitle={<span className="font-mono text-11">{row.user.uuid.slice(0, 8)}</span>}
        />
      ),
    },
    {
      id: 'status',
      label: '状态',
      width: 120,
      sortValue: (row) => statusOrder.indexOf(row.status),
      facet: {
        value: (row) => row.status,
        options: statusOrder.map((value) => {
          const meta = subscriberStatusMeta[value];
          return {
            value,
            label: meta.label,
            render: <StatusDot tint={meta.tint} label={meta.label} hollow={meta.hollow} />,
          };
        }),
      },
      cell: (row) => {
        const meta = subscriberStatusMeta[row.status];
        return <StatusDot tint={meta.tint} label={meta.label} hollow={meta.hollow} />;
      },
    },
    {
      id: 'plan',
      label: '套餐',
      width: 160,
      sortValue: (row) => row.plan?.name ?? (row.assignment ? '' : null),
      facet: {
        value: (row) => (row.assignment ? (row.plan?.id ?? '__deleted') : '__none'),
        options: [
          ...plans.map((plan) => ({ value: plan.id, label: plan.name })),
          { value: '__none', label: '未分配套餐' },
          { value: '__deleted', label: '套餐已删除' },
        ],
      },
      cell: (row) =>
        !row.assignment ? (
          <span className="text-12 text-fg-3">未分配</span>
        ) : row.plan ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-fg-2">{row.plan.name}</span>
            {!row.assignment.enabled && <Tag>暂停</Tag>}
          </span>
        ) : (
          <span className="text-rose">套餐已删除</span>
        ),
    },
    {
      id: 'grants',
      label: '入站授权',
      width: 136,
      title: '套餐入站数 + 直绑入站数',
      sortValue: (row) => (row.plan?.inbounds.length ?? 0) + row.bindings.length,
      facet: {
        value: (row) => row.source,
        options: (Object.entries(grantSourceLabels) as [GrantSource, string][]).map(([value, label]) => ({
          value,
          label,
        })),
      },
      cell: (row) => {
        const planned = row.assignment ? (row.plan?.inbounds.length ?? 0) : 0;
        if (!planned && !row.bindings.length) return <Dash />;
        return (
          <span className="flex min-w-0 items-center gap-1.5 text-12 tnum">
            {row.assignment && <Tag>套餐 {planned}</Tag>}
            {row.bindings.length > 0 && <Tag tint="violet">直绑 {row.bindings.length}</Tag>}
          </span>
        );
      },
    },
    {
      id: 'usage',
      label: '本期用量',
      width: 208,
      title: '计费用量合计 / 额度合计',
      defaultDir: 'desc',
      sortValue: (row) => (row.usage.count ? row.usage.billed : null),
      cell: (row) => <UsageCell row={row} />,
    },
    {
      id: 'expires_at',
      label: '到期',
      width: 196,
      sortValue: (row) => row.expiresAt,
      cell: (row) => {
        if (!row.expiresAt) return <Dash />;
        const left = daysUntil(row.expiresAt);
        return (
          <span className="flex min-w-0 items-center gap-2">
            <TimeCell value={row.expiresAt} />
            {left > 0 && left <= 7 && <Tag tint="amber">{left} 天</Tag>}
          </span>
        );
      },
    },
    {
      id: 'reset',
      label: '月重置',
      width: 104,
      hidden: true,
      sortValue: (row) => (row.assignment?.is_reset ? row.assignment.reset_day : null),
      cell: (row) =>
        row.assignment?.is_reset ? <span className="text-fg-2">每月 {row.assignment.reset_day} 日</span> : <Dash />,
    },
    {
      id: 'credential',
      label: '凭据版本',
      width: 96,
      hidden: true,
      sortValue: (row) => row.credentialVersion,
      cell: (row) =>
        row.credentialVersion === undefined ? (
          <Dash />
        ) : (
          <span className="text-fg-2 tnum">v{row.credentialVersion}</span>
        ),
    },
    {
      id: 'uuid',
      label: 'UUID',
      width: 300,
      hidden: true,
      cell: (row) => <span className="truncate font-mono text-11 text-fg-2">{row.user.uuid}</span>,
    },
  ];
}

/**
 * 行操作（悬停、聚焦或键盘选中时显示）：订阅、流量、套餐用量、编辑套餐四个常用操作直接放在行尾，
 * 其余套餐 / 入站操作在「更多」菜单中；未分配套餐时相关按钮保留位置并禁用，避免按钮跳位。
 */
export function SubscriberRowActions({
  row,
  actions,
  disabled,
  canAssign,
}: {
  row: SubscriberRow;
  actions: SubscriberActions;
  disabled: boolean;
  canAssign: boolean;
}) {
  const { assignment } = row;
  const name = row.user.username;
  return (
    <>
      <RowActionButton label={`查看 ${name} 的订阅`} onClick={() => actions.onSubscription(row)}>
        <HugeiconsIcon aria-hidden="true" icon={Link2} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton label={`查看 ${name} 的流量`} onClick={() => actions.onTraffic(row)}>
        <HugeiconsIcon aria-hidden="true" icon={ChartLine} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton
        label={assignment ? `查看 ${name} 的套餐用量` : '尚未分配套餐'}
        disabled={!assignment}
        onClick={() => actions.onUsage(row)}
      >
        <HugeiconsIcon aria-hidden="true" icon={Gauge} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton
        label={!canAssign ? '还没有可分配的套餐' : assignment ? `编辑 ${name} 的套餐` : `为 ${name} 分配套餐`}
        disabled={!canAssign || disabled}
        onClick={() => actions.onPlan(row)}
      >
        <HugeiconsIcon aria-hidden="true" icon={assignment ? Pencil : PackageAdd} strokeWidth={1.5} />
      </RowActionButton>
      <MenuRoot>
        <MenuTrigger render={<IconButton label={`${name} 更多操作`} title="更多操作" className="hover:bg-active" />}>
          <HugeiconsIcon aria-hidden="true" icon={Ellipsis} strokeWidth={1.5} />
        </MenuTrigger>
        <MenuContent align="end" className="min-w-40">
          <MenuGroup>
            <MenuItem disabled={!row.user.enabled} onClick={() => actions.onPortal(row)}>
              <HugeiconsIcon aria-hidden="true" icon={Door} strokeWidth={1.5} />
              {row.user.enabled ? '门户链接' : '门户链接（账号已停用）'}
            </MenuItem>
            {assignment && (
              <>
                <MenuItem onClick={() => actions.onRenew(row)}>
                  <HugeiconsIcon aria-hidden="true" icon={CalendarClock} strokeWidth={1.5} />
                  调整有效期
                </MenuItem>
                <MenuItem disabled={disabled} onClick={() => actions.onToggle(row)}>
                  <HugeiconsIcon aria-hidden="true" icon={assignment.enabled ? Pause : Play} strokeWidth={1.5} />
                  {assignment.enabled ? '暂停套餐' : '启用套餐'}
                </MenuItem>
              </>
            )}
            <MenuItem disabled={disabled} onClick={() => actions.onBind(row)}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.5} />
              绑定入站
            </MenuItem>
          </MenuGroup>
          {assignment && (
            <>
              <MenuSeparator />
              <MenuItem variant="destructive" disabled={disabled} onClick={() => actions.onUnassign(row)}>
                <HugeiconsIcon aria-hidden="true" icon={Unlink} strokeWidth={1.5} />
                解绑套餐
              </MenuItem>
            </>
          )}
        </MenuContent>
      </MenuRoot>
    </>
  );
}
