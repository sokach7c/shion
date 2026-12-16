import { CloudUploadIcon as Upgrade, XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type AgentUpgradeInfo, getClientUpgradeInfoApi, startClientUpgradeApi } from '@/apis/clients';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { toast } from '@/components/ui/toast';
import { agentUpgradable, agentUpgradeConfirmed, upgradePolling } from '@/pages/clients/agent/agent-update';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { getAuthContext } from '@/utils/auth';
import { isEditableTarget } from '@/utils/dom';
import { errorMessage } from '@/utils/errors';

type Check = { info?: AgentUpgradeInfo; error?: string };
type Submission = {
  phase: 'queued' | 'submitting' | 'accepted' | 'rejected' | 'unknown' | 'cancelled';
  taskId?: string;
  target?: string;
  code?: string;
  message?: string;
};
export type UpgradeTone = 'muted' | 'sky' | 'teal' | 'amber' | 'rose';

/** 卡片在选择模式下的状态：是否已选、不可选原因、升级进度与切换勾选。 */
export type UpgradeSelection = {
  selected: boolean;
  /** 不可选时的原因；可选时为 null。 */
  blocked: string | null;
  progress: { label: string; tone: UpgradeTone; error?: string } | null;
  onToggle: () => void;
};

async function concurrent<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  let cursor = 0;
  const results = new Array<R>(items.length);
  await Promise.all(
    Array.from({ length: Math.min(8, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await work(items[index]);
      }
    }),
  );
  return results;
}

type UpgradeClient = Pick<Client, 'enabled' | 'online' | 'agentVersion'>;

function reached(current: string | null | undefined, target: string | null) {
  return Boolean(
    current && target && (current.replace(/^v/, '') === target.replace(/^v/, '') || agentUpgradable(target, current)),
  );
}

export function upgradeBlocked(
  client: UpgradeClient,
  check: Check | undefined,
  submission: Submission | undefined,
  version: string | null,
) {
  if (submission?.phase === 'queued' || submission?.phase === 'submitting') return '正在提交';
  if (upgradePolling(check?.info, submission?.taskId)) return '已有升级任务';
  if (!client.enabled) return '接入已停用';
  if (!client.online) return '离线';
  if (!version) return '未取得目标版本';
  if (!client.agentVersion) return '版本未知';
  const info = check?.info;
  if (!agentUpgradable(client.agentVersion, version) || (info?.online && reached(info.current, version)))
    return '已是最新';
  if (
    submission?.taskId === info?.operation?.id &&
    info?.operation?.status === 'succeeded' &&
    reached(info.operation.payload.version, version)
  )
    return '已确认目标版本';
  return null;
}

export function progressOf(
  client: UpgradeClient,
  check: Check | undefined,
  submission: Submission | undefined,
  version: string | null,
): UpgradeSelection['progress'] {
  const info = check?.info;
  const operation = info?.operation;
  const target = submission?.target ?? version;
  const success = { label: '已确认目标版本', tone: 'teal' } as const;
  if (
    submission?.phase === 'accepted' &&
    ((client.online && reached(client.agentVersion, target)) || (info?.online && reached(info.current, target)))
  )
    return success;
  if (submission && submission.phase !== 'accepted') {
    const meta = {
      queued: { label: '等待提交', tone: 'muted' },
      submitting: { label: '正在提交', tone: 'sky' },
      rejected: {
        label:
          submission.code === 'maintenance_busy'
            ? '维护中'
            : submission.code === 'task_active'
              ? '已有升级任务'
              : '未受理',
        tone: 'rose',
      },
      unknown: { label: '结果未确认', tone: 'amber' },
      cancelled: { label: '未提交', tone: 'muted' },
    } as const;
    return {
      ...meta[submission.phase],
      error:
        submission.phase === 'unknown'
          ? `${submission.message ?? '请求结果未确认'}，请核对客户端与操作记录`
          : submission.phase === 'cancelled'
            ? '页面或登录状态已变化'
            : submission.message,
    };
  }
  const waiting = upgradePolling(info, submission?.taskId);
  if (
    !waiting &&
    operation &&
    (submission || operation.payload.version === target) &&
    (operation.status === 'succeeded' || agentUpgradeConfirmed(info))
  )
    return success;
  if (check?.error) return { label: '读取失败', tone: 'rose', error: check.error };
  if (submission?.taskId && waiting && operation?.id !== submission.taskId) return { label: '已受理', tone: 'sky' };
  if (!operation || (!submission && !waiting && operation.payload.version !== version)) return null;
  if (!submission && waiting)
    return { label: '已有升级任务', tone: 'sky', error: `正在更新至 ${operation.payload.version}` };
  if (operation.status === 'pending') return { label: '排队中', tone: 'sky' };
  if (operation.status === 'running') return { label: '升级中', tone: 'sky' };
  return {
    label: '升级未确认',
    tone: 'rose',
    error: operation.error_message ?? '请检查客户端版本与远端日志',
  };
}

