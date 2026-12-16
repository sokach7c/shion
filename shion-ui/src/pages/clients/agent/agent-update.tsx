import {
  ArrowRight01Icon as ArrowRight,
  ArrowDown01Icon as ChevronDown,
  AlertCircleIcon as CircleAlert,
  CheckmarkCircle02Icon as CircleCheck,
  CloudUploadIcon as CloudUpload,
  InfoIcon as Info,
  LoaderCircleIcon as Loader,
  RefreshCwIcon as RefreshCw,
  Settings02Icon as Settings2,
  ShieldCheckIcon as ShieldCheck,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { type AgentUpgradeInfo, getClientUpgradeInfoApi, startClientUpgradeApi } from '@/apis/clients';
import { checkAgentReleasesApi, getAgentReleaseStatusApi } from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { MenuContent, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime, relativeTime } from '@/utils/format';

export function agentUpgradeConfirmed(data: AgentUpgradeInfo | undefined) {
  const confirmation = data?.operation?.result?.version_confirmation;
  return Boolean(
    data?.online &&
    confirmation &&
    confirmation.version === data.current &&
    confirmation.target_version === data.operation?.payload.version,
  );
}

export function upgradePolling(info?: AgentUpgradeInfo, taskId?: string) {
  const op = info?.operation;
  if (taskId && (!op || BigInt(op.id) < BigInt(taskId))) return 3000;
  return op && ['pending', 'running'].includes(op.status) ? 3000 : false;
}

export function useAgentUpgrade(id: string, online: boolean) {
  const cache = useQueryClient();
  const submitted = useRef<string | undefined>(undefined);
  const query = useQuery({
    queryKey: queryKeys.clients.agentUpgrade(id),
    queryFn: ({ signal }) => getClientUpgradeInfoApi(id, signal),
    refetchInterval: (q) => {
      return upgradePolling(q.state.data, submitted.current) || (online ? 30_000 : false);
    },
    refetchIntervalInBackground: false,
  });
  const mutation = useMutation({
    mutationFn: (version: string) => startClientUpgradeApi(id, version),
    onSuccess: (result) => {
      submitted.current = result.task_id;
      toast.success('升级任务已提交，等待目标版本确认');
      void cache.invalidateQueries({ queryKey: queryKeys.clients.agentUpgrade(id) });
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
    },
  });
  const data = query.data;
  const busy = Boolean(upgradePolling(data, mutation.data?.task_id));
  const opStatus = data?.operation?.status;
  const prevBusyRef = useRef(false);
  useEffect(() => {
    if ((prevBusyRef.current || submitted.current) && !busy && opStatus) {
      submitted.current = undefined;
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.all });
    }
    prevBusyRef.current = busy;
  }, [busy, opStatus, cache]);
  const confirmation = data?.operation?.result?.version_confirmation;
  const confirmed = agentUpgradeConfirmed(data);
  const failed = Boolean(data?.operation && ['failed', 'interrupted'].includes(data.operation.status) && !confirmed);
  async function upgrade() {
    if (!data?.latest) return;
    const target = data.latest;
    mutation.mutate(target);
  }
  return { query, data, mutation, busy, confirmation, confirmed, failed, upgrade };
}

