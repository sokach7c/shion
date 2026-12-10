import { CloudUploadIcon as CloudUpload, RefreshCwIcon as RefreshCw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { PublishPreview } from '@/pages/clients/detail/xray/config/config-preview';
import { DraftChanges } from '@/pages/clients/detail/xray/config/draft-changes';
import { PublishDiagnosisCard } from '@/pages/clients/detail/xray/publish-diagnosis';
import { formatAgo } from '@/services/clients/display';
import type { Client as Server } from '@/services/clients/model';
import { useXrayQuery, useXrayStatus } from '@/services/xray/queries';
import { renderedFor, useXrayDraft, useXrayStore, useXraySync } from '@/services/xray/store';
import type { XraySettings } from '@/services/xray/types';
import { copyText } from '@/utils/clipboard';

/** Xray 分区共用：同步状态与页内工具栏。 */

export const syncTone = {
  synced: 'bg-teal',
  pending: 'bg-amber',
  blocked: 'bg-rose',
  syncing: 'bg-accent',
} as const;

export function useSync(server: Server) {
  const [review, setReview] = useState(false);
  const launching = useRef(false);
  const resolveReview = useRef<((accepted: boolean) => void) | null>(null);
  useEffect(
    () => () => {
      resolveReview.current?.(false);
    },
    [],
  );
  const finishReview = (accepted: boolean) => {
    resolveReview.current?.(accepted);
    resolveReview.current = null;
    setReview(false);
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
      ? '未在预期时间内确认，可刷新状态或人工重新发布；超时不代表远端已停止执行。'
      : `编辑 #${sync.desired} · 目标 #${sync.published} · 运行 ${sync.applied ? `#${sync.applied}` : '待确认'}`);
  const run = () => {
    if (launching.current) return;
    launching.current = true;
    void syncNow(
      server.id,
      () =>
        new Promise<boolean>((resolve) => {
          resolveReview.current = resolve;
          setReview(true);
        }),
    ).finally(() => {
      launching.current = false;
    });
  };
  const canPublish = pending > 0 || unresolved || failed || sync.retryable;
  const actionLabel = submitting ? '提交中…' : failed || sync.retryable ? '重试发布' : unresolved ? '待确认' : '发布';
  return {
    ...status,
    reviewDialog: (
      <Dialog
        open={review}
        onClose={() => finishReview(false)}
        width={960}
        title="复核并发布"
        description="保存当前配置并发布，实际结果以客户端回执为准。"
        bodyClassName="flex flex-col gap-5 pb-5 [&>*]:shrink-0"
        footer={
          <>
            <p className="min-w-0 flex-1 truncate text-12 text-fg-3">发布后由 Agent 校验并应用，结果见同步状态。</p>
            <Button variant="outline" onClick={() => finishReview(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => finishReview(true)}>
              确认发布
            </Button>
          </>
        }
      >
        <DraftChanges id={server.id} />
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
    disabled: submitting || !!sync.operationBusy || (unresolved && !sync.retryable),
  };
}

/** 行内同步状态：圆点 + 文案；有待同步修订且探针在线时附「同步」按钮。 */
export function SyncStatus({ server, compact }: { server: Server; compact?: boolean }) {
  const query = useXrayQuery(server.id);
  const sync = useSync(server);
  if (query.isPending) return <LoadingText>正在加载配置…</LoadingText>;
  if (query.error)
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
            disabled={sync.submitting || !!sync.sync.operationBusy || !server.online}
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
  const [showDraft, setShowDraft] = useState(false);
  const draft = useXrayDraft(server.id);
  const query = useXrayQuery(server.id);
  const sync = useSync(server);
  const enabled = Boolean(query.data) && sync.canPublish && !sync.disabled;
  const title = !query.data
    ? '正在读取配置状态'
    : sync.sync.operationBusy
      ? 'Agent 正在执行其他操作，请等待结束'
      : sync.canPublish
        ? `${sync.title} · ${sync.detail}`
        : `没有待发布的变更 · ${sync.title}`;
  return (
    <div className="flex items-center gap-2.5">
      {sync.reviewDialog}
      {draft && (
        <Button size="sm" variant="ghost" onClick={() => setShowDraft(true)}>
          {draft.conflict ? '处理配置冲突' : '查看本地修改'}
        </Button>
      )}
      <Dialog open={showDraft} onClose={() => setShowDraft(false)} title="本地修改" bodyClassName="pb-4">
        <DraftChanges id={server.id} />
      </Dialog>
      <span className="flex items-center gap-1.5 text-12 text-fg-3 max-md:hidden" aria-live="polite">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            syncTone[sync.state],
            sync.state === 'syncing' && 'animate-pulse motion-reduce:animate-none',
          )}
        />
        {sync.pending > 0 ? '有修改待发布' : sync.state === 'synced' ? '已同步' : sync.title}
      </span>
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

export function XrayDataBoundary({ serverId, children }: { serverId: string; children: ReactNode }) {
  const query = useXrayQuery(serverId);
  if (query.isPending) return <LoadingText className="text-13">正在加载配置…</LoadingText>;
  if (query.error)
    return (
      <Button variant="outline" onClick={() => void query.refetch()}>
        配置加载失败，点击重试
      </Button>
    );
  return children;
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

type Edit = { draft: XraySettings; baseline: XraySettings; base: number };
const pending = (edit: Edit | null): edit is Edit =>
  !!edit && JSON.stringify(edit.draft) !== JSON.stringify(edit.baseline);

/**
 * 表单草稿：未修改时直接跟随最新 `settings` 与编辑修订；开始修改时捕获基线，
 * 保存或撤销后回到跟随状态。
 */
export function useSettingsDraft(serverId: string, settings: XraySettings) {
  const desired = useXraySync(serverId).desired;
  const [edit, setEdit] = useState<Edit | null>(null);
  const active = pending(edit) ? edit : null;
  return {
    draft: active?.draft ?? settings,
    baseline: active?.baseline ?? settings,
    base: active?.base ?? desired,
    update: (change: (current: XraySettings) => XraySettings) =>
      setEdit((current) => {
        const from = pending(current) ? current : { draft: settings, baseline: settings, base: desired };
        return { ...from, draft: change(from.draft) };
      }),
    clear: () => setEdit(null),
  };
}
