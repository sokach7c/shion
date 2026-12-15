import {
  ArrowRight01Icon as ArrowRight,
  KeyRoundIcon as KeyRound,
  Radar01Icon as Radar,
  RefreshCwIcon as RefreshCw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { rotateClientTokenApi } from '@/apis/clients';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { IconWell } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import {
  AgentUpdateBody,
  agentUpgradable,
  headerBadgeClass,
  useAgentReleases,
  useAgentUpgrade,
} from '@/pages/clients/agent/agent-update';
import { clientAddress, formatAgo, statusMeta } from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime } from '@/utils/format';

function FactCell({ label, value, mono, title }: { label: string; value: ReactNode; mono?: boolean; title?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-raised px-3.5 py-2.5">
      <dt className="text-11 text-fg-3">{label}</dt>
      <dd
        title={title}
        className={cn('truncate font-medium text-fg tnum', mono ? 'font-mono text-12 font-normal' : 'text-13')}
      >
        {value}
      </dd>
    </div>
  );
}

/** 弹窗顶部的 Agent 运行概况卡：状态光晕、运行标签与三栏遥测事实。 */
function AgentOverviewCard({
  server,
  version,
  upgrading,
}: {
  server: Client;
  version: string | null;
  upgrading: boolean;
}) {
  const status = statusMeta[server.status];
  const tone = upgrading ? 'sky' : !server.enabled || server.status === 'offline' ? 'rose' : status.tint;
  const glowColor = tone === 'orange' ? 'var(--accent)' : tone ? `var(--data-${tone})` : 'var(--fg-3)';
  const endpoint = clientAddress(server);
  const platform = [server.os, server.arch].filter(Boolean).join(' · ');

  return (
    <article
      style={{ '--agent-glow': glowColor } as CSSProperties}
      className="relative isolate overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_75%_130%_at_0%_0%,color-mix(in_oklab,var(--agent-glow)_12%,transparent),transparent_68%)]"
      />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              tone ? tintClasses[tone].fill : 'border border-dashed border-fg-3',
              tone && 'shadow-[0_0_0_3px_color-mix(in_oklab,var(--agent-glow)_22%,transparent)]',
              upgrading && 'animate-pulse motion-reduce:animate-none',
            )}
          />
          <span className={cn('text-15 font-medium', tone ? tintClasses[tone].text : 'text-fg')}>
            {server.enabled ? status.label : '已停用接入'}
          </span>
          {upgrading && <Pill tone="sky">更新中</Pill>}
          {server.maintenance && server.status !== 'maintenance' && <Pill tone="amber">维护中</Pill>}
        </div>

        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-control bg-inset/80 px-2.5 py-1 font-mono text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
          title={version ? `当前 Agent 版本 ${version}` : '尚未上报 Agent 版本'}
        >
          <span className="text-fg-3">Agent</span>
          <span className={cn('font-medium', version ? 'text-fg' : 'text-fg-3')}>{version ?? '未上报'}</span>
        </span>
      </div>

      <dl className="grid gap-px border-t border-line-subtle bg-line-subtle sm:grid-cols-3">
        <FactCell
          label="最近上报"
          value={server.status === 'pending' ? '等待首次上报' : formatAgo(server.lastReportSeconds)}
          title={server.lastSeenAt ? formatDateTime(server.lastSeenAt) : undefined}
        />
        <FactCell
          label="运行环境"
          value={platform || '等待上报'}
          title={server.kernel ? `内核 ${server.kernel}` : platform || undefined}
        />
        <FactCell
          label="节点地址"
          value={endpoint || '等待上报'}
          mono={Boolean(endpoint)}
          title={endpoint || undefined}
        />
      </dl>
    </article>
  );
}

