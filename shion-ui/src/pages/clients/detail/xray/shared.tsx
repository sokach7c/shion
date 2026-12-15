import {
  CloudUploadIcon as CloudUpload,
  RefreshCwIcon as RefreshCw,
  RotateCcwIcon as RotateCcw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { PublishDiagnosisCard } from '@/pages/clients/detail/xray/publish-diagnosis';
import { formatAgo } from '@/services/clients/display';
import type { Client as Server } from '@/services/clients/model';
import { useXrayQuery, useXrayStatus } from '@/services/xray/queries';
import { renderedFor, useXrayDraft, useXrayStore } from '@/services/xray/store';
import { copyText } from '@/utils/clipboard';
import { PublishPreview } from './config/config-preview';

/** Xray 分区共用：同步状态与页内工具栏。 */

export const syncTone = {
  synced: 'bg-teal',
  pending: 'bg-amber',
  blocked: 'bg-rose',
  syncing: 'bg-accent',
} as const;

export function useSync(server: Server) {
  const launching = useRef(false);
  const [review, setReview] = useState<((confirmed: boolean) => void) | null>(null);
  useEffect(() => () => review?.(false), [review]);
  const conflict = useXrayDraft(server.id)?.conflict;
  const finishReview = (confirmed: boolean) => {
    review?.(confirmed);
    setReview(null);
  };
  const status = useXrayStatus(server);
  const syncNow = useXrayStore((store) => store.syncNow);
  const { sync, pending } = status;
  const ago = sync.appliedAt ? formatAgo(Math.round((Date.now() - sync.appliedAt) / 1000)) : null;
  const submitting = useXrayStore((store) => !!store.busy[server.id]);
  const unresolved = ['pending', 'applying', 'unknown'].includes(sync.status);
  const failed = ['failed', 'recovery_failed'].includes(sync.status);
  const title = failed
    ? '发布失败'
    : sync.error
      ? ['applied', 'cached'].includes(sync.status)
        ? '运行异常'
        : '发布受阻'
      : sync.confirmationOverdue
        ? '发布确认超时，结果待核对'
        : sync.status === 'unknown'
          ? '发布结果待确认'
          : sync.syncing
            ? `发布 #${sync.publication} · ${sync.status === 'pending' ? '等待 Agent 接收' : sync.stage === 'waiting_resources' ? '等待 GEO 资源' : sync.stage === 'received' ? '已接收，等待应用' : '应用中'}`
            : pending > 0
              ? '有本地修改待发布'
              : sync.cached && sync.cached === sync.published && !sync.applied
                ? `版本 #${sync.cached} 已缓存，未运行`
                : sync.applied
                  ? `版本 #${sync.applied} 已生效`
                  : sync.published
                    ? `目标 #${sync.published} 已发布，运行状态待确认`
                    : '尚未发布';
  const detail =
    sync.error ||
    (sync.confirmationOverdue
      ? '未在预期时间内确认，可刷新状态或重新发布。'
      : `编辑 #${sync.desired} · 目标 #${sync.published} · 运行 ${sync.applied ? `#${sync.applied}` : '待确认'}`);
  const run = () => {
    if (launching.current || conflict) return;
    launching.current = true;
    void syncNow(server.id, () => new Promise<boolean>((resolve) => setReview(() => resolve))).finally(() => {
      launching.current = false;
    });
  };
  const canPublish = pending > 0 || unresolved || failed || sync.retryable;
  const actionLabel = submitting ? '提交中…' : failed || sync.retryable ? '重试发布' : unresolved ? '待确认' : '发布';
  return {
    ...status,
    reviewDialog: review && (
      <Dialog
        open
        width={920}
        title="确认发布 Xray 配置"
        onClose={() => finishReview(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => finishReview(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={conflict || sync.operationBusy} onClick={() => finishReview(true)}>
              确认发布
            </Button>
          </>
        }
      >
        <PublishPreview id={server.id} />
      </Dialog>
    ),
    title,
    detail,
    ago,
    run,
    submitting,
    canPublish,
    actionLabel,
    disabled: !!conflict || submitting || !!sync.operationBusy || (unresolved && !sync.retryable),
  };
}

/** 行内同步状态：圆点 + 文案；有待同步修订且探针在线时附「同步」按钮。 */
export function SyncStatus({ server, compact }: { server: Server; compact?: boolean }) {
  const query = useXrayQuery(server.id);
  const sync = useSync(server);
  if (query.isPending) return <LoadingText>正在加载配置…</LoadingText>;
  if (query.error && !query.data)
    return (
      <Button variant="ghost" size="xs" onClick={() => void query.refetch()}>
        配置加载失败，点击重试
      </Button>
    );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {sync.reviewDialog}
      <span
        aria-hidden
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          syncTone[sync.state],
          sync.state === 'syncing' && 'animate-pulse motion-reduce:animate-none',
        )}
      />
      <span className="min-w-0 text-12" aria-live="polite" title={sync.detail}>
        <span className={cn(sync.state === 'synced' ? 'text-fg-3' : 'font-medium text-fg')}>{sync.title}</span>
        {!compact && <span className="text-fg-3"> · {sync.detail}</span>}
      </span>
      <Button variant="ghost" size="xs" disabled={query.isFetching} onClick={() => void query.refetch()}>
        刷新状态
      </Button>
      {sync.canPublish && (
        <Button
          variant="outline"
          size="xs"
          disabled={sync.disabled}
          onClick={sync.run}
          className="shrink-0 gap-1.5 bg-transparent"
          title={sync.sync.operationBusy ? 'Agent 正在执行其他操作，请等待结束' : undefined}
        >
          <HugeiconsIcon
            aria-hidden="true"
            icon={RefreshCw}
            className={cn('size-3', sync.submitting && 'animate-spin motion-reduce:animate-none')}
          />
          {sync.actionLabel}
        </Button>
      )}
      {(sync.state === 'blocked' ||
        sync.sync.confirmationOverdue ||
        (sync.sync.diagnosis && sync.sync.diagnosis.category !== 'unknown')) &&
        sync.sync.diagnosis && (
          <PublishDiagnosisCard
            clientId={server.id}
            diagnosis={sync.sync.diagnosis}
            onRetry={sync.run}
            disabled={sync.disabled || !server.online}
          />
        )}
    </div>
  );
}

/**
 * 详情页标签栏右侧的快速发布：有未发布的配置版本（或上次发布需重试 / 待确认）时可点，
 * 沿用同一发布确认流程；其余时间禁用，悬停说明当前同步状态。
 */
export function PublishButton({ server }: { server: Server }) {
  const [discarding, setDiscarding] = useState(false);
  const draft = useXrayDraft(server.id);
  const query = useXrayQuery(server.id);
  const sync = useSync(server);
  const enabled = Boolean(query.data) && sync.canPublish && !sync.disabled && !draft?.conflict;
  const title = !query.data
    ? '正在读取配置状态'
    : draft?.conflict
      ? '服务端配置已变化，请先点击重置还原为当前配置'
      : sync.sync.operationBusy
        ? 'Agent 正在执行其他操作，请等待结束'
        : sync.canPublish
          ? `${sync.title} · ${sync.detail}`
          : `没有待发布的变更 · ${sync.title}`;
  async function resetDraft() {
    if (discarding || sync.submitting) return;
    setDiscarding(true);
    try {
      await useXrayStore.getState().discard(server.id);
      toast.success('已清除本地草稿，还原为当前配置');
    } finally {
      setDiscarding(false);
    }
  }
  return (
    <div className="flex items-center gap-2">
      {sync.reviewDialog}
      <span className="flex items-center gap-1.5 text-12 text-fg-3 max-md:hidden" aria-live="polite">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            draft?.conflict ? 'bg-amber' : syncTone[sync.state],
            !draft?.conflict && sync.state === 'syncing' && 'animate-pulse motion-reduce:animate-none',
          )}
        />
        {draft?.conflict
          ? '服务端配置已变化'
          : sync.pending > 0
            ? '有草稿待发布'
            : sync.state === 'synced'
              ? '已同步'
              : sync.title}
      </span>
      {draft && (
        <ConfirmPopover
          variant="destructive"
          title="重置本地草稿？"
          description="将清除本地修改并还原为当前服务端配置。"
          confirmText="重置草稿"
          onConfirm={resetDraft}
          trigger={
            <Button
              size="sm"
              variant="outline"
              disabled={discarding || sync.submitting}
              title="清除本地草稿，还原为当前配置"
              className="gap-1.5"
            >
              <HugeiconsIcon aria-hidden="true" icon={RotateCcw} className="size-3.5" />
              重置
            </Button>
          }
        />
      )}
      <Button
        variant={enabled ? 'primary' : 'outline'}
        size="sm"
        disabled={!enabled}
        title={title}
        onClick={sync.run}
        className="gap-1.5"
      >
        <HugeiconsIcon
          aria-hidden="true"
          icon={CloudUpload}
          className={cn('size-3.5', sync.submitting && 'animate-pulse motion-reduce:animate-none')}
        />
        {sync.canPublish ? sync.actionLabel : '发布'}
        {sync.pending > 0 && (
          <span className="rounded-pill bg-on-accent/20 px-1.5 text-11 leading-4 font-medium tnum">草稿</span>
        )}
      </Button>
    </div>
  );
}

