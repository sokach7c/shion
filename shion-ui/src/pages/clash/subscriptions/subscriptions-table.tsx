import {
  CalendarClockIcon as CalendarClock,
  CheckIcon as Check,
  CopyIcon as Copy,
  Download01Icon as Download,
  EllipsisIcon as Ellipsis,
  Link02Icon as Link2,
  PencilIcon as Pencil,
  QrCodeIcon as QrCode,
  RefreshCwIcon as RefreshCw,
  Settings01Icon as Settings,
  SparklesIcon as Sparkles,
  TrashIcon as Trash2,
  ZapIcon as Zap,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { SubscriptionSummary } from '@/apis/clash';
import { Dash, IconText, Meter, StatusDot, Tag, TimeCell } from '@/components/display/cells';
import type { DataColumn } from '@/components/table/hooks/use-data-view';
import { Button, IconButton } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import type { Tint } from '@/constants/tint';
import { LinkQrDialog, resolveLinkFormats } from '@/features/subscription/links';
import { formatInterval, userInfoSummary } from '@/services/subscription';
import { cdnDisplayLabel } from '@/utils/cdn';
import { formatDate } from '@/utils/format';

export type SubscriptionActions = {
  onCopy: (sub: SubscriptionSummary) => void;
  onRefresh: (sub: SubscriptionSummary) => void;
  onDownload: (sub: SubscriptionSummary) => void;
  onSettings: (sub: SubscriptionSummary) => void;
  onEdit: (sub: SubscriptionSummary) => void;
  onDelete: (sub: SubscriptionSummary) => void;
};
type HealthId = 'refreshing' | 'failing' | 'quota' | 'disabled' | 'expired' | 'ok';
const healthMeta: Record<
  HealthId,
  {
    label: string;
    tint: Tint | null;
  }
> = {
  refreshing: {
    label: '更新中',
    tint: 'sky',
  },
  failing: {
    label: '拉取失败',
    tint: 'rose',
  },
  quota: {
    label: '节点超限',
    tint: 'amber',
  },
  disabled: {
    label: '自动更新已关闭',
    tint: 'amber',
  },
  expired: {
    label: '已到期',
    tint: 'rose',
  },
  ok: {
    label: '正常',
    tint: 'teal',
  },
};

/** Subscription health: the most severe matching state; `reason` explains it on hover. */
export function healthOf(sub: SubscriptionSummary): {
  id: HealthId;
  reason?: string;
} {
  const state = sub.autoUpdateState;
  if (sub.refreshing)
    return {
      id: 'refreshing',
    };
  if (state.nodeQuotaFailureCount && state.lastNodeQuotaActual !== null && state.lastNodeQuotaLimit !== null)
    return {
      id: 'quota',
      reason: `节点数 ${state.lastNodeQuotaActual} 超出上限 ${state.lastNodeQuotaLimit}${state.disabledAt ? '，自动更新已关闭' : ''}`,
    };
  if (state.disabledAt)
    return {
      id: 'disabled',
      reason: state.disabledReason ?? undefined,
    };
  if (state.externalFailureCount > 0)
    return {
      id: 'failing',
      reason: `连续拉取失败 ${state.externalFailureCount} 次`,
    };
  if (userInfoSummary(sub.subscriptionInfo)?.expired)
    return {
      id: 'expired',
      reason: '机场订阅已到期',
    };
  return {
    id: 'ok',
  };
}
function usageTint(ratio: number): Tint {
  return ratio >= 0.9 ? 'rose' : ratio >= 0.7 ? 'amber' : 'teal';
}
const DAY = 86_400_000;

/** Expiry: days left, highlighted within 7 days, red once past. */
function ExpireCell({ expire }: { expire?: number }) {
  if (!expire) return <Dash />;
  const left = Math.ceil((expire * 1000 - Date.now()) / DAY);
  const date = formatDate(expire * 1000);
  if (left <= 0)
    return (
      <IconText icon={CalendarClock} tint="rose" title={date}>
        <span className="text-rose">已到期</span>
      </IconText>
    );
  return (
    <IconText icon={CalendarClock} tint={left <= 7 ? 'amber' : null} title={date} muted={left > 7}>
      <span className={left <= 7 ? 'text-amber' : undefined}>{left} 天后</span>
    </IconText>
  );
}
export type SubscriptionColumnId =
  | 'name'
  | 'health'
  | 'nodeCount'
  | 'sourceCount'
  | 'usage'
  | 'expire'
  | 'autoUpdate'
  | 'lastUpdatedAt'
  | 'lastAccessedAt'
  | 'smartMatching'
  | 'cdn'
  | 'cacheExpiresAt'
  | 'subscriptionUrl'
  | 'createdAt'
  | 'updatedAt';
const timeValue = (value: string | null) => (value ? Date.parse(value) : null);

/** Columns of the subscription table. `busy` marks rows refreshing in this tab. */
export function subscriptionColumns(
  busy: (sub: SubscriptionSummary) => boolean,
): DataColumn<SubscriptionSummary, SubscriptionColumnId>[] {
  return [
    {
      id: 'name',
      label: '订阅',
      locked: true,
      // No width: the name column takes the remaining space (min 220px).
      sortValue: (sub) => sub.name,
      cell: (sub) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 shrink truncate font-medium text-fg" title={sub.name}>
            {sub.name}
          </span>
          {sub.subscriptionInfo?.planName && (
            <span className="min-w-0 shrink-[2] truncate text-12 text-fg-3" title={sub.subscriptionInfo.planName}>
              {sub.subscriptionInfo.planName}
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'health',
      label: '状态',
      width: 120,
      sortValue: (sub) => Object.keys(healthMeta).indexOf(healthOf(sub).id),
      facet: {
        value: (sub) => healthOf(sub).id,
        options: (Object.entries(healthMeta) as [HealthId, (typeof healthMeta)[HealthId]][]).map(([value, meta]) => ({
          value,
          label: meta.label,
          render: <StatusDot tint={meta.tint} label={meta.label} />,
        })),
      },
      cell: (sub) => {
        const health = healthOf(sub);
        const meta = healthMeta[busy(sub) ? 'refreshing' : health.id];
        return (
          <span title={health.reason} className="block min-w-0">
            <StatusDot tint={meta.tint} label={meta.label} pulse={busy(sub)} />
          </span>
        );
      },
    },
    {
      id: 'nodeCount',
      label: '节点',
      width: 80,
      sortValue: (sub) => sub.nodeCount,
      defaultDir: 'desc',
      cell: (sub) =>
        sub.nodeCount ? (
          <span className="text-fg tnum">{sub.nodeCount}</span>
        ) : (
          <span className="text-fg-3 tnum">0</span>
        ),
    },
    {
      id: 'sourceCount',
      label: '导入源',
      width: 92,
      sortValue: (sub) => sub.sourceCount,
      defaultDir: 'desc',
      cell: (sub) =>
        sub.sourceCount ? (
          <IconText icon={Link2}>
            <span className="tnum">{sub.sourceCount}</span> 个
          </IconText>
        ) : (
          <span className="text-12 text-fg-3">仅节点</span>
        ),
    },
    {
      id: 'usage',
      label: '流量',
      width: 196,
      sortValue: (sub) => {
        const ratio = userInfoSummary(sub.subscriptionInfo)?.ratio;
        return ratio === null || ratio === undefined ? null : ratio;
      },
      defaultDir: 'desc',
      cell: (sub) => {
        const usage = userInfoSummary(sub.subscriptionInfo);
        if (!usage?.label) return <Dash />;
        if (usage.ratio === null) return <span className="truncate text-fg-2 tnum">{usage.label}</span>;
        return (
          <Meter
            ratio={usage.ratio}
            tint={usageTint(usage.ratio)}
            label={usage.label}
            title={`已用 ${Math.round(usage.ratio * 100)}%`}
            width="w-12"
          />
        );
      },
    },
    {
      id: 'expire',
      label: '到期',
      width: 100,
      sortValue: (sub) => sub.subscriptionInfo?.expire ?? null,
      cell: (sub) => <ExpireCell expire={sub.subscriptionInfo?.expire} />,
    },
    {
      id: 'autoUpdate',
      label: '自动更新',
      width: 112,
      sortValue: (sub) => sub.autoUpdateInterval,
      facet: {
        value: (sub) => (sub.autoUpdateInterval !== null ? 'auto' : sub.autoUpdateState.disabledAt ? 'off' : 'manual'),
        options: [
          {
            value: 'auto',
            label: '自动更新',
          },
          {
            value: 'manual',
            label: '手动',
          },
          {
            value: 'off',
            label: '已关闭',
          },
        ],
      },
      cell: (sub) =>
        sub.autoUpdateInterval ? (
          <IconText icon={RefreshCw} tint="violet">
            每 {formatInterval(sub.autoUpdateInterval)}
          </IconText>
        ) : sub.autoUpdateState.disabledAt ? (
          <Tag tint="amber" title={sub.autoUpdateState.disabledReason ?? undefined}>
            已关闭
          </Tag>
        ) : (
          <span className="text-12 text-fg-3">手动</span>
        ),
    },
    {
      id: 'lastUpdatedAt',
      label: '最近更新',
      width: 112,
      sortValue: (sub) => timeValue(sub.lastUpdatedAt),
      defaultDir: 'desc',
      cell: (sub) =>
        busy(sub) ? (
          <IconText icon={RefreshCw} tint="sky" muted>
            更新中
          </IconText>
        ) : (
          <TimeCell value={sub.lastUpdatedAt} empty="从未更新" />
        ),
    },
    {
      id: 'lastAccessedAt',
      label: '最近拉取',
      width: 112,
      sortValue: (sub) => timeValue(sub.lastAccessedAt),
      defaultDir: 'desc',
      cell: (sub) => <TimeCell value={sub.lastAccessedAt} empty="尚未被拉取" />,
    },
    {
      id: 'smartMatching',
      label: '智能匹配',
      width: 96,
      hidden: true,
      facet: {
        value: (sub) => (sub.smartNodeMatchingEnabled ? 'on' : 'off'),
        options: [
          {
            value: 'on',
            label: '已开启',
          },
          {
            value: 'off',
            label: '未开启',
          },
        ],
      },
      cell: (sub) =>
        sub.smartNodeMatchingEnabled ? (
          <IconText icon={Sparkles} tint="lime">
            已开启
          </IconText>
        ) : (
          <Dash />
        ),
    },
    {
      id: 'cdn',
      label: 'CDN 加速',
      width: 148,
      hidden: true,
      facet: {
        value: (sub) => (sub.cdn?.enabled ? 'on' : 'off'),
        options: [
          {
            value: 'on',
            label: '已开启',
          },
          {
            value: 'off',
            label: '直连',
          },
        ],
      },
      cell: (sub) =>
        sub.cdn?.enabled ? (
          <IconText
            icon={Zap}
            tint="teal"
            title={sub.cdn.directDownload ? `${sub.cdn.baseUrl}（规则集直连下载）` : sub.cdn.baseUrl}
          >
            <span className="truncate font-mono text-12">{cdnDisplayLabel(sub.cdn.baseUrl)}</span>
          </IconText>
        ) : sub.cdn?.directDownload ? (
          <span className="text-12 text-fg-2">规则直连</span>
        ) : (
          <span className="text-12 text-fg-3">直连</span>
        ),
    },
    {
      id: 'cacheExpiresAt',
      label: '缓存到期',
      width: 112,
      hidden: true,
      sortValue: (sub) => timeValue(sub.cacheExpiresAt),
      cell: (sub) => <TimeCell value={sub.cacheExpiresAt} />,
    },
    {
      id: 'subscriptionUrl',
      label: '订阅链接',
      width: 280,
      hidden: true,
      cell: (sub) => (
        <span className="block truncate font-mono text-12 text-fg-2" title={sub.subscriptionUrl}>
          {sub.subscriptionUrl}
        </span>
      ),
    },
    {
      id: 'createdAt',
      label: '创建时间',
      width: 112,
      hidden: true,
      sortValue: (sub) => timeValue(sub.createdAt),
      defaultDir: 'desc',
      cell: (sub) => <TimeCell value={sub.createdAt} />,
    },
    {
      id: 'updatedAt',
      label: '修改时间',
      width: 112,
      hidden: true,
      sortValue: (sub) => timeValue(sub.updatedAt),
      defaultDir: 'desc',
      cell: (sub) => <TimeCell value={sub.updatedAt} />,
    },
  ];
}
function QrIconButton({ sub }: { sub: SubscriptionSummary }) {
  const [open, setOpen] = useState(false);
  const formats = resolveLinkFormats(sub.formats, sub.subscriptionUrl);
  return (
    <>
      <IconButton
        label={`${sub.name} 订阅二维码`}
        title="二维码"
        disabled={!formats.length}
        onClick={() => setOpen(true)}
      >
        <HugeiconsIcon aria-hidden="true" icon={QrCode} strokeWidth={1.5} />
      </IconButton>
      <LinkQrDialog
        open={open}
        onClose={() => setOpen(false)}
        title={sub.name}
        formats={formats}
        qrTitle={`${sub.name} 订阅链接二维码`}
        hint="二维码含订阅访问凭据，请勿公开分享。"
        allowDownload
      />
    </>
  );
}

/** Row actions: copy link, QR code and a menu with the rest. */
export function SubscriptionRowActions({
  sub,
  copied,
  busy,
  actions,
}: {
  sub: SubscriptionSummary;
  copied: boolean;
  busy: boolean;
  actions: SubscriptionActions;
}) {
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => actions.onCopy(sub)} aria-label={`复制 ${sub.name} 订阅链接`}>
        {copied ? (
          <HugeiconsIcon aria-hidden="true" icon={Check} className="text-teal" strokeWidth={2} />
        ) : (
          <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.75} />
        )}
        {copied ? '已复制' : '链接'}
      </Button>
      <QrIconButton sub={sub} />
      <MenuRoot>
        <MenuTrigger render={<IconButton label={`${sub.name} 操作`} />}>
          <HugeiconsIcon aria-hidden="true" icon={Ellipsis} strokeWidth={1.5} />
        </MenuTrigger>
        <MenuContent align="end" className="min-w-40">
          <MenuGroup>
            <MenuItem onClick={() => actions.onEdit(sub)}>
              <HugeiconsIcon aria-hidden="true" icon={Pencil} strokeWidth={1.5} />
              编辑配置
            </MenuItem>
            <MenuItem onClick={() => actions.onSettings(sub)}>
              <HugeiconsIcon aria-hidden="true" icon={Settings} strokeWidth={1.5} />
              订阅设置
            </MenuItem>
            <MenuItem disabled={busy || sub.sourceCount === 0} onClick={() => actions.onRefresh(sub)}>
              <HugeiconsIcon aria-hidden="true" icon={RefreshCw} strokeWidth={1.5} />
              立即刷新
            </MenuItem>
            <MenuItem onClick={() => actions.onDownload(sub)}>
              <HugeiconsIcon aria-hidden="true" icon={Download} strokeWidth={1.5} />
              下载配置
            </MenuItem>
          </MenuGroup>
          <MenuSeparator />
          <MenuItem variant="destructive" disabled={busy} onClick={() => actions.onDelete(sub)}>
            <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
            删除订阅
          </MenuItem>
        </MenuContent>
      </MenuRoot>
    </>
  );
}
