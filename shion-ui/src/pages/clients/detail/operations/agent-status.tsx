import {
  ArrowRight01Icon as ArrowRight,
  KeyRoundIcon as KeyRound,
  Radar01Icon as Radar,
  RefreshCwIcon as RefreshCw,
  ShieldCheckIcon as ShieldCheck,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { clearClientTokenConflictApi, rotateClientTokenApi, unbindClientMachineApi } from '@/apis/clients';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { AgentUpdateBody, headerBadgeClass, useAgentUpgrade } from '@/pages/clients/agent/agent-update';
import { clientAddress, formatAgo, statusMeta } from '@/services/clients/display';
import { type Client, connectionModeLabels } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime } from '@/utils/format';

function shortMachineId(id: string) {
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}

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
  const endpoint = server.connectionMode === 'pull' ? server.agentAddress : clientAddress(server);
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
          {server.tokenConflict && (
            <Pill tone="rose">{server.tokenConflict.reason === 'machine_mismatch' ? '新机器待确认' : '凭据冲突'}</Pill>
          )}
          {server.maintenance && server.status !== 'maintenance' && <Pill tone="amber">维护中</Pill>}
          <Pill tone="neutral">{connectionModeLabels[server.connectionMode]}</Pill>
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
          label={server.connectionMode === 'pull' ? '拉取地址' : '节点地址'}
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
      toast.success('接入凭据已轮转并重置机器绑定，请在页面顶部重新获取安装命令并部署 Agent');
    },
  });
  const unbind = useMutation({
    mutationFn: (machineId?: string) => unbindClientMachineApi(server.id, machineId),
    onSuccess: (_data, machineId) => {
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      toast.success(
        machineId
          ? '已切换服务器绑定，沿用当前凭据的新机器将在约 15 秒内自动接入，旧机器将被拦截'
          : '已解除服务器绑定并重置会话，下一台接入的服务器将自动绑定',
      );
    },
  });
  const dismissConflict = useMutation({
    mutationFn: () => clearClientTokenConflictApi(server.id),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      toast.success('已清除冲突告警');
    },
  });
  const upgrade = useAgentUpgrade(server.id);
  const data = upgrade.data;
  const current = data?.current ?? server.agentVersion;
  const conflict = server.tokenConflict;
  const securityBusy = rotate.isPending || unbind.isPending || dismissConflict.isPending || upgrade.busy;
  const dot = upgrade.busy
    ? 'bg-sky animate-pulse motion-reduce:animate-none'
    : upgrade.failed
      ? 'bg-rose'
      : conflict
        ? 'bg-rose'
        : data?.available
          ? 'bg-accent'
          : current
            ? 'bg-teal'
            : 'border border-dashed border-fg-3';
  const note = upgrade.busy
    ? '更新中'
    : upgrade.failed
      ? '更新未确认'
      : data?.available
        ? `可更新 ${data.latest}`
        : null;

  const refresh = () => {
    void upgrade.query.refetch();
    void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
  };

  const candidateSummary = conflict
    ? [
        conflict.incomingHostname ? `主机 ${conflict.incomingHostname}` : null,
        conflict.incomingOs || null,
        `来源 IP ${conflict.incomingIp || '未知'}`,
        conflict.incomingMachineId ? `标识 ${shortMachineId(conflict.incomingMachineId)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={headerBadgeClass} title="Agent 状态与版本更新">
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dot)} />
        <span className="text-fg-3">Agent</span>
        <span className="font-mono text-fg">{current ?? '未上报'}</span>
        {note && (
          <span className={cn(upgrade.failed ? 'text-rose' : upgrade.busy ? 'text-sky' : 'text-accent-text')}>
            · {note}
          </span>
        )}
        {conflict && (
          <span className="text-rose">· {conflict.reason === 'machine_mismatch' ? '新机器待确认' : '凭据冲突'}</span>
        )}
      </button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        icon={<IconWell icon={Radar} />}
        title="Agent 状态"
        description={`${server.name} · 探针接入概况、版本更新与机器绑定安全。`}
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
            <ButtonLink variant="outline" to="/system/settings" onClick={() => setOpen(false)}>
              发布源设置
              <HugeiconsIcon icon={ArrowRight} data-icon="inline-end" aria-hidden="true" />
            </ButtonLink>
          </>
        }
      >
        <AgentOverviewCard server={server} version={current} upgrading={upgrade.busy} />

        {conflict && (
          <Notice
            tone="error"
            title={
              conflict.reason === 'machine_mismatch' ? '检测到未绑定服务器尝试接入' : '检测到同标识重复节点尝试接入'
            }
          >
            <p>
              {conflict.reason === 'machine_mismatch'
                ? `已拦截使用相同凭据的另一台服务器（${candidateSummary}，共 ${conflict.count} 次）。若是换机或重装系统后沿用旧凭据，可直接允许接管；否则请停止重复节点或轮转凭据。`
                : `同一机器标识下已有在线会话，已拦截另一实例（${candidateSummary}，共 ${conflict.count} 次）。请检查是否存在克隆镜像或重复运行的 Agent 进程。`}
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {conflict.reason === 'machine_mismatch' && conflict.incomingMachineId ? (
                <ConfirmPopover
                  align="start"
                  title="允许这台新服务器接管？"
                  description="将把当前客户端的机器绑定切换至该新服务器并断开旧连接，原 Token 与所有配置数据保持不变。旧服务器即使仍在运行也会被永久拦截，新服务器将在约 15 秒内自动上线。"
                  variant="warning"
                  confirmText="允许接管"
                  onConfirm={() => unbind.mutate(conflict.incomingMachineId)}
                  trigger={
                    <Button variant="primary" size="xs" disabled={securityBusy}>
                      {unbind.isPending ? '正在切换…' : '允许此机器接管'}
                    </Button>
                  }
                />
              ) : (
                <ConfirmPopover
                  align="start"
                  title="重置当前会话并解除绑定？"
                  description="将立即断开当前占用的连接并清空会话租约，保留原 Token；若旧进程未停止可能会再次重连，必要时请改用轮转凭据。"
                  variant="warning"
                  confirmText="重置会话"
                  onConfirm={() => unbind.mutate(undefined)}
                  trigger={
                    <Button variant="outline" size="xs" disabled={securityBusy}>
                      {unbind.isPending ? '正在重置…' : '重置会话'}
                    </Button>
                  }
                />
              )}
              <Button variant="outline" size="xs" disabled={securityBusy} onClick={() => dismissConflict.mutate()}>
                {dismissConflict.isPending ? '清除中…' : '清除告警'}
              </Button>
            </div>
          </Notice>
        )}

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
              <span
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-control',
                  server.boundMachineId
                    ? 'bg-teal/10 text-teal shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_25%,transparent)]'
                    : 'bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
                )}
              >
                <HugeiconsIcon icon={ShieldCheck} className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h4 className="text-13 font-medium text-fg">服务器绑定</h4>
                  {server.boundMachineId ? (
                    <>
                      <Pill tone="teal">已绑定</Pill>
                      <span className="font-mono text-11 text-fg-3" title={`绑定标识：${server.boundMachineId}`}>
                        {shortMachineId(server.boundMachineId)}
                      </span>
                    </>
                  ) : (
                    <Pill tone="neutral">待绑定</Pill>
                  )}
                </div>
                <p className="mt-0.5 text-12 text-pretty text-fg-3">
                  同机卸载重装自动放行；重装系统或迁移新服务器时，可解除绑定后沿用原凭据重新接入。
                </p>
              </div>
              {server.boundMachineId && (
                <ConfirmPopover
                  align="end"
                  title="解除当前服务器绑定？"
                  description="解除后将断开当前在线会话，但保留客户端记录与原 Token。下一台使用此凭据接入的服务器将自动绑定。"
                  variant="warning"
                  confirmText="解除绑定"
                  onConfirm={() => unbind.mutate(undefined)}
                  trigger={
                    <Button variant="outline" size="sm" disabled={securityBusy}>
                      {unbind.isPending ? '正在解绑…' : '解除绑定'}
                    </Button>
                  }
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3.5 px-4 py-3.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
                <HugeiconsIcon icon={KeyRound} className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <h4 className="text-13 font-medium text-fg">接入凭据</h4>
                <p className="mt-0.5 text-12 text-pretty text-fg-3">
                  怀疑凭据泄露给无关节点时轮转；旧凭据立即失效并重置机器绑定，需重新获取安装命令部署。
                </p>
              </div>
              <ConfirmPopover
                align="end"
                title="轮转客户端接入凭据？"
                description="轮转后当前在线的旧 Agent 将立即断开，旧凭据永久失效且机器绑定重置。请复制新的安装命令重新部署。"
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