/** 页内工具栏：左侧标题说明或筛选，右侧操作。 */
export function PageBar({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export const toolButtonClass = 'pl-2';

/** 长凭据缩略显示：保留首 8 位与末 4 位。 */
export function maskSecret(value: string) {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export function XrayDataBoundary({
  serverId,
  preview,
  children,
}: {
  serverId: string;
  preview: boolean;
  children: ReactNode;
}) {
  const query = useXrayQuery(serverId);
  const draft = useXrayDraft(serverId);
  if (query.isPending) return <LoadingText className="text-13">正在加载配置…</LoadingText>;
  if (query.error && !query.data)
    return (
      <Button variant="outline" onClick={() => void query.refetch()}>
        配置加载失败，点击重试
      </Button>
    );
  return (
    <>
      {draft?.conflict && (
        <div role="alert" className="mb-3 rounded-card bg-amber/10 p-3 text-13 text-amber">
          服务端配置已变化，草稿已暂停编辑和发布。请先前往「配置预览」复制草稿，再点击顶部「重置」加载最新配置。
        </div>
      )}
      <div className="contents" inert={draft?.conflict && !preview}>
        {children}
      </div>
    </>
  );
}

export function copySavedEntry(id: string, section: 'inbounds' | 'outbounds', tag: string) {
  const text = renderedFor(id);
  const entry = text
    ? (JSON.parse(text)[section] as { tag: string }[] | undefined)?.find((item) => item.tag === tag)
    : null;
  if (!entry) {
    toast.error('该条目尚未保存或已停用，没有已生成的配置');
    return;
  }
  void copyText(JSON.stringify(entry, null, 2), '已保存配置');
}
