import {
  ArrowRight01Icon as ArrowRight,
  AlertCircleIcon as CircleAlert,
  CheckmarkCircle02Icon as CircleCheck,
  Clock01Icon as Clock,
  CloudUploadIcon as CloudUpload,
  LoaderCircleIcon as Loader,
  PlayIcon as Play,
  RefreshCwIcon as RefreshCw,
  RotateCwIcon as RotateCw,
  ShieldCheckIcon as ShieldCheck,
  StopIcon as Stop,
  WaypointsIcon as Waypoints,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { getTaskApi } from '@/apis/infrastructure';
import { controlXrayApi } from '@/apis/xray';
import { Pill, type PillTone } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { TaskDetailDialog } from '@/layout/components/detail-dialogs';
import { cn } from '@/lib/utils';
import { headerBadgeClass } from '@/pages/clients/agent/agent-update';
import { PublishDiagnosisCard } from '@/pages/clients/detail/xray/publish-diagnosis';
import { syncTone, useSync } from '@/pages/clients/detail/xray/shared';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { invalidateXrayViews, useXrayQuery } from '@/services/xray/queries';
import { formatDateTime } from '@/utils/format';

type Action = 'start' | 'stop' | 'restart' | 'sync';
const actionLabels: Record<Action, string> = { start: '启动', stop: '停止', restart: '重启', sync: '强制同步授权' };
const actionIcons = { start: Play, stop: Stop, restart: RotateCw } as const;

/** 启停任务、运行状态与提示；徽标与弹窗共用同一份状态。 */
function useXrayControls(server: Client) {
  const cache = useQueryClient();
  const query = useXrayQuery(server.id);
  const [operation, setOperation] = useState<{ clientId: string; taskId: string; action: Action } | null>(null);
  const taskId = operation?.clientId === server.id ? operation.taskId : null;
  const task = useQuery({
    queryKey: queryKeys.tasks.detail(taskId),
    queryFn: ({ signal }) => getTaskApi(taskId as string, signal),
    enabled: !!taskId,
    refetchInterval: (q) => (q.state.data && !['pending', 'running'].includes(q.state.data.status) ? false : 2000),
  });
  const mutation = useMutation({
    mutationFn: (action: Action) => controlXrayApi(server.id, action),
    onSuccess: (data, action) => {
      setOperation({ clientId: server.id, taskId: data.task_id, action });
      void invalidateXrayViews(cache, [server.id]);
      toast.success(action === 'sync' ? '强制同步已提交，正在核对账本与授权' : 'Xray 操作已提交，等待状态确认');
    },
  });
  const state = query.data;
  const runtime = state?.runtime;
  const online = server.online;
  const taskRunning =
    !!taskId &&
    !task.error &&
    (!task.data || (['pending', 'running'].includes(task.data.status) && state?.busy !== false));
  const taskStatus = task.data?.status;
  const action = operation?.action;
  useEffect(() => {
    if (!taskId || !taskStatus || ['pending', 'running'].includes(taskStatus)) return;
    const key = queryKeys.clients.xray(server.id);
    const before = cache.getQueryData<typeof state>(key)?.runtime;
    const until = Date.now() + 10_000;
    let disposed = false;
    let timer: number;
    async function confirmRuntime() {
      await cache.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
      const current = cache.getQueryData<typeof state>(key);
      const latest = current?.runtime;
      const confirmed =
        latest &&
        !current.busy &&
        (action === 'stop'
          ? latest.stopped && !latest.running
          : action === 'start'
            ? latest.running
            : action === 'sync'
              ? latest.authorization_until !== before?.authorization_until
              : latest.running && latest !== before);
      if (disposed || Date.now() + 1500 > until || confirmed) return;
      timer = window.setTimeout(confirmRuntime, 1500);
    }
    void confirmRuntime();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [taskId, taskStatus, cache, server.id, action]);
  const prevOnlineRef = useRef(online);
  useEffect(() => {
    if (prevOnlineRef.current !== online) {
      prevOnlineRef.current = online;
      void cache.invalidateQueries({ queryKey: queryKeys.clients.xray(server.id) });
    }
  }, [online, cache, server.id]);
  // A failed task lookup must not keep a local operation lock forever. The
  // controller's busy state remains authoritative for active maintenance.
  const busy = mutation.isPending || !!state?.busy || taskRunning;
  /** 确认文案；按钮通过 ConfirmPopover 在弹窗内就地确认，不再叠加第二个模态框。 */
  const confirmation = (action: Action) => ({
    title: action === 'sync' ? '立即强制同步授权？' : `${runtime ? '' : '尝试'}${actionLabels[action]} Xray？`,
    description:
      action === 'sync'
        ? '立即核对用量账本并重新确认授权。存在失败链路占用时不会重新投递旧配置，请另行核对或结束发布。确认有效后恢复因离线保护停止的内核，手动停止状态会保留。同步结果将在任务中显示。'
        : !runtime
          ? '当前运行状态未确认。将向 Agent 发送一次操作请求，由 Agent 校验执行条件；请求超时后请先刷新核对结果。'
          : action === 'start'
            ? '启动最近成功缓存的配置。'
            : action === 'stop'
              ? '停止内核并保持手动停止状态，操作可能中断当前代理连接。'
              : '操作可能中断当前代理连接。',
    confirmText: actionLabels[action],
    variant: 'warning' as const,
  });
  const control = (action: Action) => mutation.mutate(action);
  const disabled = (action: Action) =>
    busy ||
    !online ||
    (action !== 'stop' &&
      action !== 'sync' &&
      (runtime ? !state?.cachedVersion || !!runtime.offline_protection : !state?.publication)) ||
    (action === 'start' && runtime?.running) ||
    (action === 'stop' && runtime?.stopped === true && !runtime.running);
  return {
    query,
    state,
    runtime,
    task,
    taskId,
    busy,
    taskRunning,
    control,
    confirmation,
    disabled,
    syncingAuthorization: taskId !== null && operation?.action === 'sync' && taskRunning,
  };
}

const iconBadgeTones = {
  neutral: 'bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
  teal: 'bg-teal/10 text-teal shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_25%,transparent)]',
  amber: 'bg-amber/10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_25%,transparent)]',
  rose: 'bg-rose/10 text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_25%,transparent)]',
  sky: 'bg-sky/10 text-sky shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-sky)_25%,transparent)]',
} as const;

type IconBadgeTone = keyof typeof iconBadgeTones;

function ActionCard({
  icon,
  iconTone = 'neutral',
  iconSpin,
  ringTone,
  title,
  badge,
  description,
  actions,
  children,
}: {
  icon: IconSvgElement;
  iconTone?: IconBadgeTone;
  iconSpin?: boolean;
  ringTone?: 'amber';
  title: string;
  badge?: ReactNode;
  description: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-card bg-raised',
        ringTone === 'amber'
          ? 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_32%,transparent)]'
          : 'shadow-[inset_0_0_0_1px_var(--line-subtle)]',
      )}
    >
      <div className="flex flex-wrap items-center gap-3.5 px-4 py-3.5">
        <span
          className={cn('flex size-8 shrink-0 items-center justify-center rounded-control', iconBadgeTones[iconTone])}
        >
          <HugeiconsIcon
            icon={icon}
            className={cn('size-4', iconSpin && 'animate-spin motion-reduce:animate-none')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-13 font-medium text-fg">{title}</h4>
            {badge}
          </div>
          <p className="mt-0.5 text-12 text-pretty text-fg-3">{description}</p>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      {children && <div className="border-t border-line-subtle bg-inset/35 px-4 py-3">{children}</div>}
    </div>
  );
}

