import { CopyIcon as Copy, ListTodoIcon as ListTodo, RotateCwIcon as RotateCw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { getTaskApi, retryTaskApi, type Task } from '@/apis/infrastructure';
import { StatusDot } from '@/components/display/cells';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Disclosure } from '@/components/form/compose';
import { IconWell } from '@/components/panels/settings';
import { Button, IconButton } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';
import {
  canCancelTask,
  canRetryTask,
  formatDuration,
  taskActive,
  taskLabel,
  taskSourceLabels,
  taskStatusMeta,
} from '@/services/tasks/model';
import { useCancelTask } from '@/services/tasks/queries';
import { copyText } from '@/utils/clipboard';
import { formatDateTime, relativeTime } from '@/utils/format';

/** Label / value pair in a two-column detail grid. */
export function DetailItem({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-11 text-fg-3">{label}</dt>
      <dd className={cn('min-w-0 text-13 break-words text-fg', mono && 'font-mono text-12')}>{children}</dd>
    </div>
  );
}

/** Identifier with a copy button. */
export function CopyId({ value, label }: { value: string | null; label: string }) {
  if (!value) return <span className="text-fg-3">—</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="truncate font-mono text-12">{value}</span>
      <IconButton size="xs" label={`复制${label}`} title="复制" onClick={() => void copyText(value, label)}>
        <HugeiconsIcon icon={Copy} strokeWidth={1.75} aria-hidden="true" />
      </IconButton>
    </span>
  );
}

/** Collapsible JSON block with a copy button; hidden when the object is empty. */
export function JsonBlock({ title, value }: { title: string; value: Record<string, unknown> | null | undefined }) {
  if (!value || Object.keys(value).length === 0) return null;
  const text = JSON.stringify(value, null, 2);
  return (
    <Disclosure title={title} summary={`${Object.keys(value).length} 项`}>
      <div className="relative">
        <pre className="max-h-64 overflow-auto rounded-control bg-inset p-3 pr-10 font-mono text-12 leading-5 break-all whitespace-pre-wrap text-fg shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {text}
        </pre>
        <IconButton
          size="xs"
          label={`复制${title}`}
          title="复制"
          className="absolute top-1.5 right-1.5"
          onClick={() => void copyText(text, title)}
        >
          <HugeiconsIcon icon={Copy} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </Disclosure>
  );
}

/* ---------------------------------------------------------------------------
 * Background task
 * ------------------------------------------------------------------------- */

/** Task detail; pass the task row, or just its id to load it. */
export function TaskDetailDialog({ task: source, onClose }: { task: Task | string; onClose: () => void }) {
  const client = useQueryClient();
  const initial = typeof source === 'string' ? null : source;
  const [id, setId] = useState(typeof source === 'string' ? source : source.id);
  const query = useQuery({
    queryKey: queryKeys.tasks.detail(id),
    queryFn: ({ signal }) => getTaskApi(id, signal),
    initialData: initial && id === initial.id ? initial : undefined,
    refetchInterval: (q) => (q.state.data && taskActive(q.state.data) ? 2000 : false),
  });
  const retry = useMutation({
    mutationFn: () => retryTaskApi(id),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: queryKeys.tasks.all });
      toast.success('已创建重试任务');
      if (result?.task_id) setId(String(result.task_id));
    },
  });
  const cancel = useCancelTask();
  const task = query.data;
  const status = task ? taskStatusMeta[task.status] : null;

  return (
    <Dialog
      open
      onClose={onClose}
      width={560}
      icon={<IconWell icon={ListTodo} size="sm" />}
      title={task ? taskLabel(task) : '后台任务'}
      description={task ? <span className="font-mono text-12">{task.kind}</span> : undefined}
      footer={
        <>
          <span className="flex-1" />
          {task && canCancelTask(task) && (
            <ConfirmPopover
              title="取消任务等待？"
              description="仅取消尚未开始的排队任务或本次授权状态核对；不会撤销已发出的远端变更，后台自动同步仍会继续。"
              confirmText="取消等待"
              variant="warning"
              onConfirm={() => cancel.mutate(id)}
              trigger={
                <Button variant="outline" disabled={cancel.isPending} aria-busy={cancel.isPending}>
                  {cancel.isPending ? '取消中…' : '取消等待'}
                </Button>
              }
            />
          )}
          {task && canRetryTask(task) && (
            <Button
              variant="outline"
              disabled={retry.isPending}
              aria-busy={retry.isPending}
              onClick={() => retry.mutate()}
            >
              <HugeiconsIcon
                icon={RotateCw}
                strokeWidth={1.75}
                aria-hidden="true"
                className={cn(retry.isPending && 'animate-spin')}
              />
              {retry.isPending ? '提交中…' : '重试'}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      {!task ? (
        <p role="status" className="pb-5 text-13 text-fg-3">
          {query.error ? `任务加载失败：${query.error.message}` : '正在加载任务…'}
        </p>
      ) : (
        <div className="flex flex-col gap-4 pb-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-control bg-inset/60 px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            {status && (
              <StatusDot tint={status.tint} label={status.label} pulse={status.pulse} hollow={status.hollow} />
            )}
            <span className="text-12 text-fg-3 tnum">
              {task.started_at ? `耗时 ${formatDuration(task.started_at, task.finished_at)}` : '尚未开始'}
            </span>
            <span className="ml-auto text-12 text-fg-3" title={formatDateTime(task.created_at)}>
              创建于 {relativeTime(task.created_at)}
            </span>
          </div>

          {task.error_message && (
            <div
              role="alert"
              className="rounded-control bg-rose-soft px-3 py-2.5 text-12 break-words whitespace-pre-wrap text-rose"
            >
              {task.error_message}
            </div>
          )}
          {task.status === 'interrupted' && task.error_code !== 'cancelled_by_admin' && (
            <p className="text-12 text-pretty text-fg-3">
              主控重启时任务未完成，执行结果待确认。系统不会自动重放，请核对实际状态后再决定是否重试。
            </p>
          )}

          <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
            <DetailItem label="来源">{taskSourceLabels[task.source] ?? task.source}</DetailItem>
            <DetailItem label="创建时间">{formatDateTime(task.created_at)}</DetailItem>
            <DetailItem label="开始时间">{formatDateTime(task.started_at)}</DetailItem>
            <DetailItem label="结束时间">{formatDateTime(task.finished_at)}</DetailItem>
            <DetailItem label="任务编号">
              <CopyId value={task.id} label="任务编号" />
            </DetailItem>
            <DetailItem label="审计记录">
              <CopyId value={task.log_id} label="审计编号" />
            </DetailItem>
            {task.schedule_id && (
              <DetailItem label="定时任务">
                <CopyId value={task.schedule_id} label="定时任务编号" />
              </DetailItem>
            )}
            {task.parent_id && (
              <DetailItem label="重试自">
                <CopyId value={task.parent_id} label="原任务编号" />
              </DetailItem>
            )}
          </dl>

          <div className="flex flex-col gap-1 border-t border-line-subtle pt-3">
            <JsonBlock title="任务参数" value={task.payload} />
            <JsonBlock title="执行结果" value={task.result} />
            {!Object.keys(task.payload ?? {}).length && !Object.keys(task.result ?? {}).length && (
              <p className="text-12 text-fg-3">任务没有记录参数或结果。凭据等敏感内容不会保存在任务中。</p>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
