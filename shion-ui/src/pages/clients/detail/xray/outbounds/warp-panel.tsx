import {
  ArrowRight01Icon as ArrowRight,
  CheckIcon as Check,
  Clock01Icon as Clock,
  CloudIcon as Cloud,
  CopyIcon as Copy,
  LoaderCircleIcon as Loader,
  RefreshCwIcon as Refresh,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import {
  getWarpDraftApi,
  getWarpStateApi,
  operateWarpApi,
  reconcileWarpApi,
  type WarpOperation,
  type WarpState,
} from '@/apis/warp';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { TextInput } from '@/components/form/fields';
import { ViewSheet } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { serverSectionHref } from '@/pages/clients/sections';
import { queryKeys } from '@/services/query-keys';
import { createOutbound } from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { configFor, syncFor, useXrayStore } from '@/services/xray/store';
import { copyText } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';

type Action = 'register' | 'refresh' | 'license' | 'unregister' | 'draft' | 'reconcile';
const statusMeta: Record<
  string,
  {
    label: string;
    dot: string;
  }
> = {
  registered: {
    label: '已注册',
    dot: 'bg-teal',
  },
  unregistered: {
    label: '未注册',
    dot: 'bg-fg-4',
  },
  unknown: {
    label: '待确认',
    dot: 'bg-amber',
  },
  pending: {
    label: '等待执行',
    dot: 'bg-sky animate-pulse motion-reduce:animate-none',
  },
  running: {
    label: '执行中',
    dot: 'bg-sky animate-pulse motion-reduce:animate-none',
  },
  success: {
    label: '成功',
    dot: 'bg-teal',
  },
  failed: {
    label: '失败',
    dot: 'bg-rose',
  },
};
const statusOf = (status: string) =>
  statusMeta[status] ?? {
    label: status,
    dot: 'bg-fg-4',
  };
const actionLabel: Record<string, string> = {
  register: '注册账户',
  refresh: '刷新配置',
  license: '设置 WARP+',
  unregister: '注销账户',
  draft: '生成出站草稿',
  reconcile: '核对状态',
};
const busyStatuses = ['pending', 'running'];
function operationText(operation: WarpOperation) {
  const r = operation.result;
  return (
    r.error ??
    r.message ??
    (r.draft === 'saved'
      ? `草稿 #${r.version} 已保存，待手动发布`
      : r.draft === 'conflict'
        ? '账户操作成功，但草稿有冲突，请重新生成'
        : '')
  );
}
function useWarp(clientId: string, open: boolean) {
  const query = useQuery({
    queryKey: queryKeys.clients.warp(clientId),
    queryFn: ({ signal }) => getWarpStateApi(clientId, signal),
    // 关闭时只读一次用于摘要；打开或有操作执行中时每 5 秒刷新。
    refetchInterval: (q) =>
      open || q.state.data?.operations.some((o) => busyStatuses.includes(o.status)) ? 5000 : false,
  });
  const config = useXrayConfig(clientId);
  const outbounds = config.outbounds.filter((o) => o.warp);
  return {
    query,
    state: query.data,
    outbounds,
  };
}
function StatusDot({ status, className }: { status: string; className?: string }) {
  return <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', statusOf(status).dot, className)} />;
}
function Field({ label, value, mono, copy }: { label: string; value?: string | null; mono?: boolean; copy?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-raised px-3 py-2.5">
      <dt className="text-11 text-fg-3">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1">
        <span className={cn('truncate text-13 text-fg', mono && 'font-mono text-12', !value && 'text-fg-3')}>
          {value || '—'}
        </span>
        {copy && value && (
          <button
            type="button"
            aria-label={`复制${label}`}
            onClick={() => void copyText(copy, label)}
            className="grid size-5 shrink-0 place-items-center rounded-xs text-fg-3 hover:bg-hover hover:text-fg"
          >
            <HugeiconsIcon icon={Copy} className="size-3" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </dd>
    </div>
  );
}

/** 配置流程中的一步：序号或完成标记、标题与说明、右侧操作。 */
function Step({
  index,
  done,
  title,
  description,
  action,
  last,
}: {
  index: number;
  done: boolean;
  title: string;
  description: ReactNode;
  action?: ReactNode;
  last?: boolean;
}) {
  return (
    <li className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <div className="relative flex justify-center">
        <span
          className={cn(
            'z-[1] grid size-6 place-items-center rounded-full font-mono text-11',
            done ? 'bg-teal text-on-accent' : 'bg-raised text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
          )}
        >
          {done ? <HugeiconsIcon icon={Check} className="size-3" strokeWidth={2.5} aria-hidden="true" /> : index}
        </span>
        {!last && <span aria-hidden className="absolute top-6 bottom-0 w-px bg-line" />}
      </div>
      <div className={cn('flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2', !last && 'pb-5')}>
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-13 font-medium text-fg">{title}</p>
          <p className="mt-0.5 text-12 leading-relaxed text-fg-3">{description}</p>
        </div>
        {action && <div className="flex shrink-0 flex-wrap gap-1.5">{action}</div>}
      </div>
    </li>
  );
}
function Card({
  title,
  description,
  aside,
  children,
}: {
  title: string;
  description?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line)]">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-13 font-medium text-fg">{title}</h3>
          {description && <p className="mt-0.5 text-12 leading-relaxed text-fg-3">{description}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}
function WarpSheet({
  clientId,
  state,
  outbounds,
  loading,
  error,
  onRetry,
  onClose,
}: {
  clientId: string;
  state: WarpState | undefined;
  outbounds: {
    tag: string;
  }[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [license, setLicense] = useState('');
  const running = state?.operations.find((o) => busyStatuses.includes(o.status));
  const pending = Boolean(running);
  const registered = state?.status === 'registered';
  const snapshot = () => {
    return {
      base: syncFor(clientId).desired,
      editor: configFor(clientId),
      outbound_template: createOutbound('freedom', []),
    };
  };
  const mutation = useMutation({
    mutationFn: async ({ action, operation }: { action: Action; operation?: string }) => {
      if (action === 'draft') {
        const before = snapshot();
        const result = await getWarpDraftApi(clientId, before);
        if (configFor(clientId) !== before.editor) throw new Error('本地修改已变化，请重新生成');
        useXrayStore.getState().update(clientId, () => result.editor, before.base);
      } else if (action === 'reconcile') await reconcileWarpApi(clientId, operation);
      else
        await operateWarpApi(clientId, {
          action,
          license: action === 'license' ? license : '',
          terms_accepted: action === 'register',
        });
      if (action === 'license') setLicense('');
    },
    onSuccess: async (_result, { action }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.clients.warp(clientId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.clients.xray(clientId),
        }),
      ]);
      toast.success(
        action === 'draft'
          ? 'WARP 出站已暂存到浏览器，请检查后手动发布'
          : action === 'reconcile'
            ? '账户状态已核对'
            : '操作已受理，请查看执行记录',
      );
    },
  });
  const busy: Action | null = mutation.isPending ? mutation.variables.action : null;
  const locked = Boolean(busy) || pending;
  function run(action: Action, operation?: string) {
    if (busy) return Promise.resolve();
    return mutation
      .mutateAsync({
        action,
        operation,
      })
      .catch(() => undefined);
  }
  const spin = (action: Action) =>
    busy === action ? (
      <HugeiconsIcon icon={Loader} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
    ) : null;
  return (
    <ViewSheet
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      icon={Cloud}
      title="Cloudflare WARP"
      description="生成 warp-v4 / warp-v6 两个 WireGuard 出站，只用于 Xray 出站，不修改主机 VPN 或默认路由。"
    >
      {loading && !state && (
        <p className="text-13 text-fg-3" role="status">
          正在读取账户状态…
        </p>
      )}
      {Boolean(error) && !state && (
        <Notice
          tone="error"
          action={
            <Button size="xs" variant="outline" onClick={onRetry}>
              重试
            </Button>
          }
        >
          {errorMessage(error, '账户状态加载失败')}
        </Notice>
      )}
      {state && (
        <>
          <Card
            title="账户"
            description={
              state.reported_at ? `最近由 Agent 确认于 ${relativeTime(state.reported_at)}` : '尚未从 Agent 确认状态'
            }
            aside={
              <Button size="xs" variant="ghost" disabled={locked} onClick={() => void run('reconcile')}>
                {spin('reconcile') ?? <HugeiconsIcon icon={Refresh} aria-hidden="true" />}
                读取 Agent 状态
              </Button>
            }
          >
            <div className="flex items-center gap-2">
              <StatusDot status={state.status} className="size-2" />
              <span className="text-16 font-medium">{statusOf(state.status).label}</span>
              <Pill tone={state.license_active ? 'amber' : 'neutral'}>{state.license_active ? 'WARP+' : 'WARP'}</Pill>
            </div>
            <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-control bg-line-subtle shadow-[inset_0_0_0_1px_var(--line-subtle)] sm:grid-cols-3">
              <Field label="设备 ID" value={state.device_id} mono copy={state.device_id} />
              <Field label="IPv4" value={state.addr_v4} mono />
              <Field label="IPv6" value={state.addr_v6} mono />
            </dl>
            {running && (
              <Notice tone="info">
                正在{actionLabel[running.action] ?? running.action}（{statusOf(running.status).label}），Agent
                完成后自动刷新。
              </Notice>
            )}
          </Card>

          <Card title="配置流程" description="账户操作与出站草稿分开进行；出站只有在手动发布后才会生效。">
            <ol className="flex flex-col">
              <Step
                index={1}
                done={registered}
                title="注册 WARP 账户"
                description={
                  registered
                    ? '账户已注册。需要更换设备或密钥时可刷新配置。'
                    : '在 Agent 上注册 Cloudflare WARP 账户，注册即表示接受其服务条款。'
                }
                action={
                  registered ? (
                    <Button size="sm" variant="outline" disabled={locked} onClick={() => void run('refresh')}>
                      {spin('refresh')}
                      刷新配置并生成草稿
                    </Button>
                  ) : (
                    <ConfirmPopover
                      align="end"
                      variant="warning"
                      title="注册 Cloudflare WARP？"
                      description="注册表示接受 Cloudflare WARP 服务条款。成功后生成 warp-v4 / warp-v6 草稿，手动发布后生效。"
                      confirmText="接受并注册"
                      onConfirm={() => run('register')}
                      trigger={
                        <Button size="sm" variant="primary" disabled={locked}>
                          注册并生成草稿
                        </Button>
                      }
                    />
                  )
                }
              />
              <Step
                index={2}
                done={outbounds.length > 0}
                title="生成出站草稿"
                description={
                  outbounds.length ? (
                    <span className="flex flex-wrap items-center gap-1">
                      当前配置已包含
                      {outbounds.map((o) => (
                        <Pill key={o.tag} mono tone="violet">
                          {o.tag}
                        </Pill>
                      ))}
                    </span>
                  ) : (
                    '把账户密钥写入 warp-v4 / warp-v6 出站，暂存到当前浏览器草稿。'
                  )
                }
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked || !registered}
                    onClick={() => void run('draft')}
                  >
                    {spin('draft')}
                    {outbounds.length ? '重新生成' : '生成出站草稿'}
                  </Button>
                }
              />
              <Step
                index={3}
                done={false}
                last
                title="检查并发布"
                description="在配置预览中检查差异后手动发布；之后可在路由规则中把流量指向 warp-v4 / warp-v6。"
                action={
                  <ButtonLink size="sm" variant="ghost" to={serverSectionHref(clientId, 'config')} onClick={onClose}>
                    前往配置预览
                    <HugeiconsIcon icon={ArrowRight} aria-hidden="true" />
                  </ButtonLink>
                }
              />
            </ol>
          </Card>

          {registered && (
            <Card
              title="WARP+ 许可证"
              description={
                state.license_active
                  ? '已启用 WARP+。提交新许可证会替换当前许可证。'
                  : '填写 WARP+ 许可证以升级账户；已保存的凭据不会回显。'
              }
            >
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (license.trim()) void run('license');
                }}
              >
                <TextInput
                  mono
                  type="password"
                  autoComplete="new-password"
                  value={license}
                  maxLength={512}
                  onChange={(event) => setLicense(event.target.value)}
                  placeholder="xxxxxxxx-xxxxxxxx-xxxxxxxx"
                  aria-label="WARP+ 许可证"
                  className="min-w-0 flex-1"
                />
                <Button type="submit" size="sm" variant="outline" disabled={locked || !license.trim()}>
                  {spin('license')}
                  设置许可证
                </Button>
              </form>
            </Card>
          )}

          <Card title="执行记录" description="账户操作与草稿结果分别记录；结果不明时可核对回执，不会自动重试。">
            {!state.operations.length ? (
              <EmptyState size="sm" icon={Clock} description="暂无操作记录" />
            ) : (
              <ol className="flex flex-col [&>li+li]:border-t [&>li+li]:border-line-subtle">
                {state.operations.map((operation) => (
                  <li key={operation.id} className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0">
                    <StatusDot status={operation.status} className="mt-1.5" />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-baseline gap-x-2 text-13">
                        <span className="font-medium">{actionLabel[operation.action] ?? operation.action}</span>
                        <span className="text-12 text-fg-3">{statusOf(operation.status).label}</span>
                        <span
                          className="ml-auto text-11 text-fg-3 tabular-nums"
                          title={formatDateTime(operation.updated_at)}
                        >
                          {relativeTime(operation.updated_at)}
                        </span>
                      </p>
                      {operationText(operation) && (
                        <p className={cn('mt-0.5 text-12', operation.result.error ? 'text-rose' : 'text-fg-3')}>
                          {operationText(operation)}
                        </p>
                      )}
                      {(operation.status === 'failed' || operation.status === 'unknown') && (
                        <Button
                          size="xs"
                          variant="outline"
                          className="mt-1.5"
                          disabled={Boolean(busy)}
                          onClick={() => void run('reconcile', operation.id)}
                        >
                          核对回执
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          {registered && (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-card px-4 py-3 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_30%,transparent)]">
              <div className="min-w-0">
                <h3 className="text-13 font-medium text-rose">注销账户</h3>
                <p className="mt-0.5 text-12 text-fg-3">请先移除 WARP 出站及其路由引用并发布，再注销。</p>
              </div>
              <ConfirmPopover
                variant="destructive"
                title="注销 WARP 账户？"
                description="注销成功后删除 Agent 本地账户凭据，历史配置不会自动发布。"
                confirmText="注销账户"
                onConfirm={() => run('unregister')}
                trigger={
                  <Button size="sm" variant="outline" className="text-rose" disabled={locked}>
                    注销
                  </Button>
                }
              />
            </section>
          )}
        </>
      )}
    </ViewSheet>
  );
}

/** 出站页顶部的 WARP 卡片：账户状态、地址与出站是否已生成，点击打开管理抽屉。 */
export function WarpPanel({ clientId }: { clientId: string }) {
  const [open, setOpen] = useState(false);
  const { query, state, outbounds } = useWarp(clientId, open);
  const status = state?.status ?? 'unregistered';
  const pending = Boolean(state?.operations.some((o) => busyStatuses.includes(o.status)));
  const addresses = [state?.addr_v4, state?.addr_v6].filter(Boolean).join(' · ');
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card bg-raised px-4 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-amber/10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_25%,transparent)]">
          <HugeiconsIcon icon={Cloud} className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-13 font-medium">
            Cloudflare WARP
            {query.isPending ? (
              <span className="text-12 font-normal text-fg-3">读取中…</span>
            ) : query.isError ? (
              <span className="text-12 font-normal text-rose">状态读取失败</span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-12 font-normal text-fg-2">
                <StatusDot status={pending ? 'running' : status} />
                {pending ? '操作执行中' : statusOf(status).label}
              </span>
            )}
            {state?.license_active && <Pill tone="amber">WARP+</Pill>}
          </p>
          <p className="mt-0.5 truncate text-12 text-fg-3">
            {status === 'registered'
              ? addresses || '已注册，等待 Agent 上报地址'
              : '注册后生成 IPv4 / IPv6 优先的 WireGuard 出站，保存后手动发布。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {outbounds.length > 0
            ? outbounds.map((o) => (
                <Pill key={o.tag} mono tone="violet">
                  {o.tag}
                </Pill>
              ))
            : status === 'registered' && <span className="text-12 text-fg-3">尚未生成出站</span>}
          <Button size="sm" variant={status === 'registered' ? 'outline' : 'primary'} onClick={() => setOpen(true)}>
            {status === 'registered' ? '管理 WARP' : '设置 WARP'}
          </Button>
        </div>
      </div>
      {open && (
        <WarpSheet
          clientId={clientId}
          state={state}
          outbounds={outbounds}
          loading={query.isPending}
          error={query.error}
          onRetry={() => void query.refetch()}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