function RevisionCell({
  label,
  value,
  highlight,
  badge,
}: {
  label: string;
  value: string;
  highlight?: 'teal' | 'muted';
  badge?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-raised px-3.5 py-2.5">
      <dt className="flex items-center gap-1.5 text-11 text-fg-3">
        <span>{label}</span>
        {badge}
      </dt>
      <dd
        className={cn(
          'truncate font-mono text-13 font-medium tnum',
          highlight === 'teal' ? 'text-teal' : highlight === 'muted' ? 'text-fg-3' : 'text-fg',
        )}
      >
        {value}
      </dd>
    </div>
  );
}

const syncPillMeta: Record<
  'synced' | 'pending' | 'blocked' | 'syncing',
  { label: string; tone: PillTone; iconTone: IconBadgeTone }
> = {
  synced: { label: '已同步', tone: 'teal', iconTone: 'teal' },
  pending: { label: '待发布', tone: 'amber', iconTone: 'amber' },
  blocked: { label: '需处理', tone: 'rose', iconTone: 'rose' },
  syncing: { label: '发布中', tone: 'sky', iconTone: 'sky' },
};

/** 标题区的 Xray 徽标：内核版本、运行与发布状态；点击打开 Xray 管理弹窗（启停、发布、授权同步）。 */
export function XrayBadge({ server }: { server: Client }) {
  const [open, setOpen] = useState(false);
  const [showTask, setShowTask] = useState(false);
  const xray = useXrayControls(server);
  const sync = useSync(server);
  const { state, runtime, task, taskId } = xray;
  const online = server.online;
  const loading = xray.query.isPending;
  const running = online && Boolean(runtime?.running);
  const dot = xray.taskRunning
    ? 'bg-sky animate-pulse motion-reduce:animate-none'
    : !online || runtime?.error
      ? 'bg-rose'
      : !runtime
        ? 'border border-dashed border-fg-3'
        : running
          ? 'bg-teal'
          : 'bg-fg-4';
  const runLabel = loading
    ? '加载中'
    : xray.query.error
      ? '加载失败'
      : !server.enabled
        ? '已停用'
        : !online
          ? '离线'
          : !runtime
            ? '状态未知'
            : running
              ? '运行中'
              : '已停止';
  const syncNote =
    state && sync.state !== 'synced'
      ? {
          pending: '待发布',
          blocked: sync.sync.status === 'failed' || sync.sync.status === 'recovery_failed' ? '发布失败' : '发布待处理',
          syncing: '发布中',
        }[sync.state as 'pending' | 'blocked' | 'syncing']
      : null;
  const syncNoteClass = sync.state === 'blocked' ? 'text-rose' : sync.state === 'syncing' ? 'text-sky' : 'text-amber';

  const heroGlow = xray.taskRunning
    ? 'var(--data-sky)'
    : !online || (runtime?.error && !runtime.offline_protection)
      ? 'var(--data-rose)'
      : runtime?.offline_protection
        ? 'var(--data-amber)'
        : running
          ? 'var(--data-teal)'
          : 'var(--fg-3)';
  const heroHalo = Boolean(xray.taskRunning || !online || runtime?.error || runtime?.offline_protection || running);
  const runTextClass = xray.taskRunning
    ? 'text-sky'
    : !online || (runtime?.error && !runtime.offline_protection)
      ? 'text-rose'
      : runtime?.offline_protection
        ? 'text-amber'
        : running
          ? 'text-teal'
          : 'text-fg';

  const publishMeta = !state
    ? { label: loading ? '加载中' : '状态未知', tone: 'neutral' as PillTone, iconTone: 'neutral' as IconBadgeTone }
    : syncPillMeta[sync.state];
  const publishDescription = !state
    ? loading
      ? '正在读取配置版本与同步状态…'
      : '配置状态暂不可用，请刷新重试。'
    : sync.sync.error || sync.sync.confirmationOverdue
      ? sync.detail
      : sync.ago && sync.state === 'synced'
        ? `${sync.title} · 最近生效于 ${sync.ago}`
        : sync.title;

  const authorizationText = xray.syncingAuthorization
    ? '正在核对用量账本与授权状态，完成后同步已发布配置…'
    : runtime?.authorization_until
      ? `授权租约截止时间为 ${formatDateTime(runtime.authorization_until)}。到期后的运行方式由离线策略决定。`
      : '核对用量账本并重新确认授权，随后同步已发布配置。';

  const cachedOnly = !sync.sync.applied && Boolean(state?.cachedVersion);
  const runningValue = sync.sync.applied
    ? `#${sync.sync.applied}`
    : state?.cachedVersion
      ? `#${state.cachedVersion}`
      : '待确认';

  const openDialog = () => {
    setOpen(true);
    void xray.query.refetch();
  };

  return (
    <>
      <button type="button" onClick={openDialog} className={headerBadgeClass} title="Xray 管理">
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dot)} />
        <span className="text-fg-3">Xray</span>
        {runtime?.core_version && <span className="font-mono text-fg">{runtime.core_version}</span>}
        <span className={cn(running ? 'text-fg-2' : !online ? 'text-rose' : 'text-fg-3')}>· {runLabel}</span>
        {syncNote && (
          <span className={cn('inline-flex items-center gap-1', syncNoteClass)}>
            <span aria-hidden="true" className={cn('size-1.5 rounded-full', syncTone[sync.state])} />
            {syncNote}
          </span>
        )}
      </button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        icon={<IconWell icon={Waypoints} />}
        title="Xray 管理"
        description={`${server.name} · 内核运行控制、配置版本发布与授权同步。`}
        width={580}
        bodyClassName="flex flex-col gap-4 pt-1 pb-5"
        footer={
          <>
            <Button variant="ghost" disabled={xray.query.isFetching} onClick={() => void xray.query.refetch()}>
              <HugeiconsIcon
                icon={RefreshCw}
                data-icon="inline-start"
                aria-hidden="true"
                className={cn(xray.query.isFetching && 'animate-spin motion-reduce:animate-none')}
              />
              刷新状态
            </Button>
            <span className="flex-1" />
            <ButtonLink variant="outline" to={`/clients/${server.id}?tab=config`} onClick={() => setOpen(false)}>
              查看配置
              <HugeiconsIcon icon={ArrowRight} data-icon="inline-end" aria-hidden="true" />
            </ButtonLink>
          </>
        }
      >
        <div className="flex flex-col gap-4" aria-live="polite">
          {xray.query.error && (
            <Notice
              tone="error"
              action={
                <Button size="xs" variant="outline" onClick={() => void xray.query.refetch()}>
                  重试
                </Button>
              }
            >
              Xray 状态加载失败
            </Notice>
          )}

          <article
            style={{ '--xray-glow': heroGlow } as CSSProperties}
            className="relative isolate overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_75%_130%_at_0%_0%,color-mix(in_oklab,var(--xray-glow)_12%,transparent),transparent_68%)]"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    dot,
                    heroHalo && 'shadow-[0_0_0_3px_color-mix(in_oklab,var(--xray-glow)_22%,transparent)]',
                  )}
                />
                <span className={cn('text-15 font-medium', runTextClass)}>{runLabel}</span>
                <Pill mono tone="neutral">
                  {runtime?.core_version ?? '内核待确认'}
                </Pill>
                <Pill tone={online ? 'teal' : 'rose'}>{online ? 'Agent 在线' : 'Agent 离线'}</Pill>
                {runtime?.offline_protection && <Pill tone="amber">离线保护</Pill>}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {(['start', 'restart', 'stop'] as const).map((action) => {
                  const actionDisabled = xray.disabled(action);
                  const emphasizeStart = action === 'start' && !running && !actionDisabled;
                  const button = (
                    <Button
                      key={action}
                      variant={emphasizeStart ? 'primary' : 'outline'}
                      size="xs"
                      disabled={actionDisabled}
                      className={cn(action === 'stop' && !actionDisabled && 'hover:text-rose')}
                      title={runtime ? actionLabels[action] : `尝试${actionLabels[action]}`}
                      onClick={action === 'start' ? () => xray.control(action) : undefined}
                    >
                      <HugeiconsIcon icon={actionIcons[action]} aria-hidden="true" />
                      {actionLabels[action]}
                    </Button>
                  );
                  if (action !== 'start') {
                    return (
                      <ConfirmPopover
                        key={action}
                        align="end"
                        {...xray.confirmation(action)}
                        onConfirm={() => xray.control(action)}
                        trigger={button}
                      />
                    );
                  }
                  return button;
                })}
              </div>
            </div>

            {((!runtime && state) || runtime?.error || runtime?.offline_protection) && (
              <div className="flex flex-col gap-2 px-4 pb-3.5">
                {!runtime && state && (
                  <Notice tone="info">尚未收到核心状态；在线时可尝试操作，由 Agent 校验执行条件。</Notice>
                )}
                {runtime?.error && !runtime.offline_protection && <Notice tone="error">{runtime.error}</Notice>}
                {runtime?.offline_protection && (
                  <Notice tone="warn">
                    离线保护已停止内核。强制同步授权确认有效后自动恢复，手动停止的内核保持停止。
                  </Notice>
                )}
              </div>
            )}

            <dl className="grid gap-px border-t border-line-subtle bg-line-subtle sm:grid-cols-3">
              <RevisionCell
                label="当前编辑"
                value={sync.sync.desired ? `#${sync.sync.desired}` : '未保存'}
                highlight={sync.sync.desired ? undefined : 'muted'}
                badge={sync.pending > 0 ? <Pill tone="amber">待发布</Pill> : undefined}
              />
              <RevisionCell
                label="目标发布"
                value={sync.sync.published ? `#${sync.sync.published}` : '未发布'}
                highlight={sync.sync.published ? undefined : 'muted'}
              />
              <RevisionCell
                label="远端运行"
                value={runningValue}
                highlight={sync.sync.applied ? (sync.state === 'synced' ? 'teal' : undefined) : 'muted'}
                badge={cachedOnly ? <Pill tone="neutral">已缓存</Pill> : undefined}
              />
            </dl>
          </article>

          <section aria-label="配置与授权" className="flex flex-col gap-2.5">
            <h3 className="px-0.5 mono-label">配置与授权</h3>

            <ActionCard
              icon={CloudUpload}
              iconTone={publishMeta.iconTone}
              title="配置发布"
              badge={<Pill tone={publishMeta.tone}>{publishMeta.label}</Pill>}
              description={publishDescription}
              actions={
                !state ? null : state.latest === 0 && sync.pending === 0 ? (
                  <Button variant="outline" size="sm" disabled={sync.disabled} onClick={sync.run}>
                    保存默认配置
                  </Button>
                ) : sync.canPublish ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={sync.disabled}
                    onClick={sync.run}
                    title={sync.sync.operationBusy ? 'Agent 正在执行其他操作，请等待结束' : undefined}
                  >
                    <HugeiconsIcon icon={CloudUpload} data-icon="inline-start" aria-hidden="true" />
                    {sync.actionLabel}
                  </Button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-12 font-medium text-teal">
                    <HugeiconsIcon icon={CircleCheck} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    已一致
                  </span>
                )
              }
            >
              {state?.diagnosis && (
                <PublishDiagnosisCard
                  clientId={server.id}
                  diagnosis={state.diagnosis}
                  onRetry={sync.run}
                  onNavigate={() => setOpen(false)}
                  disabled={sync.disabled || xray.busy || !server.online}
                />
              )}
            </ActionCard>

            <ActionCard
              icon={xray.syncingAuthorization ? Loader : ShieldCheck}
              iconTone={xray.syncingAuthorization ? 'sky' : runtime?.offline_protection ? 'amber' : 'neutral'}
              iconSpin={xray.syncingAuthorization}
              ringTone={runtime?.offline_protection ? 'amber' : undefined}
              title="授权同步"
              badge={
                xray.syncingAuthorization ? (
                  <Pill tone="sky">同步中</Pill>
                ) : runtime?.offline_protection ? (
                  <Pill tone="amber">需恢复授权</Pill>
                ) : runtime?.authorization_until ? (
                  <Pill tone="teal">已授权</Pill>
                ) : undefined
              }
              description={authorizationText}
              actions={
                <ConfirmPopover
                  {...xray.confirmation('sync')}
                  onConfirm={() => xray.control('sync')}
                  trigger={
                    <Button
                      variant={runtime?.offline_protection ? 'primary' : 'outline'}
                      size="sm"
                      disabled={xray.disabled('sync')}
                    >
                      {xray.syncingAuthorization ? '正在同步…' : '同步授权'}
                    </Button>
                  }
                />
              }
            />
          </section>

          {taskId && (
            <div className="flex flex-wrap items-center gap-2.5 rounded-card bg-inset/70 px-3.5 py-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
              <HugeiconsIcon
                icon={
                  task.error || (task.data && ['failed', 'interrupted'].includes(task.data.status))
                    ? CircleAlert
                    : task.data?.status === 'succeeded'
                      ? CircleCheck
                      : xray.taskRunning
                        ? Loader
                        : Clock
                }
                className={cn(
                  'size-3.5 shrink-0',
                  task.error || (task.data && ['failed', 'interrupted'].includes(task.data.status))
                    ? 'text-rose'
                    : task.data?.status === 'succeeded'
                      ? 'text-teal'
                      : xray.taskRunning
                        ? 'animate-spin text-sky motion-reduce:animate-none'
                        : 'text-amber',
                )}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="font-medium text-fg-3">最近操作</span>
              {task.error ? (
                <Button size="xs" variant="outline" onClick={() => void task.refetch()}>
                  任务状态加载失败，重试
                </Button>
              ) : task.data?.status === 'succeeded' ? (
                <span className="min-w-0 flex-1 text-teal">
                  {typeof task.data.result?.message === 'string' ? task.data.result.message : '操作状态已确认'}
                </span>
              ) : task.data && ['failed', 'interrupted'].includes(task.data.status) ? (
                <span role="alert" className="min-w-0 flex-1 text-rose">
                  {task.data.error_message ?? '操作未确认，请检查远端状态'}
                </span>
              ) : xray.taskRunning ? (
                <span className="min-w-0 flex-1 text-fg-2">
                  {xray.syncingAuthorization
                    ? '正在核对账本、确认授权与运行状态，最多等待 75 秒…'
                    : '正在执行，等待 Agent 确认…'}
                </span>
              ) : (
                <span className="min-w-0 flex-1 text-amber">
                  操作结果待核对，请刷新状态；主控无执行中任务时可重新操作。
                </span>
              )}
              <Button variant="outline" size="xs" className="ml-auto" onClick={() => setShowTask(true)}>
                任务详情
              </Button>
            </div>
          )}
        </div>
      </Dialog>
      {showTask && taskId && <TaskDetailDialog task={taskId} onClose={() => setShowTask(false)} />}
      {sync.reviewDialog}
    </>
  );
}