export function AgentUpdateBody({ state }: { state: ReturnType<typeof useAgentUpgrade> }) {
  const { query, data, mutation, busy, confirmation, confirmed, upgrade } = state;
  if (query.isPending)
    return (
      <div
        role="status"
        className="flex items-center gap-2.5 rounded-card bg-raised px-4 py-3.5 text-13 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
      >
        <HugeiconsIcon
          icon={Loader}
          className="size-4 shrink-0 animate-spin text-fg-3 motion-reduce:animate-none"
          aria-hidden="true"
        />
        正在检查 Agent 版本与更新状态…
      </div>
    );
  if (query.error)
    return (
      <Notice
        tone="error"
        action={
          <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
            重试
          </Button>
        }
      >
        更新状态加载失败
      </Notice>
    );
  if (!data) return null;

  const opFailed = Boolean(!busy && data.operation && ['failed', 'interrupted'].includes(data.operation.status));
  const statusBanner = busy
    ? {
        icon: Loader,
        iconClass: 'animate-spin text-sky motion-reduce:animate-none',
        textClass: 'text-fg-2',
        role: 'status' as const,
        text: `正在更新至 ${data.operation?.payload.version}，等待 Agent 重启并重新接入确认…`,
      }
    : data.operation?.status === 'succeeded'
      ? {
          icon: CircleCheck,
          iconClass: 'text-teal',
          textClass: 'text-teal',
          text: `已确认更新至 ${data.operation.payload.version}。`,
        }
      : opFailed && confirmed
        ? {
            icon: CircleCheck,
            iconClass: 'text-teal',
            textClass: 'text-teal',
            text: `重新接入后已确认达到目标版本（当前 ${confirmation?.version}）。`,
          }
        : opFailed
          ? {
              icon: CircleAlert,
              iconClass: 'text-rose',
              textClass: 'text-rose',
              role: 'alert' as const,
              text: data.operation?.error_message || '升级结果待确认，请核对远端状态。',
            }
          : !data.latest
            ? {
                icon: Info,
                iconClass: 'text-fg-3',
                textClass: 'text-fg-3',
                text: '尚未取得已验证版本，请先在系统设置中配置 S3 发布源并检查版本。',
              }
            : data.available
              ? {
                  icon: ShieldCheck,
                  iconClass: 'text-fg-3',
                  textClass: 'text-fg-3',
                  text: '在线更新使用签名安装包并重启 Agent，期间指标采集会短暂中断。',
                }
              : {
                  icon: CircleCheck,
                  iconClass: 'text-teal',
                  textClass: 'text-fg-3',
                  text: '当前已是发布源最新验证版本，无需更新。',
                };

  return (
    <div
      className="overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-11 text-fg-3">当前版本</span>
            <span className={cn('text-15 font-mono font-medium tnum', data.current ? 'text-fg' : 'text-fg-3')}>
              {data.current ?? '版本未知'}
            </span>
          </div>
          <HugeiconsIcon
            icon={ArrowRight}
            className={cn('size-4 shrink-0', data.available ? 'text-accent-text' : 'text-fg-4')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-1.5 text-11 text-fg-3">
              发布源最新
              {busy ? (
                <Pill tone="sky">更新中</Pill>
              ) : data.available ? (
                <Pill tone="accent">可更新</Pill>
              ) : data.latest ? (
                <Pill tone="teal">已最新</Pill>
              ) : null}
            </span>
            <span
              className={cn(
                'text-15 font-mono font-medium tnum',
                data.available ? 'text-accent-text' : data.latest ? 'text-fg' : 'text-fg-3',
              )}
            >
              {data.latest ?? '未检查'}
            </span>
          </div>
        </div>

        {!busy && data.available && (
          <ConfirmPopover
            align="end"
            title={`升级 Agent 至 ${data.latest}？`}
            description="将下载并验证签名安装包，更新后重启 Agent。期间指标采集和连接会短暂中断，重新接入后确认结果。"
            confirmText="在线更新"
            onConfirm={upgrade}
            trigger={
              <Button variant="primary" size="sm" disabled={!data.online || mutation.isPending}>
                <HugeiconsIcon icon={CloudUpload} data-icon="inline-start" aria-hidden="true" />
                {mutation.isPending ? '提交中…' : data.online ? '在线更新' : '离线不可用'}
              </Button>
            }
          />
        )}
        {!busy && !data.latest && (
          <ButtonLink variant="outline" size="xs" to="/system/settings#storage">
            配置发布源
          </ButtonLink>
        )}
      </div>

      <div
        role={statusBanner.role}
        className="flex items-start gap-2 border-t border-line-subtle bg-inset/45 px-4 py-2.5 text-12"
      >
        <HugeiconsIcon
          icon={statusBanner.icon}
          className={cn('mt-0.5 size-3.5 shrink-0', statusBanner.iconClass)}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className={cn('min-w-0 flex-1 text-pretty', statusBanner.textClass)}>{statusBanner.text}</span>
      </div>
    </div>
  );
}

/** 客户端卡片菜单中的「升级 Agent」：打开时才开始查询升级状态，版本内容与详情页 Agent 状态弹窗一致。 */
export function AgentUpgradeDialog({
  id,
  name,
  online,
  onClose,
}: {
  id: string;
  name: string;
  online: boolean;
  onClose: () => void;
}) {
  const state = useAgentUpgrade(id, online);
  return (
    <Dialog
      open
      onClose={onClose}
      icon={<IconWell icon={CloudUpload} />}
      title={`升级 Agent · ${name}`}
      description="在线更新使用签名安装包，完成后以重新接入上报的版本确认结果。"
      width={500}
      bodyClassName="pb-5"
    >
      <AgentUpdateBody state={state} />
    </Dialog>
  );
}

/** 标题区徽标的共用样式（Agent、Xray）：可点击的小胶囊。 */
export const headerBadgeClass =
  'inline-flex h-6 min-w-0 pressable items-center gap-1.5 rounded-control bg-inset px-2 text-12 shadow-[inset_0_0_0_1px_var(--line)] outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--focus)]';

/** 当前版本低于发布源最新正式版本时为 true；任一版本未知或非正式版本时为 false。 */
export function agentUpgradable(current: string | null | undefined, latest: string | null | undefined) {
  if (!current || !latest || !/^v?\d+\.\d+\.\d+$/.test(current) || !/^v?\d+\.\d+\.\d+$/.test(latest)) return false;
  const a = current.replace(/^v/, '').split('.').map(BigInt);
  const b = latest.replace(/^v/, '').split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return b[i] > a[i];
  }
  return false;
}

