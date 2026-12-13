import {
  Clock01Icon as Clock,
  CopyIcon as Copy,
  LoaderCircleIcon as Loader,
  PlayIcon as Play,
  RefreshCwIcon as RefreshCw,
  TerminalIcon as Terminal,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import {
  cancelClientToolExecutionApi,
  getClientToolExecutionApi,
  inspectClientToolApi,
  listClientToolExecutionsApi,
  runClientToolApi,
  type ToolAction,
  type ToolDefinition,
  type ToolExecution,
  type ToolParam,
  type ToolStructuredResult,
} from '@/apis/tools';
import { Pill, type PillTone } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { Disclosure } from '@/components/form/compose';
import { SelectMenu } from '@/components/form/controls';
import { Button, IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { copyText } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';

const riskMeta: Record<ToolDefinition['risk'], { label: string; tone: PillTone }> = {
  read_only: { label: '只读诊断', tone: 'teal' },
  normal: { label: '系统调优', tone: 'neutral' },
  destructive: { label: '高危变更', tone: 'amber' },
};

const resultToneClass: Record<NonNullable<ToolStructuredResult['tone']>, string> = {
  ok: 'text-teal',
  warn: 'text-amber',
  error: 'text-rose',
  muted: 'text-fg-3',
};

const execStatusMeta: Record<ToolExecution['status'], { label: string; tone: PillTone }> = {
  running: { label: '执行中…', tone: 'sky' },
  succeeded: { label: '已完成', tone: 'teal' },
  failed: { label: '执行失败', tone: 'rose' },
  timed_out: { label: '执行超时', tone: 'amber' },
  cancelled: { label: '已取消', tone: 'neutral' },
  unknown: { label: '状态未确认', tone: 'amber' },
};

function defaultParamsOf(actions: ToolAction[]): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {};
  for (const action of actions) {
    for (const param of action.params ?? []) {
      const options = param.options ?? [];
      if (param.default !== undefined && param.default !== null) {
        values[param.key] = param.default;
      } else if (param.type === 'bool') {
        values[param.key] = false;
      } else if (param.type === 'enum' && options[0]) {
        values[param.key] = options[0].value;
      } else {
        values[param.key] = '';
      }
    }
  }
  return values;
}

function StructuredSummaryCard({ result }: { result: ToolStructuredResult }) {
  const facts = result.facts ?? [];
  const notes = result.notes ?? [];
  return (
    <div className="flex flex-col gap-2">
      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-control bg-inset px-3 py-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0">
              <dt className="text-fg-3">{fact.label}</dt>
              <dd className="mt-0.5 break-all text-fg">{fact.value || '—'}</dd>
            </div>
          ))}
        </dl>
      )}
      {notes.length > 0 && (
        <div className="flex flex-col gap-0.5 text-11 text-fg-3">
          {notes.map((note) => (
            <p key={note} className="break-words">
              {note}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function ParamField({
  param,
  value,
  disabled,
  onChange,
}: {
  param: ToolParam;
  value: string | number | boolean | undefined;
  disabled: boolean;
  onChange: (next: string | number | boolean) => void;
}) {
  const id = useId();
  if (param.type === 'bool') {
    const checked = Boolean(value);
    return (
      <div className="flex items-center justify-between gap-3 rounded-control bg-inset/60 px-3 py-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="min-w-0">
          <span id={id} className="text-12 font-medium text-fg">
            {param.label}
          </span>
          {param.description && <p className="mt-0.5 text-11 text-fg-3">{param.description}</p>}
        </div>
        <Switch aria-labelledby={id} checked={checked} onChange={(next) => onChange(next)} disabled={disabled} />
      </div>
    );
  }

  if (param.type === 'enum') {
    const options = param.options ?? [];
    const current = String(value ?? param.default ?? options[0]?.value ?? '');
    if (options.length <= 3) {
      const optionValues = options.map((o) => o.value);
      return (
        <div className="flex flex-col gap-1.5">
          <span className="text-12 font-medium text-fg-2">{param.label}</span>
          <Segmented
            label={param.label}
            options={optionValues}
            value={current}
            onChange={(next) => onChange(next)}
            disabled={disabled}
            renderOption={(val) => options.find((o) => o.value === val)?.label ?? val}
          />
          {param.description && <p className="text-11 text-fg-3">{param.description}</p>}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-12 font-medium text-fg-2">
          {param.label}
        </label>
        <SelectMenu
          id={id}
          value={current}
          onChange={(next) => onChange(next)}
          disabled={disabled}
          options={options.map((o) => ({ value: o.value, label: o.label }))}
        />
        {param.description && <p className="text-11 text-fg-3">{param.description}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-12 font-medium text-fg-2">
        {param.label}
      </label>
      <Input
        id={id}
        type={param.type === 'int' ? 'number' : 'text'}
        value={String(value ?? '')}
        placeholder={param.placeholder || undefined}
        disabled={disabled}
        onChange={(event) => {
          const text = event.target.value;
          if (param.type === 'int') {
            onChange(text === '' ? '' : Number(text));
          } else {
            onChange(text);
          }
        }}
        className="font-mono text-12"
      />
      {param.description && <p className="text-11 text-fg-3">{param.description}</p>}
    </div>
  );
}

export function ToolWorkspace({ server, tool }: { server: Client; tool: ToolDefinition }) {
  const cache = useQueryClient();
  const [params, setParams] = useState<Record<string, string | number | boolean>>(() => defaultParamsOf(tool.actions));
  const [activeExecId, setActiveExecId] = useState<string | null>(null);
  const terminalRef = useRef<HTMLPreElement>(null);
  const prevStatusRef = useRef<string | null>(null);

  const inspectQuery = useQuery({
    queryKey: queryKeys.clients.toolInspect(server.id, tool.id),
    queryFn: ({ signal }) => inspectClientToolApi(server.id, tool.id, signal),
    enabled: tool.has_inspect && server.online,
    staleTime: 30_000,
  });

  const historyQuery = useQuery({
    queryKey: queryKeys.clients.toolExecutions(server.id, tool.id),
    queryFn: ({ signal }) => listClientToolExecutionsApi(server.id, { tool_id: tool.id, limit: 10 }, signal),
    staleTime: 15_000,
  });

  const historyItems = historyQuery.data?.items ?? [];
  const runningExec = historyItems.find((item) => item.status === 'running' || item.status === 'unknown') ?? null;
  if (runningExec && activeExecId === null) {
    setActiveExecId(runningExec.id);
  }
  const shownExecId = activeExecId ?? runningExec?.id ?? null;

  const executionQuery = useQuery({
    queryKey: queryKeys.clients.toolExecution(server.id, shownExecId ?? ''),
    queryFn: ({ signal }) => getClientToolExecutionApi(server.id, shownExecId ?? '', 0, signal),
    enabled: Boolean(shownExecId),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1000 : false),
  });

  const currentExec = executionQuery.data ?? null;
  const isRunning = currentExec?.status === 'running';

  // Refresh stateful inspect & history once an active execution reaches a terminal state.
  useEffect(() => {
    const status = currentExec?.status ?? null;
    if (prevStatusRef.current === 'running' && status && status !== 'running') {
      void cache.invalidateQueries({ queryKey: queryKeys.clients.toolExecutions(server.id, tool.id) });
      if (tool.has_inspect) {
        void cache.invalidateQueries({ queryKey: queryKeys.clients.toolInspect(server.id, tool.id) });
      }
      if (status === 'succeeded') {
        toast.success(`${tool.name} 执行完成`);
      }
    }
    prevStatusRef.current = status;
  }, [cache, currentExec?.status, server.id, tool.has_inspect, tool.id, tool.name]);

  // Keep terminal scrolled to bottom while streaming output.
  useEffect(() => {
    if (terminalRef.current && currentExec?.output) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [currentExec?.output]);

  const runMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ action }: { action: ToolAction }) => {
      const payloadParams: Record<string, unknown> = {};
      for (const p of action.params ?? []) {
        const val = params[p.key];
        if (val !== undefined && val !== '') payloadParams[p.key] = val;
      }
      return runClientToolApi(server.id, tool.id, { action: action.id, params: payloadParams });
    },
    onSuccess: (created) => {
      prevStatusRef.current = created.status;
      setActiveExecId(created.id);
      cache.setQueryData(queryKeys.clients.toolExecution(server.id, created.id), created);
      void cache.invalidateQueries({ queryKey: queryKeys.clients.toolExecutions(server.id, tool.id) });
      if (created.status !== 'running' && tool.has_inspect) {
        void cache.invalidateQueries({ queryKey: queryKeys.clients.toolInspect(server.id, tool.id) });
      }
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (execId: string) => cancelClientToolExecutionApi(server.id, execId),
    onSuccess: (updated) => {
      cache.setQueryData(queryKeys.clients.toolExecution(server.id, updated.id), updated);
      void cache.invalidateQueries({ queryKey: queryKeys.clients.toolExecutions(server.id, tool.id) });
      toast.success('已发送取消指令');
    },
  });

  const busy = runMutation.isPending || isRunning;
  const unsupported = inspectQuery.data?.supported_by_agent === false;
  const disabledOnNode = inspectQuery.data?.error_code === 'tools_disabled';
  const canExecute = server.online && server.enabled && !unsupported && !disabledOnNode;

  // Collect unique parameter definitions across actions (in declaration order) to render once.
  const uniqueParams: ToolParam[] = [];
  const seenKeys = new Set<string>();
  for (const action of tool.actions) {
    for (const param of action.params ?? []) {
      if (!seenKeys.has(param.key)) {
        seenKeys.add(param.key);
        uniqueParams.push(param);
      }
    }
  }

  const risk = riskMeta[tool.risk];
  const inspectData = inspectQuery.data;

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-15 font-medium text-fg">{tool.name}</h3>
            <Pill tone={risk.tone}>{risk.label}</Pill>
            {tool.exclusive && <Pill tone="neutral">互斥执行</Pill>}
          </div>
          <p className="mt-1 text-12 leading-relaxed text-fg-3">{tool.description}</p>
        </div>
        {tool.has_inspect && (
          <IconButton
            size="xs"
            label="刷新当前状态"
            title="刷新当前状态"
            disabled={!server.online || inspectQuery.isFetching || busy}
            onClick={() => void inspectQuery.refetch()}
          >
            <HugeiconsIcon
              icon={RefreshCw}
              aria-hidden="true"
              className={cn(inspectQuery.isFetching && 'animate-spin motion-reduce:animate-none')}
            />
          </IconButton>
        )}
      </div>

      {/* Connectivity / Capability Notices */}
      {!server.online && (
        <Notice tone="warn" title="客户端当前离线">
          仅在线客户端支持探测状态与下发脚本；仍可查看历史执行记录与脚本内容。
        </Notice>
      )}
      {unsupported && (
        <Notice tone="warn" title="Agent 版本过旧">
          {inspectData?.error || '当前 Agent 版本不支持实用工具，请先升级 Agent。'}
        </Notice>
      )}
      {disabledOnNode && (
        <Notice tone="error" title="节点已禁用远程工具">
          该客户端配置了 tools_enabled: false，已拒绝脚本执行。
        </Notice>
      )}

      {/* Stateful Inspect Card */}
      {tool.has_inspect && server.online && !unsupported && !disabledOnNode && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-12">
            <span className="font-medium text-fg-2">当前状态</span>
            {inspectQuery.isPending ? (
              <span className="text-fg-3">探测中…</span>
            ) : inspectQuery.isError ? (
              <span className="text-rose">{errorMessage(inspectQuery.error, '探测失败')}</span>
            ) : inspectData?.result?.summary ? (
              <span className={cn('font-medium', resultToneClass[inspectData.result.tone ?? 'muted'])}>
                {inspectData.result.summary}
              </span>
            ) : inspectData?.error ? (
              <span className="text-rose">{inspectData.error}</span>
            ) : null}
          </div>
          {inspectData?.result && <StructuredSummaryCard result={inspectData.result} />}
        </section>
      )}

      {/* Parameters & Action Buttons */}
      <section className="flex flex-col gap-3 rounded-control bg-raised p-3.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        {uniqueParams.length > 0 && (
          <div className="flex flex-col gap-3">
            {uniqueParams.map((param) => (
              <ParamField
                key={param.key}
                param={param}
                value={params[param.key]}
                disabled={!canExecute || busy}
                onChange={(next) => setParams((prev) => ({ ...prev, [param.key]: next }))}
              />
            ))}
          </div>
        )}

        {runMutation.isError && <Notice tone="error">{errorMessage(runMutation.error, '启动工具执行失败')}</Notice>}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-11 text-fg-3 tnum">
            超时上限 {tool.timeout_seconds}s · 通过加密通道校验 SHA-256 下发
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {tool.actions.map((action) => {
              const btn = (
                <Button
                  key={action.id}
                  size="xs"
                  variant={
                    action.variant === 'primary' ? 'primary' : action.variant === 'destructive' ? 'danger' : 'outline'
                  }
                  disabled={!canExecute || busy}
                  onClick={action.confirm ? undefined : () => runMutation.mutate({ action })}
                >
                  {runMutation.isPending && runMutation.variables?.action.id === action.id ? (
                    <HugeiconsIcon icon={Loader} className="animate-spin" aria-hidden="true" />
                  ) : action.variant === 'primary' ? (
                    <HugeiconsIcon icon={Play} aria-hidden="true" />
                  ) : null}
                  {action.label}
                </Button>
              );
              if (action.confirm) {
                return (
                  <ConfirmPopover
                    key={action.id}
                    title={`确认${action.label}？`}
                    description={action.confirm}
                    confirmText={action.label}
                    variant={action.variant === 'destructive' ? 'destructive' : 'warning'}
                    onConfirm={() => runMutation.mutate({ action })}
                    trigger={btn}
                  />
                );
              }
              return btn;
            })}
          </div>
        </div>
      </section>

      {/* Active / Selected Execution Terminal */}
      {currentExec && (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-12">
              <HugeiconsIcon icon={Terminal} className="size-3.5 text-fg-3" aria-hidden="true" />
              <span className="font-medium text-fg">执行输出</span>
              <Pill tone={execStatusMeta[currentExec.status].tone}>{execStatusMeta[currentExec.status].label}</Pill>
              {currentExec.exit_code !== null && currentExec.exit_code !== undefined && (
                <span className="font-mono text-11 text-fg-3 tnum">exit {currentExec.exit_code}</span>
              )}
              <span className="font-mono text-11 text-fg-3 tnum">
                {currentExec.duration_ms >= 1000
                  ? `${(currentExec.duration_ms / 1000).toFixed(1)}s`
                  : `${currentExec.duration_ms}ms`}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {currentExec.status === 'unknown' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={executionQuery.isFetching}
                  onClick={() => void executionQuery.refetch()}
                >
                  核对执行
                </Button>
              )}
              {(isRunning || currentExec.status === 'unknown') && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(currentExec.id)}
                >
                  <HugeiconsIcon icon={X} aria-hidden="true" />
                  {cancelMutation.isPending ? '停止中…' : '停止执行'}
                </Button>
              )}
              {currentExec.output && (
                <IconButton
                  size="xs"
                  label="复制输出"
                  title="复制输出"
                  onClick={() => void copyText(currentExec.output, '执行输出')}
                >
                  <HugeiconsIcon icon={Copy} aria-hidden="true" />
                </IconButton>
              )}
            </div>
          </div>

          {currentExec.result && <StructuredSummaryCard result={currentExec.result} />}

          {currentExec.error_message && currentExec.status !== 'succeeded' && (
            <p className="text-12 text-rose">{currentExec.error_message}</p>
          )}

          <pre
            ref={terminalRef}
            className="max-h-56 overflow-auto rounded-control bg-inset p-3 font-mono text-12 leading-relaxed break-words whitespace-pre-wrap text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
          >
            {currentExec.output || (isRunning ? '正在等待远端输出…' : '（无标准输出）')}
          </pre>
          {currentExec.truncated && <p className="text-11 text-fg-3">输出超过上限，仅保留前 256 KiB。</p>}
        </section>
      )}

      {/* Script Preview Disclosure */}
      <div className="border-t border-line-subtle pt-3">
        <Disclosure
          title="查看下发的 Shell 脚本"
          summary={`SHA-256 ${tool.actions[0]?.script_sha256.slice(0, 12) ?? ''}`}
        >
          <div className="flex flex-col gap-3">
            {tool.actions.map((action, idx) => {
              // Avoid duplicating identical apply.sh across multiple actions of the same tool.
              const prevSame = tool.actions.slice(0, idx).some((a) => a.script_sha256 === action.script_sha256);
              if (prevSame) return null;
              return (
                <div key={action.id} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-11 text-fg-3">
                    <span>执行脚本（{action.interpreter}）</span>
                    <span className="font-mono">{action.script_sha256.slice(0, 16)}</span>
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-control bg-inset p-2.5 font-mono text-11 leading-relaxed text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                    {action.script_preview}
                  </pre>
                </div>
              );
            })}
          </div>
        </Disclosure>
      </div>

      {/* Recent Execution History */}
      {historyItems.length > 0 && (
        <div className="border-t border-line-subtle pt-3">
          <Disclosure title="最近执行记录" summary={`${historyItems.length} 条`}>
            <div className="flex flex-col divide-y divide-line-subtle rounded-control bg-inset/50 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
              {historyItems.map((item) => {
                const status = execStatusMeta[item.status];
                const selected = item.id === activeExecId;
                const actionLabel = tool.actions.find((a) => a.id === item.action)?.label ?? item.action;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      prevStatusRef.current = item.status;
                      setActiveExecId(item.id);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-12 transition-colors hover:bg-hover',
                      selected && 'bg-accent-soft/40',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Pill tone={status.tone}>{status.label}</Pill>
                      <span className="truncate font-medium text-fg">{actionLabel}</span>
                      {item.actor && <span className="truncate text-11 text-fg-3">· {item.actor}</span>}
                    </span>
                    <span
                      className="flex shrink-0 items-center gap-1 text-11 text-fg-3 tnum"
                      title={formatDateTime(item.created_at)}
                    >
                      <HugeiconsIcon icon={Clock} className="size-3" aria-hidden="true" />
                      {relativeTime(item.created_at)}
                    </span>
                  </button>
                );
              })}
            </div>
          </Disclosure>
        </div>
      )}
    </div>
  );
}