/** 标题区的 Agent 状态按钮：汇总版本与更新状态，点击打开 Agent 状态弹窗。 */
export function AgentStatusBadge({ server }: { server: Client }) {
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  const rotate = useMutation({
    mutationFn: () => rotateClientTokenApi(server.id),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      toast.success('接入凭据已轮转，请在页面顶部重新获取安装命令并部署 Agent');
    },
  });
  const releases = useAgentReleases();
  const upgrade = useAgentUpgrade(server.id, server.online && server.enabled);
  const data = upgrade.data;
  const current = data?.current ?? server.agentVersion;
  const latest = data?.latest ?? releases.data?.latest_version ?? null;
  const available = data ? data.available : agentUpgradable(current, latest);
  const securityBusy = rotate.isPending || upgrade.busy;
  const offlineOrDisabled = !server.enabled || server.status === 'offline';
  const dot = upgrade.busy
    ? 'bg-sky animate-pulse motion-reduce:animate-none'
    : upgrade.failed || offlineOrDisabled
      ? 'bg-rose'
      : available
        ? 'bg-accent'
        : current
          ? 'bg-teal'
          : 'border border-dashed border-fg-3';
  const note = upgrade.busy
    ? '更新中'
    : upgrade.failed
      ? '更新未确认'
      : !server.enabled
        ? '已停用'
        : server.status === 'offline'
          ? '离线'
          : available && latest
            ? `可更新 ${latest}`
            : null;

  const refresh = () => {
    void upgrade.query.refetch();
    void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
  };

  const openDialog = () => {
    setOpen(true);
    void cache.invalidateQueries({ queryKey: queryKeys.clients.agentUpgrade(server.id) });
  };

  return (
    <>
      <button type="button" onClick={openDialog} className={headerBadgeClass} title="Agent 状态与版本更新">
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dot)} />
        <span className="text-fg-3">Agent</span>
        <span className="font-mono text-fg">{current ?? '未上报'}</span>
        {note && (
          <span
            className={cn(
              upgrade.failed || offlineOrDisabled ? 'text-rose' : upgrade.busy ? 'text-sky' : 'text-accent-text',
            )}
          >
            · {note}
          </span>
        )}
      </button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        icon={<IconWell icon={Radar} />}
        title="Agent 状态"
        description={`${server.name} · 探针接入概况、版本更新与凭据轮转。`}
        width={580}
        bodyClassName="flex flex-col gap-4 pt-1 pb-5"
        footer={
          <>
            <Button variant="ghost" disabled={upgrade.query.isFetching} onClick={refresh}>
              <HugeiconsIcon
                icon={RefreshCw}
                data-icon="inline-start"
                aria-hidden="true"
                className={cn(upgrade.query.isFetching && 'animate-spin motion-reduce:animate-none')}
              />
              刷新状态
            </Button>
            <span className="flex-1" />
            <ButtonLink variant="outline" to="/system/settings#storage" onClick={() => setOpen(false)}>
              发布源设置
              <HugeiconsIcon icon={ArrowRight} data-icon="inline-end" aria-hidden="true" />
            </ButtonLink>
          </>
        }
      >
        <AgentOverviewCard server={server} version={current} upgrading={upgrade.busy} />

        <section aria-label="版本与更新" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <h3 className="mono-label">版本与更新</h3>
          </div>
          <AgentUpdateBody state={upgrade} />
        </section>

        <section aria-label="接入安全" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <h3 className="mono-label">接入安全</h3>
          </div>
          <div className="flex flex-col divide-y divide-line-subtle overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <div className="flex flex-wrap items-center gap-3.5 px-4 py-3.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
                <HugeiconsIcon icon={KeyRound} className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <h4 className="text-13 font-medium text-fg">接入凭据</h4>
                <p className="mt-0.5 text-12 text-pretty text-fg-3">
                  怀疑凭据泄露时可轮转。旧凭据立即失效，需重新获取安装命令部署。
                </p>
              </div>
              <ConfirmPopover
                align="end"
                title="轮转客户端接入凭据？"
                description="轮转后当前在线的旧 Agent 将立即断开，旧凭据永久失效。请复制新的安装命令重新部署。"
                variant="warning"
                confirmText="轮转凭据"
                onConfirm={() => rotate.mutate()}
                trigger={
                  <Button variant="outline" size="sm" disabled={securityBusy}>
                    {rotate.isPending ? '正在轮转…' : '轮转凭据'}
                  </Button>
                }
              />
            </div>
          </div>
        </section>
      </Dialog>
    </>
  );
}