/** 发布源中已验证的最新 Agent 版本（与系统设置共用查询缓存）。 */
export function useAgentReleases() {
  return useQuery({
    queryKey: queryKeys.agentReleases,
    queryFn: ({ signal }) => getAgentReleaseStatusApi(signal),
    refetchInterval: (q) => (q.state.data?.checking ? 2000 : false),
    refetchIntervalInBackground: false,
  });
}

function releaseStatusText(
  status: string | undefined,
  checking: boolean,
  isError: boolean,
): { label: string; className: string } {
  if (checking) return { label: '检查中…', className: 'text-sky' };
  if (isError || status === 'error') return { label: '检查失败', className: 'text-rose' };
  if (status === 'unconfigured') return { label: '未配置 S3', className: 'text-fg-3' };
  if (status === 'success') return { label: '检查正常', className: 'text-teal' };
  return { label: '等待检查', className: 'text-fg-3' };
}

/** 客户端管理页顶部最新客户端版本标签，点击展开下拉查看详情并立即获取最新版本。 */
export function AgentReleaseTag({ upgradableCount = 0 }: { upgradableCount?: number }) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const query = useAgentReleases();
  const data = query.data;
  const checkMutation = useMutation({
    mutationFn: () => checkAgentReleasesApi(),
    onSuccess: async (result) => {
      cache.setQueryData(queryKeys.agentReleases, result);
      await cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      if (result.status === 'unconfigured') toast.info('请先在系统设置中配置 S3 对象存储');
      else if (result.error) toast.error(result.error);
      else toast.success('版本检查完成', { description: `最新已验证版本：${result.latest_version}` });
    },
    onSettled: () => void cache.invalidateQueries({ queryKey: queryKeys.agentReleases }),
  });

  const busy = checkMutation.isPending || Boolean(data?.checking);
  const unconfigured = data?.status === 'unconfigured';
  const latest = data?.latest_version ?? null;
  const statusInfo = releaseStatusText(data?.status, busy, query.isError);
  const dot = busy
    ? 'bg-sky animate-pulse motion-reduce:animate-none'
    : query.isError || data?.status === 'error'
      ? 'bg-rose'
      : upgradableCount > 0
        ? 'bg-accent'
        : latest
          ? 'bg-teal'
          : 'border border-dashed border-fg-3';
  const versionText =
    busy && !latest
      ? '检查中…'
      : (latest ?? (unconfigured ? '未配置' : query.isPending ? '加载中…' : query.isError ? '加载失败' : '未获取'));

  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <button
            type="button"
            className={cn(headerBadgeClass, 'h-7 px-2.5')}
            aria-label="最新客户端版本"
            title="点击查看版本详情或立即获取最新版本"
          />
        }
      >
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dot)} />
        <span className="text-fg-3">最新版本</span>
        <span className={cn('font-mono', latest ? 'font-medium text-fg' : 'text-fg-3')}>{versionText}</span>
        {upgradableCount > 0 && <span className="text-accent-text tnum">· {upgradableCount} 可升</span>}
        <HugeiconsIcon
          icon={busy ? RefreshCw : ChevronDown}
          className={cn('size-3.5 shrink-0 text-fg-3', busy && 'animate-spin')}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <div className="flex flex-col gap-1 px-2.5 py-2">
          <div className="flex items-center justify-between gap-2 text-11">
            <span className="font-medium text-fg-3">最新客户端版本</span>
            <span className={cn('font-medium', statusInfo.className)}>{statusInfo.label}</span>
          </div>
          <p className={cn('truncate font-mono text-14 font-medium', latest ? 'text-fg' : 'text-fg-3')}>
            {latest ?? '尚未获取'}
          </p>
          <div className="mt-0.5 flex flex-col gap-0.5 text-11 text-fg-3">
            <span title={data?.published_at ? formatDateTime(data.published_at) : undefined}>
              发布时间：{data?.published_at ? relativeTime(data.published_at) : '—'}
            </span>
            <span title={data?.checked_at ? formatDateTime(data.checked_at) : undefined}>
              上次检查：{data?.checked_at ? relativeTime(data.checked_at) : '—'}
            </span>
          </div>
          {data?.error && <p className="mt-1 text-11 leading-4 text-rose">{data.error}</p>}
        </div>
        <MenuSeparator />
        <MenuItem
          disabled={busy || unconfigured}
          onClick={() => {
            if (!busy && !unconfigured) checkMutation.mutate();
          }}
        >
          <HugeiconsIcon icon={RefreshCw} aria-hidden="true" className={cn(busy && 'animate-spin')} />
          {busy ? '正在获取最新版本…' : '立即获取最新版本'}
        </MenuItem>
        <MenuItem
          onClick={() => navigate(unconfigured ? '/system/settings#storage' : '/system/settings#agent-updates')}
        >
          <HugeiconsIcon icon={Settings2} aria-hidden="true" />
          {unconfigured ? '前往配置 S3 发布源' : '版本检查设置'}
        </MenuItem>
      </MenuContent>
    </MenuRoot>
  );
}

export function AgentUpdateNotice({
  clients,
  onBatch,
}: {
  clients: { id: string; name: string; agentVersion: string | null }[];
  /** 进入批量升级选择模式。 */
  onBatch: () => void;
}) {
  const query = useAgentReleases();
  const latest = query.data?.latest_version;
  const pending = latest ? clients.filter((client) => agentUpgradable(client.agentVersion, latest)) : [];
  if (!pending.length) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-inset px-4 py-2.5 text-13"
      role="status"
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
      <span className="min-w-0 flex-1">
        Agent <span className="font-mono">{latest}</span> 可用，
        <span className="tnum">{pending.length}</span> 台客户端可更新
        {query.data?.error && (
          <span className="text-12 text-fg-3"> · 当前显示上次验证版本，更新时重新检查发布清单</span>
        )}
      </span>
      <Button variant="outline" size="sm" onClick={onBatch}>
        批量升级
      </Button>
    </div>
  );
}
