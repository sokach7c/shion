import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { controlXrayApi, type XrayDiagnosis } from '@/apis/xray';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { Button, ButtonLink } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { TaskDetailDialog } from '@/layout/components/detail-dialogs';
import { useCancelTask } from '@/services/tasks/queries';
import { invalidateXrayViews } from '@/services/xray/queries';

export function PublishDiagnosisCard({
  clientId,
  diagnosis,
  onRetry,
  onNavigate,
  disabled,
}: {
  clientId: string;
  diagnosis: XrayDiagnosis;
  onRetry: () => void;
  onNavigate?: () => void;
  disabled: boolean;
}) {
  const cache = useQueryClient();
  const [showTask, setShowTask] = useState(false);
  const cancel = useCancelTask();
  const sync = useMutation({
    mutationFn: () => controlXrayApi(clientId, 'sync'),
    onSuccess: () => {
      void invalidateXrayViews(cache, [clientId]);
      toast.success('强制同步已提交，请在顶部后台任务中查看结果');
    },
  });
  let action: ReactNode;
  switch (diagnosis.action) {
    case 'retry_publish':
      action = (
        <Button size="xs" variant="outline" disabled={disabled} onClick={onRetry}>
          重试发布
        </Button>
      );
      break;
    case 'force_sync':
      action = (
        <ConfirmPopover
          title="立即强制同步授权？"
          description="核对用量账本并重新确认授权；不会清空用量或绕过账本校验。结果将在后台任务中显示。"
          confirmText="强制同步"
          variant="warning"
          onConfirm={() => sync.mutate()}
          trigger={
            <Button size="xs" variant="outline" disabled={disabled || sync.isPending}>
              强制同步授权
            </Button>
          }
        />
      );
      break;
    case 'open_geodata':
      action = (
        <ButtonLink size="xs" variant="outline" to="/system/settings#geodata" onClick={onNavigate}>
          查看 GEO
        </ButtonLink>
      );
      break;
    case 'edit_inbounds':
      action = (
        <ButtonLink size="xs" variant="outline" to={`/clients/${clientId}?tab=inbounds`} onClick={onNavigate}>
          检查入站
        </ButtonLink>
      );
      break;
    case 'open_certs':
      action = (
        <ButtonLink size="xs" variant="outline" to="/certs" onClick={onNavigate}>
          检查证书
        </ButtonLink>
      );
      break;
    case 'open_tasks':
      action = (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            diagnosis.task_id ? setShowTask(true) : toast.info('点击页面顶部的后台任务，可查看正在执行的任务与失败原因')
          }
        >
          {diagnosis.task_id ? '查看任务详情' : '查看后台任务'}
        </Button>
      );
      break;
    case 'none':
      action = null;
  }
  return (
    <>
      <Notice
        className="w-full"
        tone={['config', 'runtime'].includes(diagnosis.category) ? 'error' : 'warn'}
        title={diagnosis.title}
      >
        <p>{diagnosis.detail}</p>
        {diagnosis.hint && <p className="mt-1 text-fg-3">{diagnosis.hint}</p>}
        {(action || (diagnosis.cancelable && diagnosis.task_id)) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {action}
            {diagnosis.cancelable && diagnosis.task_id && (
              <ConfirmPopover
                title="取消任务等待？"
                description="仅取消排队任务或本次授权状态核对，不会撤销远端变更。"
                confirmText="取消等待"
                variant="warning"
                onConfirm={() => cancel.mutate(diagnosis.task_id)}
                trigger={
                  <Button size="xs" variant="outline" disabled={cancel.isPending}>
                    {cancel.isPending ? '取消中…' : '取消等待'}
                  </Button>
                }
              />
            )}
          </div>
        )}
      </Notice>
      {showTask && diagnosis.task_id && (
        <TaskDetailDialog task={diagnosis.task_id} onClose={() => setShowTask(false)} />
      )}
    </>
  );
}