/**
 * 客户端列表的批量升级：进入选择模式后在卡片上勾选，再统一提交。
 * 每台以主控升级信息逐台核对，并发 8 台提交；受理不代表完成，以目标版本重新接入确认。
 */
export function useBatchUpgrade(clients: Client[], allClients: Client[], version: string | null) {
  const cache = useQueryClient();
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [submissions, setSubmissions] = useState<Record<string, Submission>>({});
  const queueController = useRef<AbortController | null>(null);
  const sending = useRef(false);
  useEffect(() => {
    queueController.current = new AbortController();
    return () => {
      queueController.current?.abort();
    };
  }, []);

  const trackedClients = active ? allClients.filter((client) => client.enabled || submissions[client.id]) : [];
  const checks = useQueries({
    queries: trackedClients.map(({ id }) => ({
      queryKey: queryKeys.clients.agentUpgrade(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getClientUpgradeInfoApi(id, signal),
      retry: false,
      staleTime: 0,
      refetchInterval: (query: { state: { data?: AgentUpgradeInfo; error: unknown } }) =>
        upgradePolling(query.state.data, submissions[id]?.taskId) || (query.state.error ? 3000 : false),
      refetchIntervalInBackground: false,
    })),
  });
  const byId = new Map<string, Check>();
  const finished = new Set<string>();
  trackedClients.forEach(({ id }, index) => {
    const { data, error } = checks[index];
    byId.set(id, { info: data, error: error ? errorMessage(error, '读取失败') : undefined });
    const taskId = submissions[id]?.taskId;
    if (taskId && data?.operation && !upgradePolling(data, taskId)) finished.add(taskId);
  });
  const refreshed = useRef(new Set<string>());
  useEffect(() => {
    if (!active) refreshed.current.clear();
    const completed = [...finished].filter((id) => !refreshed.current.has(id));
    if (!completed.length) return;
    for (const id of completed) refreshed.current.add(id);
    void cache.invalidateQueries({ queryKey: queryKeys.clients.all, exact: true });
    void cache.invalidateQueries({ queryKey: queryKeys.tasks.all });
  }, [active, cache, finished]);
  const reasonOf = (client: Client) => upgradeBlocked(client, byId.get(client.id), submissions[client.id], version);
  const eligible = clients.filter((client) => reasonOf(client) === null);
  // 筛选变化、客户端离线或已提交后，不再可选的客户端自动移出本次选择。
  const chosen = eligible.filter((client) => selected.has(client.id));

  const update = (id: string, result: Submission) => {
    setSubmissions((previous) => ({ ...previous, [id]: result }));
  };
  const mutation = useMutation({
    retry: false,
    mutationFn: async ({ targets, target }: { targets: Client[]; target: string }) => {
      const revision = getAuthContext().revision;
      let authorized = true;
      setSubmissions((previous) => ({
        ...previous,
        ...Object.fromEntries(targets.map((client) => [client.id, { phase: 'queued' as const }])),
      }));
      return concurrent(targets, async (client) => {
        if (queueController.current?.signal.aborted || !authorized || getAuthContext().revision !== revision) {
          update(client.id, { phase: 'cancelled' });
          return false;
        }
        update(client.id, { phase: 'submitting' });
        try {
          const result = await startClientUpgradeApi(client.id, target);
          update(client.id, { phase: 'accepted', taskId: result.task_id, target });
          return true;
        } catch (error) {
          const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
          if (status === 401 || status === 403) authorized = false;
          update(client.id, {
            phase: [400, 401, 403, 404, 409, 422].includes(status) ? 'rejected' : 'unknown',
            code: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
            message: errorMessage(error, '请求未确认'),
          });
          return false;
        }
      });
    },
    onSuccess: (results) => {
      if (queueController.current?.signal.aborted) return;
      const accepted = results.filter(Boolean).length;
      const message = `${accepted} / ${results.length} 台升级任务已受理`;
      if (accepted === results.length)
        toast.success(message, { description: '卡片上显示逐台进度，以目标版本重新接入确认结果。' });
      else toast.warning(message, { description: '未受理或结果未确认的客户端请在卡片上核对。' });
      setSelected(new Set());
    },
    onSettled: () => {
      sending.current = false;
      void cache.invalidateQueries({ queryKey: queryKeys.clients.all });
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });

  function start() {
    setSubmissions({});
    setSelected(new Set());
    setActive(true);
  }
  const exit = useCallback(() => {
    if (sending.current) return;
    setActive(false);
    setSelected(new Set());
    setSubmissions({});
  }, []);
  function toggle(id: string) {
    if (sending.current) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function run() {
    if (sending.current || !version || !chosen.length) return;
    sending.current = true;
    mutation.mutate({ targets: chosen, target: version });
  }

  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      exit();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, exit]);

  return {
    active,
    running: mutation.isPending,
    submitted: Object.keys(submissions).length,
    version,
    count: chosen.length,
    eligible: eligible.length,
    start,
    exit,
    run,
    selectAll: () => !sending.current && setSelected(new Set(eligible.map((client) => client.id))),
    clear: () => !sending.current && setSelected(new Set()),
    selectionOf: (client: Client): UpgradeSelection | undefined => {
      if (!active) return undefined;
      const blocked = reasonOf(client);
      return {
        selected: blocked === null && selected.has(client.id),
        blocked: mutation.isPending && blocked === null ? '正在提交' : blocked,
        progress: progressOf(client, byId.get(client.id), submissions[client.id], version),
        onToggle: () => toggle(client.id),
      };
    },
  };
}

export type BatchUpgrade = ReturnType<typeof useBatchUpgrade>;

/** 选择模式的批量操作栏，固定在页面中下方：已选数量、全选 / 清空、提交升级与退出。 */
export function BatchUpgradeBar({ batch }: { batch: BatchUpgrade }) {
  if (!batch.active) return null;
  const all = batch.eligible > 0 && batch.count === batch.eligible;
  return (
    // 页面主体的末尾：内容较短时由 mt-auto 推到可视区底部，内容较长时 sticky 固定在底部居中。
    <div className="pointer-events-none sticky bottom-6 z-30 mt-auto flex justify-center pt-6">
      <div
        role="toolbar"
        aria-label="批量升级 Agent"
        className="pointer-events-auto flex max-w-full rise-in flex-wrap items-center gap-1 rounded-card bg-overlay py-1.5 pr-1.5 pl-3.5 shadow-popover"
      >
        <span role="status" className="pr-1 text-13 whitespace-nowrap text-fg-2 tnum">
          已选 <span className="font-medium text-fg">{batch.count}</span>
          <span className="text-fg-3"> / {batch.eligible} 台可升级</span>
        </span>
        <Button
          variant="ghost"
          size="xs"
          disabled={batch.running || batch.eligible === 0}
          onClick={all ? batch.clear : batch.selectAll}
        >
          {all ? '清空' : '全选'}
        </Button>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        <ConfirmPopover
          align="center"
          title={`升级所选 ${batch.count} 台客户端至 ${batch.version}？`}
          description="使用签名安装包升级并重启 Agent，代理连接和监控会短暂中断。每台独立确认目标版本，失败不会自动重试。"
          confirmText="批量升级"
          variant="warning"
          onConfirm={batch.run}
          trigger={
            <Button variant="primary" size="sm" disabled={batch.running || batch.count === 0 || !batch.version}>
              <HugeiconsIcon aria-hidden="true" icon={Upgrade} strokeWidth={1.75} />
              {batch.running ? '正在提交…' : batch.version ? `升级至 ${batch.version}` : '未取得目标版本'}
            </Button>
          }
        />
        <Button
          variant="ghost"
          size="sm"
          className="gap-1 px-1.5 text-fg-2"
          disabled={batch.running}
          onClick={batch.exit}
          aria-label="退出批量升级"
          title={batch.submitted ? '退出后已受理的任务继续执行' : '退出批量升级'}
        >
          <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.75} />
          <Kbd variant="flat">esc</Kbd>
        </Button>
      </div>
    </div>
  );
}
