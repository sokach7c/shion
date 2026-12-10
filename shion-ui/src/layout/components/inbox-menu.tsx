import {
  BellIcon as Bell,
  CheckmarkCircle02Icon as CheckCircle,
  ChevronRightIcon as ChevronRight,
  Cancel01Icon as Close,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { getNotificationInboxApi, type SystemIssue, type Task } from '@/apis/infrastructure';
import { StatusDot } from '@/components/display/cells';
import { LoadingBlock } from '@/components/feedback/loading';
import { Button, IconButton } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import { Segmented } from '@/components/ui/segmented';
import { PERMISSIONS } from '@/constants/permissions';
import { TaskDetailDialog } from '@/layout/components/detail-dialogs';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';
import { formatDuration, taskLabel, taskSourceLabels, taskStatusMeta } from '@/services/tasks/model';
import { useAuthStore } from '@/stores/auth';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';

type InboxTab = 'all' | 'system' | 'tasks';
const inboxTabs: readonly InboxTab[] = ['all', 'system', 'tasks'];
const inboxKey = queryKeys.tasks.inbox;
const DISMISSED_LIMIT = 200;

const categoryLabels: Record<SystemIssue['category'], string> = {
  alert: '告警',
  certificate: '证书',
  system: '系统',
};

function dismissedKey(userId: string | undefined) {
  return userId ? `shion:dismissed-tasks:${userId}` : null;
}

function readDismissed(key: string | null): string[] {
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissed(key: string | null, ids: string[]) {
  if (!key) return;
  try {
    if (ids.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(ids.slice(-DISMISSED_LIMIT)));
  } catch {
    // 忽略浏览器存储不可用或配额限制。
  }
}

function useDismissedTasks(userId: string | undefined) {
  const key = dismissedKey(userId);
  const [state, setState] = useState<{ key: string | null; ids: string[] }>(() => ({
    key,
    ids: readDismissed(key),
  }));

  if (state.key !== key) {
    setState({ key, ids: readDismissed(key) });
  }

  useEffect(() => {
    if (!key) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === key) setState({ key, ids: readDismissed(key) });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  const dismiss = (targets: string[]) => {
    if (targets.length === 0) return;
    setState((current) => {
      const next = [...new Set([...current.ids, ...targets])].slice(-DISMISSED_LIMIT);
      writeDismissed(key, next);
      return { key, ids: next };
    });
  };

  const restore = (targets: string[]) => {
    if (targets.length === 0) return;
    const remove = new Set(targets);
    setState((current) => {
      const next = current.ids.filter((id) => !remove.has(id));
      writeDismissed(key, next);
      return { key, ids: next };
    });
  };

  return { dismissed: new Set(state.ids), dismiss, restore };
}

function ErrorRow({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="m-2 flex items-center gap-2 rounded-control bg-rose-soft px-3 py-2 text-12 text-rose">
      <span className="min-w-0 flex-1 truncate">{message}</span>
      <Button size="xs" variant="outline" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

/** 单条系统问题行：严重级别状态点、分类标签、标题、时间及摘要，点击跳转对应处理页面。 */
function IssueRow({ issue, onClick }: { issue: SystemIssue; onClick: () => void }) {
  const tint = issue.severity === 'error' ? 'rose' : 'amber';
  return (
    <li className="group flex items-center rounded-control focus-within:bg-hover hover:bg-hover">
      <button
        type="button"
        onClick={onClick}
        className="flex min-w-0 flex-1 pressable items-start gap-2.5 rounded-control px-2.5 py-2 text-left outline-none"
      >
        <span className="mt-[5px] flex size-2 shrink-0 items-center justify-center">
          <StatusDot tint={tint} label="" pulse={issue.category === 'alert'} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-13 font-medium text-fg">{issue.title}</span>
            <span className="shrink-0 rounded-xs bg-inset px-1.5 py-px text-11 text-fg-3">
              {categoryLabels[issue.category]}
            </span>
            {issue.occurred_at && (
              <span className="shrink-0 text-11 text-fg-3 tnum" title={formatDateTime(issue.occurred_at)}>
                {relativeTime(issue.occurred_at)}
              </span>
            )}
          </span>
          <span
            className={cn('min-w-0 truncate text-12', issue.severity === 'error' ? 'text-rose' : 'text-fg-3')}
            title={issue.summary}
          >
            {issue.summary}
          </span>
        </span>
        <HugeiconsIcon
          icon={ChevronRight}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-1 size-3.5 shrink-0 text-fg-4 transition-colors group-hover:text-fg-2"
        />
      </button>
    </li>
  );
}

/** 单条任务行：状态点、名称、相对时间及摘要 / 错误信息；异常项支持单条清理。 */
function TaskRow({ task, onClick, onDismiss }: { task: Task; onClick: () => void; onDismiss?: () => void }) {
  const status = taskStatusMeta[task.status];
  return (
    <li className="group flex items-center gap-0.5 rounded-control focus-within:bg-hover hover:bg-hover">
      <button
        type="button"
        onClick={onClick}
        className="flex min-w-0 flex-1 pressable items-start gap-2.5 rounded-control px-2.5 py-2 text-left outline-none"
      >
        <span className="mt-[5px] flex size-2 shrink-0 items-center justify-center">
          <StatusDot tint={status.tint} label="" pulse={status.pulse} hollow={status.hollow} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-13 font-medium text-fg">{taskLabel(task)}</span>
            <span className="shrink-0 text-11 text-fg-3 tnum" title={formatDateTime(task.created_at)}>
              {relativeTime(task.created_at)}
            </span>
          </span>
          <span className="min-w-0 truncate text-12 text-fg-3" title={task.error_message ?? undefined}>
            {task.error_message ? (
              <span className="text-rose">{task.error_message}</span>
            ) : (
              <>
                {status.label}
                <span className="text-fg-4"> · </span>
                {taskSourceLabels[task.source] ?? task.source}
                {task.started_at && (
                  <>
                    <span className="text-fg-4"> · </span>
                    <span className="tnum">{formatDuration(task.started_at, task.finished_at)}</span>
                  </>
                )}
              </>
            )}
          </span>
        </span>
      </button>
      {onDismiss && (
        <IconButton
          size="xs"
          label="忽略此异常记录"
          title="忽略"
          onClick={onDismiss}
          className="mr-1 shrink-0 opacity-60 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        >
          <HugeiconsIcon icon={Close} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      )}
    </li>
  );
}

function useNotificationInbox(enabled: boolean, open: boolean) {
  return useQuery({
    queryKey: inboxKey,
    queryFn: ({ signal }) => getNotificationInboxApi(signal),
    enabled,
    refetchInterval: (q) => {
      const hasActive = (q.state.data?.active_tasks.length ?? 0) > 0;
      return open ? (hasActive ? 3000 : 10000) : hasActive ? 10000 : 30000;
    },
  });
}

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="p-1.5">
      <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-1 text-11 font-medium text-fg-3">
        <span className="inline-flex items-center gap-1.5">
          <span>{title}</span>
          <span className="text-fg-4 tnum">{count}</span>
        </span>
        {action}
      </div>
      <ul className="flex flex-col gap-px">{children}</ul>
    </div>
  );
}

function EmptyNotice({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-8 text-center">
      <HugeiconsIcon icon={CheckCircle} className="size-5 text-fg-4" strokeWidth={1.5} aria-hidden="true" />
      <p className="text-13 text-fg-2">{title}</p>
      <p className="text-12 text-pretty text-fg-3">{description}</p>
    </div>
  );
}

/**
 * Shared look of the Topbar's right-hand icon tools (notifications, theme): 28px square,
 * muted icon, hover/active/open states.
 */
export const topbarToolClass =
  'relative inline-flex size-7 shrink-0 pressable items-center justify-center rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)] active:bg-active data-popup-open:bg-active data-popup-open:text-fg [&_svg]:stroke-[1.5]';

const menuClass = 'flex w-[min(400px,calc(100vw-24px))] flex-col overflow-hidden p-0';

/**
 * 顶栏通知按钮：聚合展示进行中告警、证书与系统健康问题、任务异常与运行中的后台任务。
 */
export function NotificationMenu() {
  const navigate = useNavigate();
  const admin = useAuthStore((s) => s.can(PERMISSIONS.systemManage));
  const signedIn = useAuthStore((s) => s.status === 'authenticated');
  const userId = useAuthStore((s) => s.user?.id);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<InboxTab>('all');
  const [detail, setDetail] = useState<Task | null>(null);
  const { dismissed, dismiss, restore } = useDismissedTasks(userId);

  const inbox = useNotificationInbox(signedIn && admin, open);
  if (!admin) return null;

  const issues = inbox.data?.issues ?? [];
  const allTaskErrors = inbox.data?.task_errors ?? [];
  const taskErrors = allTaskErrors.filter((item) => !dismissed.has(item.id));
  const hiddenErrors = allTaskErrors.filter((item) => dismissed.has(item.id));
  const activeTasks = inbox.data?.active_tasks ?? [];

  const issueCount = issues.length;
  const taskErrorCount = taskErrors.length;
  const alertCount = issueCount + taskErrorCount;
  const hasError = taskErrorCount > 0 || issues.some((item) => item.severity === 'error') || inbox.isError;
  const hasRunning = activeTasks.length > 0;

  const summaryParts: string[] = [];
  if (issueCount > 0) summaryParts.push(`${issueCount} 项系统问题`);
  if (taskErrorCount > 0) summaryParts.push(`${taskErrorCount} 个异常任务`);
  if (hasRunning) summaryParts.push(`${activeTasks.length} 个任务运行中`);
  const triggerLabel =
    summaryParts.length > 0
      ? `通知：${summaryParts.join('，')}`
      : inbox.isError
        ? '通知：状态加载失败'
        : '通知：暂无异常';

  const openTask = (item: Task) => {
    setOpen(false);
    setDetail(item);
  };

  const openIssue = (issue: SystemIssue) => {
    setOpen(false);
    navigate(issue.href);
  };

  const showSystem = tab === 'all' || tab === 'system';
  const showTasks = tab === 'all' || tab === 'tasks';
  const visibleSections =
    (showSystem && issues.length > 0 ? 1 : 0) +
    (showTasks && taskErrors.length > 0 ? 1 : 0) +
    (showTasks && activeTasks.length > 0 ? 1 : 0);

  const tabMeta: Record<InboxTab, { label: string; count: number }> = {
    all: { label: '全部', count: alertCount },
    system: { label: '系统问题', count: issueCount },
    tasks: { label: '任务异常', count: taskErrorCount },
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        ariaLabel="系统通知"
        className={menuClass}
        trigger={
          <button type="button" aria-label={triggerLabel} title={triggerLabel} className={topbarToolClass}>
            <HugeiconsIcon aria-hidden="true" icon={Bell} className="size-4" strokeWidth={1.5} />
            {alertCount > 0 ? (
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[10px] leading-none font-medium text-white tnum ring-2 ring-surface',
                  hasError ? 'bg-rose' : 'bg-amber',
                )}
              >
                {alertCount > 99 ? '99+' : alertCount}
              </span>
            ) : inbox.isError ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-rose ring-2 ring-surface"
              />
            ) : hasRunning ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 right-0.5 size-2 animate-pulse rounded-full bg-sky ring-2 ring-surface motion-reduce:animate-none"
              />
            ) : null}
          </button>
        }
      >
        <div className="flex max-h-[min(520px,calc(100vh-96px))] min-h-0 flex-col">
          <div className="flex shrink-0 flex-col gap-2 px-3.5 pt-2.5 pb-2.5 shadow-[inset_0_-1px_0_var(--line-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-13 font-medium text-fg">通知</span>
              <span className="text-11 text-fg-3 tnum">
                {alertCount > 0
                  ? `${alertCount} 项待关注`
                  : hasRunning
                    ? `${activeTasks.length} 个任务运行中`
                    : '运行正常'}
              </span>
            </div>
            <Segmented
              label="通知分类"
              options={inboxTabs}
              value={tab}
              onChange={setTab}
              renderOption={(option) => (
                <>
                  <span>{tabMeta[option].label}</span>
                  {tabMeta[option].count > 0 && (
                    <span className="font-normal text-fg-3 tnum">{tabMeta[option].count}</span>
                  )}
                </>
              )}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {inbox.isPending ? (
              <LoadingBlock label="正在加载…" size={18} className="min-h-28" />
            ) : inbox.error ? (
              <ErrorRow message={errorMessage(inbox.error, '通知状态加载失败')} onRetry={() => void inbox.refetch()} />
            ) : visibleSections === 0 ? (
              tab === 'system' ? (
                <EmptyNotice title="暂无系统问题" description="告警触发、证书到期或系统服务异常会显示在这里。" />
              ) : tab === 'tasks' ? (
                <EmptyNotice title="暂无异常任务" description="失败或中断的后台任务会显示在这里。" />
              ) : (
                <EmptyNotice title="暂无异常通知" description="任务异常、告警触发及系统问题会显示在这里。" />
              )
            ) : (
              <div className="divide-y divide-line-subtle">
                {showSystem && issues.length > 0 && (
                  <Section title="系统问题" count={issues.length}>
                    {issues.map((issue) => (
                      <IssueRow key={issue.id} issue={issue} onClick={() => openIssue(issue)} />
                    ))}
                  </Section>
                )}

                {showTasks && taskErrors.length > 0 && (
                  <Section
                    title="任务异常"
                    count={taskErrors.length}
                    action={
                      <button
                        type="button"
                        onClick={() => dismiss(taskErrors.map((item) => item.id))}
                        className="rounded-control px-1.5 py-0.5 text-11 font-normal text-fg-3 transition-colors outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]"
                      >
                        忽略全部
                      </button>
                    }
                  >
                    {taskErrors.map((item) => (
                      <TaskRow
                        key={item.id}
                        task={item}
                        onClick={() => openTask(item)}
                        onDismiss={() => dismiss([item.id])}
                      />
                    ))}
                  </Section>
                )}

                {showTasks && activeTasks.length > 0 && (
                  <Section title="进行中任务" count={activeTasks.length}>
                    {activeTasks.map((item) => (
                      <TaskRow key={item.id} task={item} onClick={() => openTask(item)} />
                    ))}
                  </Section>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 bg-inset/60 px-3.5 py-2 text-11 text-fg-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
            {hiddenErrors.length > 0 ? (
              <>
                <span className="truncate">已忽略 {hiddenErrors.length} 条任务异常</span>
                <button
                  type="button"
                  onClick={() => restore(hiddenErrors.map((item) => item.id))}
                  className="shrink-0 text-fg-2 underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:underline"
                >
                  恢复显示
                </button>
              </>
            ) : (
              <>
                <span>点击条目查看详情或前往处理</span>
                <span className="flex shrink-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate('/system/alerts');
                    }}
                    className="text-fg-2 underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:underline"
                  >
                    告警配置
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate('/system/audit');
                    }}
                    className="text-fg-2 underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:underline"
                  >
                    操作审计
                  </button>
                </span>
              </>
            )}
          </div>
        </div>
      </Popover>

      {detail && <TaskDetailDialog key={detail.id} task={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
