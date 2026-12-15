import {
  BrowserIcon as Browser,
  CloudUploadIcon as CloudUpload,
  Image01Icon as ImageIcon,
  LibraryIcon as Library,
  PlayIcon as Play,
  PlusIcon as Plus,
  RefreshCwIcon as RefreshCw,
  Search01Icon as Search,
  StopIcon as Stop,
  TrashIcon as Trash,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  type ClientFakeSite,
  type FakeSite,
  type FakeSiteAccess,
  getClientFakeSiteApi,
  operateFakeSiteApi,
} from '@/apis/fake-sites';
import { getTaskApi } from '@/apis/infrastructure';
import { Pill, type PillTone } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { RadioDot } from '@/components/form/controls';
import { NumberInput, TextInput } from '@/components/form/fields';
import { IconWell } from '@/components/panels/settings';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { SegmentFilter } from '@/components/ui/segmented';
import type { Tint } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { headerBadgeClass } from '@/pages/clients/agent/agent-update';
import { WebsiteHttpsFields } from '@/pages/clients/detail/operations/fake-site-https';
import type { Client } from '@/services/clients/model';
import { fakeSiteCoverUrl } from '@/services/fake-sites/model';
import { fakeSitesOptions } from '@/services/fake-sites/queries';
import { queryKeys } from '@/services/query-keys';
import { formatDate } from '@/utils/format';

const categoryTints: Tint[] = ['teal', 'sky', 'violet', 'amber', 'rose', 'lime'];
function CategoryBadge({ category, className }: { category: string; className?: string }) {
  let hash = 0;
  for (const char of category) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) | 0;
  const tint = categoryTints[Math.abs(hash) % categoryTints.length];
  return (
    <span
      style={
        {
          '--site-tint': `var(--data-${tint})`,
        } as CSSProperties
      }
      className={cn(
        'inline-flex h-5 max-w-full min-w-0 items-center gap-1.5 rounded-pill bg-[color-mix(in_oklab,var(--site-tint)_12%,transparent)] px-2 text-11 font-medium text-fg-2',
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--site-tint)]" />
      <span className="truncate">{category}</span>
    </span>
  );
}

/** 网站操作结果与客户端实时状态分别展示。 */
const operationStates: Record<
  string,
  {
    label: string;
    tone: PillTone;
  }
> = {
  pending: {
    label: '等待执行',
    tone: 'sky',
  },
  running: {
    label: '执行中',
    tone: 'sky',
  },
  unknown: {
    label: '结果未确认',
    tone: 'amber',
  },
  confirmed: {
    label: '已确认',
    tone: 'neutral',
  },
  failed: {
    label: '执行失败',
    tone: 'rose',
  },
  none: {
    label: '尚未发布',
    tone: 'neutral',
  },
};

/** 客户端上报的实际运行状态；状态刷新失败或未确认时保持未知。 */
function runtimeOf(
  row: ClientFakeSite,
  stale: boolean,
): {
  label: string;
  tone: 'teal' | 'muted' | 'unknown';
} {
  if (stale || row.live.status !== 'confirmed')
    return {
      label: '状态未知',
      tone: 'unknown',
    };
  if (row.live.running)
    return {
      label: '运行中',
      tone: 'teal',
    };
  if (!row.live.digest)
    return {
      label: '未部署',
      tone: 'muted',
    };
  if (row.live.enabled)
    return {
      label: '未运行',
      tone: 'unknown',
    };
  return {
    label: '已停止',
    tone: 'muted',
  };
}
function RuntimeStatus({ runtime }: { runtime: ReturnType<typeof runtimeOf> }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-12 text-fg-2">
      <span
        aria-hidden
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          runtime.tone === 'teal' && 'bg-teal shadow-[0_0_0_3px_color-mix(in_oklab,var(--data-teal)_22%,transparent)]',
          runtime.tone === 'muted' && 'bg-fg-4',
          runtime.tone === 'unknown' && 'bg-amber',
        )}
      />
      {runtime.label}
    </span>
  );
}

/** 网站库中的可选网站：可搜索的单选列表。 */
function SitePicker({
  sites,
  value,
  deployed,
  disabled,
  onChange,
}: {
  sites: FakeSite[];
  value: string;
  deployed: string | null;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = sites.filter((site) => !needle || `${site.name} ${site.category}`.toLowerCase().includes(needle));
  return (
    <div className="overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]">
      {sites.length > 5 && (
        <div className="flex h-9 items-center gap-2 px-3 shadow-[inset_0_-1px_0_var(--line-subtle)]">
          <HugeiconsIcon icon={Search} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索名称或类型"
            aria-label="搜索网站"
            className="h-full min-w-0 flex-1 bg-transparent text-13 text-fg outline-none placeholder:text-fg-4"
          />
          <span className="text-11 text-fg-4 tnum">
            {shown.length} / {sites.length}
          </span>
        </div>
      )}
      <div
        role="radiogroup"
        aria-label="选择部署网站"
        className="max-h-72 divide-y divide-line-subtle overflow-y-auto overscroll-contain"
      >
        {shown.length ? (
          shown.map((site) => {
            const on = value === site.id;
            return (
              // biome-ignore lint/a11y/useSemanticElements: 带封面的整行单选，沿用 button + role=radio 的 ARIA 模式
              <button
                key={site.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={disabled}
                onClick={() => onChange(site.id)}
                className={cn(
                  'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors outline-none focus-visible:bg-hover disabled:opacity-60',
                  on ? 'bg-accent-soft/50' : 'hover:bg-hover',
                )}
              >
                <RadioDot on={on} />
                <CoverImage
                  src={site.has_cover ? fakeSiteCoverUrl(site.id, site.revision) : undefined}
                  compact
                  className="pointer-events-none aspect-[16/10] w-14 shrink-0 rounded-[5px] shadow-[0_0_0_1px_var(--line-subtle)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-13 font-medium text-fg">{site.name}</span>
                    {deployed === site.id && <Pill tone="teal">当前</Pill>}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-11 text-fg-4">
                    {site.description || site.dir}
                  </span>
                </span>
                {site.category && <CategoryBadge category={site.category} className="max-w-[30%] max-sm:hidden" />}
              </button>
            );
          })
        ) : (
          <p className="px-3 py-6 text-center text-12 text-fg-3">没有匹配「{query.trim()}」的网站。</p>
        )}
      </div>
    </div>
  );
}
function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-raised px-3.5 py-2.5">
      <dt className="text-11 text-fg-3">{label}</dt>
      <dd className="min-w-0 text-12 break-words text-fg-2">{children}</dd>
    </div>
  );
}

/** 已配置网站的状态卡：封面、运行与下发状态，访问信息，启停、核对与移除。 */
function SiteOverview({
  row,
  site,
  pendingSite,
  stale,
  blocked,
  onRun,
}: {
  row: ClientFakeSite;
  site: FakeSite | undefined;
  pendingSite: FakeSite | undefined;
  stale: boolean;
  blocked: boolean;
  onRun: (action: 'start' | 'stop' | 'remove') => Promise<unknown>;
}) {
  const shown = pendingSite ?? site;
  const runtime = runtimeOf(row, stale);
  const operation = row.syncing
    ? {
        label: '同步中',
        tone: 'sky' as PillTone,
      }
    : (operationStates[row.status] ?? {
        label: row.status,
        tone: 'neutral' as PillTone,
      });
  const switching = row.pending_site_id && row.pending_site_id !== row.site_id;
  const missingOnAgent = !stale && row.status === 'confirmed' && row.live.status === 'confirmed' && !row.live.digest;
  const listenerDown =
    !stale &&
    row.live.status === 'confirmed' &&
    Boolean(row.live.digest) &&
    Boolean(row.live.enabled) &&
    !row.live.running;
  const { applied_access: applied, desired_access: desired, certificate_installation: installation } = row;
  // 启动需要客户端已确认部署了网站文件；不可用时说明原因。
  const startHint = blocked
    ? '有未完成的操作，请等待操作完成'
    : stale || row.live.status !== 'confirmed'
      ? '运行状态未确认，暂不能启动'
      : !row.live.digest
        ? '网站尚未部署，请先发布'
        : null;
  return (
    <article className="flex shrink-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <div className="flex min-w-0 items-center gap-3.5 p-3.5">
        {shown ? (
          <CoverImage
            src={shown.has_cover ? fakeSiteCoverUrl(shown.id, shown.revision) : undefined}
            compact
            className="aspect-[16/10] w-28 shrink-0 rounded-control shadow-[0_0_0_1px_var(--line-subtle)]"
          />
        ) : (
          <span className="flex aspect-[16/10] w-28 shrink-0 items-center justify-center rounded-control bg-inset text-fg-4">
            <HugeiconsIcon icon={Browser} className="size-5" strokeWidth={1.5} aria-hidden />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex min-w-0 items-center gap-2">
            <span className="truncate text-14 font-medium text-fg">
              {pendingSite?.name ?? row.result.site_name ?? site?.name ?? '已部署网站'}
            </span>
            {shown?.category && <CategoryBadge category={shown.category} className="max-w-[45%]" />}
          </p>
          <p className="truncate text-12 text-fg-3">
            {switching
              ? `待生效：${site?.name ?? row.result.site_name ?? '无'} → ${pendingSite?.name ?? '未知网站'}`
              : row.result.applied_digest
                ? `sha256:${row.result.applied_digest}`
                : '尚无已确认的部署摘要'}
          </p>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2">
            <RuntimeStatus runtime={runtime} />
            <Pill tone={operation.tone}>{operation.label}</Pill>
            {row.result.error_code && (
              <span className="truncate font-mono text-11 text-rose" title={row.result.error_code}>
                {row.result.error_code}
              </span>
            )}
          </div>
        </div>
      </div>
      <dl className="grid gap-px border-y border-line-subtle bg-line-subtle sm:grid-cols-2">
        <InfoRow label={applied.https ? 'HTTPS 监听' : 'HTTP 监听'}>
          <span className="font-mono">
            {applied.https
              ? `${applied.https_address ?? row.address}:${applied.https_port ?? row.port}`
              : `${row.address}:${row.port}`}
          </span>
        </InfoRow>
        <InfoRow label={applied.https ? '访问域名' : '协议'}>
          {applied.https ? (
            <>
              {applied.domain}
              {applied.https_port === 443 ? '' : `:${applied.https_port}`}
              {' · '}
              {stale || row.live.status !== 'confirmed' ? '状态未知' : row.live.https_running ? '监听已确认' : '未运行'}
            </>
          ) : (
            'HTTP'
          )}
        </InfoRow>
        {applied.https && (
          <InfoRow label="证书">
            {applied.certificate_name} · 到期 {applied.expires_at ? formatDate(applied.expires_at) : '未知'}
            {applied.untrusted ? ' · 浏览器可能不信任' : ''}
            {desired.https && desired.version_id !== applied.version_id && (
              <span className="text-amber"> · 证书版本待应用</span>
            )}
          </InfoRow>
        )}
        {!applied.https && desired.https && desired.version_id !== applied.version_id && (
          <InfoRow label="证书">
            <span className="text-amber">证书版本待应用</span>
          </InfoRow>
        )}
        {installation && (
          <InfoRow label="证书安装">
            {installation.file_status === 'success'
              ? '已安装'
              : installation.status === 'pending'
                ? '等待安装'
                : installation.status === 'failed'
                  ? '安装失败'
                  : '待核对'}
          </InfoRow>
        )}
      </dl>
      {missingOnAgent && (
        <div className="border-b border-line-subtle bg-inset/30 px-3.5 py-2 text-12 text-amber">
          客户端未检测到已部署站点文件（可能已重装或清理状态目录），可点击「编辑网站」重新发布或移除记录。
        </div>
      )}
      {listenerDown && (
        <div className="border-b border-line-subtle bg-inset/30 px-3.5 py-2 text-12 text-amber">
          网站已启用但当前未监听，请检查端口占用、证书有效期或尝试重新启动。
        </div>
      )}
      <footer className="flex flex-wrap items-center gap-1.5 bg-inset/40 px-3.5 py-2">
        {row.live.running ? (
          <Button
            variant="outline"
            size="xs"
            disabled={blocked || stale}
            onClick={() => void onRun('stop').catch(() => undefined)}
          >
            <HugeiconsIcon icon={Stop} data-icon="inline-start" aria-hidden />
            停止
          </Button>
        ) : (
          <Button
            variant="outline"
            size="xs"
            title={startHint ?? undefined}
            disabled={Boolean(startHint)}
            onClick={() => void onRun('start').catch(() => undefined)}
          >
            <HugeiconsIcon icon={Play} data-icon="inline-start" aria-hidden />
            启动
          </Button>
        )}
        <span className="flex-1" />
        <ConfirmPopover
          title="移除此网站？"
          description="停止并移除此实例，确认成功后释放名额。"
          confirmText="移除"
          variant="destructive"
          trigger={
            <Button variant="ghost" size="xs" disabled={blocked} className="text-fg-3 hover:bg-rose/10 hover:text-rose">
              <HugeiconsIcon icon={Trash} data-icon="inline-start" aria-hidden />
              移除
            </Button>
          }
          onConfirm={() => onRun('remove')}
        />
      </footer>
    </article>
  );
}
const badgeDot = {
  teal: 'bg-teal',
  muted: 'bg-fg-4',
  unknown: 'bg-amber',
  none: 'border border-dashed border-fg-3',
  error: 'bg-rose',
  busy: 'bg-sky animate-pulse motion-reduce:animate-none',
};

/** 标题区的伪装网站状态按钮：显示运行与下发状态，点击打开管理弹窗（状态、启停、编辑部署）。 */
export function FakeSiteBadge({ server }: { server: Client }) {
  const cache = useQueryClient();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState<{
    clientId: string;
    taskId: string;
    action: Parameters<typeof operateFakeSiteApi>[1]['action'];
  } | null>(null);
  const confirmUntilRef = useRef(0);
  const lastActionRef = useRef<Parameters<typeof operateFakeSiteApi>[1]['action'] | null>(null);
  const settledTaskRef = useRef<string | null>(null);
  const taskId = operation?.clientId === server.id ? operation.taskId : null;
  const task = useQuery({
    queryKey: queryKeys.tasks.detail(taskId),
    queryFn: ({ signal }) => getTaskApi(taskId as string, signal),
    enabled: Boolean(taskId),
    refetchInterval: (q) => (q.state.data && !['pending', 'running'].includes(q.state.data.status) ? false : 1500),
    refetchIntervalInBackground: false,
  });
  const taskRunning = Boolean(
    taskId && !task.error && (!task.data || ['pending', 'running'].includes(task.data.status)),
  );
  const sites = useQuery({
    ...fakeSitesOptions,
    enabled: open,
  });
  // 操作进行中及刚结束的短确认窗口内轮询跟随实时状态；弹窗打开时按 10 秒轻刷新。
  const state = useQuery({
    queryKey: queryKeys.clients.fakeSite(server.id),
    queryFn: ({ signal }) => getClientFakeSiteApi(server.id, signal),
    refetchInterval: (query) => {
      if (!server.online) return false;
      const current = query.state.data?.site;
      if (query.state.error) return 30_000;
      const active = Boolean(
        taskRunning || (current && (current.syncing || current.status === 'pending' || current.status === 'running')),
      );
      if (active) return 1500;
      if (confirmUntilRef.current > Date.now()) {
        const expectedRunning =
          lastActionRef.current === 'start' || lastActionRef.current === 'deploy'
            ? true
            : lastActionRef.current === 'stop'
              ? false
              : null;
        const settled =
          lastActionRef.current === 'remove'
            ? !current
            : Boolean(
                current &&
                current.live.status === 'confirmed' &&
                (expectedRunning === null || current.live.running === expectedRunning),
              );
        if (!settled) return 1500;
        confirmUntilRef.current = 0;
      }
      if (open && current && (current.live.status !== 'confirmed' || (current.live.enabled && !current.live.running)))
        return 5000;
      return open ? 10_000 : current ? 30_000 : false;
    },
    refetchIntervalInBackground: false,
  });
  const [instance, setInstance] = useState<ClientFakeSite>();
  const [site, setSite] = useState('');
  const [address, setAddress] = useState('127.0.0.1');
  const [port, setPort] = useState<number | null>(20667);
  const [access, setAccess] = useState<FakeSiteAccess>({});
  const [formError, setFormError] = useState<string | null>(null);
  const mutation = useMutation({
    meta: {
      inlineError: true,
    },
    mutationFn: async (data: Parameters<typeof operateFakeSiteApi>[1]) => {
      const res = await operateFakeSiteApi(server.id, data);
      return { taskId: res.task_id, message: '请求已受理，正在等待客户端确认…' };
    },
    onSuccess: (res, data) => {
      lastActionRef.current = data.action;
      confirmUntilRef.current = Date.now() + 12_000;
      settledTaskRef.current = null;
      setOperation({ clientId: server.id, taskId: res.taskId, action: data.action });
    },
    onSettled: async (_, error, data) => {
      if (!error && (data.action === 'deploy' || data.action === 'configure')) setEditing(false);
      await Promise.all([
        cache.invalidateQueries({
          queryKey: queryKeys.clients.fakeSite(server.id),
        }),
        cache.invalidateQueries({
          queryKey: queryKeys.tasks.inbox,
        }),
      ]);
    },
  });
  const resetMutation = mutation.reset;
  const taskStatus = task.data?.status;
  useEffect(() => {
    if (!taskId || !taskStatus || ['pending', 'running'].includes(taskStatus)) return;
    if (settledTaskRef.current === taskId) return;
    settledTaskRef.current = taskId;
    confirmUntilRef.current = Date.now() + 8_000;
    resetMutation();
    void cache.invalidateQueries({ queryKey: queryKeys.clients.fakeSite(server.id) });
    void cache.invalidateQueries({ queryKey: queryKeys.tasks.inbox });
  }, [taskId, taskStatus, cache, server.id, resetMutation]);
  const prevOnlineRef = useRef(server.online);
  useEffect(() => {
    if (prevOnlineRef.current !== server.online) {
      prevOnlineRef.current = server.online;
      void cache.invalidateQueries({ queryKey: queryKeys.clients.fakeSite(server.id) });
    }
  }, [server.online, cache, server.id]);
  const row = state.data?.site ?? null;
  const library = sites.data ?? [];
  const blocked =
    mutation.isPending || taskRunning || Boolean(row && (row.syncing || ['pending', 'running'].includes(row.status)));
  const full = Boolean(row);
  const find = (id: string | null) => library.find((item) => item.id === id);
  const openManager = () => {
    mutation.reset();
    setFormError(null);
    setEditing(false);
    setOpen(true);
    void state.refetch();
  };
  const close = () => {
    if (!mutation.isPending) setOpen(false);
  };
  const edit = (target?: ClientFakeSite) => {
    mutation.reset();
    setFormError(null);
    setInstance(target);
    setSite(target?.site_id ?? '');
    setAccess(target?.desired_access ?? {});
    // HTTPS 配置的 address/port 是 HTTPS 监听，切回 HTTP 时不能沿用公网端口。
    const httpsConfigured = Boolean(target?.desired_access.https);
    setAddress(httpsConfigured ? '127.0.0.1' : (target?.desired_access.address ?? target?.address ?? '127.0.0.1'));
    setPort(httpsConfigured ? 20667 : (target?.desired_access.port ?? target?.port ?? 20667));
    setEditing(true);
  };
  const run = (action: 'start' | 'stop' | 'remove') =>
    mutation.mutateAsync({
      action,
      expected_updated_at: row?.updated_at,
    });
  const httpsAddress = (access.https_address ?? '0.0.0.0').trim();
  const httpsPort = access.https_port === undefined ? 443 : access.https_port;
  const listenAddress = access.https ? httpsAddress : address.trim();
  const listenPort = access.https ? httpsPort : port;
  const valid =
    Boolean((site || instance) && listenAddress) &&
    listenPort !== null &&
    Number.isInteger(listenPort) &&
    listenPort >= 1 &&
    listenPort <= 65535;
  const chosen = find(site || null);
  const error = formError ?? (editing && mutation.isError ? mutation.error.message : null);
  const stale = state.isError || !server.online;
  const runtime = row ? runtimeOf(row, stale) : null;
  const badge: {
    label: string;
    dot: keyof typeof badgeDot;
    note?: string;
    noteClass?: string;
  } = !state.data
    ? state.isPending
      ? {
          label: '加载中',
          dot: 'none',
        }
      : {
          label: '加载失败',
          dot: 'error',
        }
    : !runtime
      ? {
          label: '未配置',
          dot: 'none',
        }
      : !server.online
        ? {
            label: server.enabled ? '离线' : '已停用',
            dot: 'error',
          }
        : {
            label: runtime.label,
            dot: runtime.tone,
            ...(taskRunning || row?.syncing || row?.status === 'pending' || row?.status === 'running'
              ? {
                  note: '操作中',
                  noteClass: 'text-sky',
                  dot: 'busy' as const,
                }
              : row?.status === 'unknown'
                ? {
                    note: '待核对',
                    noteClass: 'text-amber',
                    dot: 'unknown' as const,
                  }
                : row?.status === 'failed'
                  ? {
                      note: '执行失败',
                      noteClass: 'text-rose',
                      dot: 'error' as const,
                    }
                  : {}),
          };
  const submit = (forceDeploy = false) => {
    if (mutation.isPending) return;
    if (blocked) return setFormError('该客户端有未完成的操作，请等待完成后再发布。');
    const missingOnAgent = Boolean(instance && instance.live.status === 'confirmed' && !instance.live.digest);
    const action =
      instance && (instance.site_id ?? '') === site && !forceDeploy && !missingOnAgent ? 'configure' : 'deploy';
    if (action === 'deploy' && !chosen) return setFormError('请选择当前仓库中的网站。');
    if (!valid) return setFormError('请填写有效的监听 IP 与 1–65535 的端口。');
    setFormError(null);
    if (access.https && (!access.domain?.trim() || !access.certificate_id))
      return setFormError('请填写域名并选择有效证书。');
    mutation.mutate({
      action,
      site_id: site || undefined,
      // 只提交所选协议的监听；未选协议用默认值，避免隐藏字段的旧输入阻塞校验。
      address: access.https ? '127.0.0.1' : address.trim(),
      port: access.https ? 20667 : Number(port),
      https: Boolean(access.https),
      domain: access.domain?.trim() || '',
      https_address: access.https ? httpsAddress : '0.0.0.0',
      https_port: access.https ? Number(httpsPort) : 443,
      certificate_id: access.certificate_id || null,
      auto_update: Boolean(access.auto_update),
      expected_updated_at: instance?.updated_at,
    });
  };
  return (
    <>
      <button type="button" className={headerBadgeClass} onClick={openManager} title="管理伪装网站">
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', badgeDot[badge.dot])} />
        <span className="text-fg-3">伪装网站</span>
        <span className={badge.dot === 'error' ? 'text-rose' : runtime?.tone === 'teal' ? 'text-fg-2' : 'text-fg-3'}>
          {badge.label}
        </span>
        {badge.note && <span className={badge.noteClass}>· {badge.note}</span>}
      </button>
      <Dialog
        open={open}
        onClose={close}
        width={640}
        icon={<IconWell icon={Browser} />}
        title={editing ? (instance ? '编辑网站' : '配置网站') : '伪装网站'}
        description={
          editing
            ? `部署到 ${server.name}；新网站启动，已停止的网站保持停止，以客户端确认结果为准。`
            : `${server.name} 固定配置一个网站，可更换模板和访问配置。`
        }
        bodyClassName={cn('flex flex-col pt-1 pb-5', editing ? 'gap-5' : 'gap-3')}
        onKeyDown={(event) => {
          if (!editing || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return false;
          submit();
          return true;
        }}
        footer={
          editing ? (
            <>
              <p className="min-w-0 flex-1 truncate text-12" aria-live="polite">
                {error ? (
                  <span className="text-rose">{error}</span>
                ) : (
                  <span className="text-fg-3">
                    {chosen
                      ? `${chosen.name} · ${access.https ? 'HTTPS' : 'HTTP'} ${listenAddress || '-'}:${listenPort == null || Number.isNaN(listenPort) ? '-' : listenPort}`
                      : (instance?.result.site_name ?? '尚未选择网站')}
                  </span>
                )}
              </p>
              <Button variant="ghost" disabled={mutation.isPending} onClick={() => setEditing(false)}>
                返回
              </Button>
              {chosen && instance?.site_id === site && (
                <Button variant="outline" disabled={mutation.isPending || blocked} onClick={() => submit(true)}>
                  重新部署内容
                </Button>
              )}
              <Button variant="primary" disabled={mutation.isPending || blocked || !valid} onClick={() => submit()}>
                {mutation.isPending ? '提交中…' : '应用'}
              </Button>
            </>
          ) : (
            <>
              <ButtonLink to="/system/settings#fake-sites" variant="ghost">
                <HugeiconsIcon icon={Library} data-icon="inline-start" aria-hidden />
                伪装站点同步
              </ButtonLink>
              <span className="flex-1" />
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="刷新状态"
                title="刷新状态"
                disabled={state.isFetching}
                onClick={() => void state.refetch()}
              >
                <HugeiconsIcon icon={RefreshCw} className={cn(state.isFetching && 'animate-spin')} aria-hidden />
              </Button>
              <Button
                variant="primary"
                disabled={blocked || !state.data || !sites.data || (!full && !library.length)}
                onClick={() => edit(row ?? undefined)}
              >
                <HugeiconsIcon icon={full ? CloudUpload : Plus} data-icon="inline-start" aria-hidden />
                {full ? '编辑网站' : '配置网站'}
              </Button>
            </>
          )
        }
      >
        {!editing ? (
          state.isPending || sites.isPending ? (
            <LoadingBlock label="正在加载伪装网站…" />
          ) : !state.data || !sites.data ? (
            <EmptyState
              tone="danger"
              icon={Browser}
              title="伪装网站加载失败"
              description={(state.error ?? sites.error)?.message}
              action={
                <Button
                  onClick={() => {
                    void state.refetch();
                    void sites.refetch();
                  }}
                >
                  重试
                </Button>
              }
            />
          ) : (
            <>
              {blocked && <Notice tone="info">正在处理客户端操作，请稍候。</Notice>}
              {mutation.isError && <Notice tone="error">{mutation.error.message}</Notice>}
              {state.isError && <Notice tone="error">状态刷新失败，运行状态暂按未知处理，请重试。</Notice>}
              {mutation.isSuccess && (
                <p role="status" className="text-12 text-fg-3">
                  {mutation.data.message}
                </p>
              )}
              {row ? (
                <SiteOverview
                  row={row}
                  site={find(row.site_id)}
                  pendingSite={find(row.pending_site_id)}
                  stale={stale}
                  blocked={blocked}
                  onRun={run}
                />
              ) : (
                <EmptyState
                  icon={Browser}
                  title="尚未发布网站"
                  description={
                    library.length
                      ? '从网站库选择网站并设置监听地址，发布成功后自动启动。'
                      : '请先在系统设置中同步内置伪装站点仓库。'
                  }
                  action={
                    library.length ? undefined : (
                      <ButtonLink to="/system/settings#fake-sites" variant="outline">
                        前往同步站点
                      </ButtonLink>
                    )
                  }
                />
              )}
            </>
          )
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-13 font-medium text-fg">
                  网站<span className="ml-0.5 text-rose">*</span>
                </h3>
                <ButtonLink to="/system/settings#fake-sites" variant="ghost" size="xs" className="-my-1">
                  <HugeiconsIcon icon={Library} data-icon="inline-start" aria-hidden />
                  伪装站点同步
                </ButtonLink>
              </div>
              {library.length ? (
                <SitePicker
                  sites={library}
                  value={site}
                  deployed={instance?.site_id ?? null}
                  disabled={blocked}
                  onChange={(id) => {
                    setSite(id);
                    setFormError(null);
                  }}
                />
              ) : (
                <EmptyState
                  icon={Browser}
                  size="sm"
                  title="网站库为空"
                  description="请先在系统设置中同步内置伪装站点仓库。"
                  action={
                    <ButtonLink to="/system/settings#fake-sites" variant="outline" size="sm">
                      前往同步站点
                    </ButtonLink>
                  }
                />
              )}
              {instance && <p className="text-12 text-fg-3">同一站点仅更新访问设置；重新部署才会应用仓库内容。</p>}
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-13 font-medium text-fg">访问协议</h3>
                <SegmentFilter
                  label="访问协议"
                  disabled={blocked}
                  value={access.https ? 'https' : 'http'}
                  onChange={(protocol) => {
                    setAccess((current) => ({
                      ...current,
                      https: protocol === 'https',
                    }));
                    setFormError(null);
                  }}
                  options={[
                    {
                      value: 'http',
                      label: 'HTTP',
                    },
                    {
                      value: 'https',
                      label: 'HTTPS',
                    },
                  ]}
                />
              </div>
            </section>

            {access.https ? (
              <WebsiteHttpsFields
                value={access}
                onChange={(next) => {
                  setAccess(next);
                  setFormError(null);
                }}
                disabled={blocked}
                enabled={open && editing}
              />
            ) : (
              <section className="flex flex-col gap-2">
                <label htmlFor={`${formId}-address`} className="text-13 font-medium text-fg">
                  HTTP 监听地址<span className="ml-0.5 text-rose">*</span>
                </label>
                <div className="flex items-center gap-2">
                  <TextInput
                    id={`${formId}-address`}
                    mono
                    value={address}
                    disabled={blocked}
                    placeholder="127.0.0.1"
                    className="min-w-0 flex-1"
                    onChange={(event) => {
                      setAddress(event.target.value);
                      setFormError(null);
                    }}
                  />
                  <span aria-hidden className="font-mono text-13 text-fg-3">
                    :
                  </span>
                  <NumberInput
                    id={`${formId}-port`}
                    aria-label="监听端口"
                    value={port}
                    disabled={blocked}
                    className="w-28"
                    onChange={(next) => {
                      setPort(next);
                      setFormError(null);
                    }}
                  />
                </div>
                <p className="text-12 text-fg-3">127.0.0.1 仅客户端本机可访问；请避免与其他服务的监听端口冲突。</p>
              </section>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}

/**
 * 装饰性封面图：铺满容器；未设置封面或加载失败时显示占位图标（`compact` 时不带文字），不留空白框。
 */
function CoverImage({ src, compact, className }: { src?: string; compact?: boolean; className?: string }) {
  const [failed, setFailed] = useState<string>();
  return (
    <div className={cn('relative overflow-hidden bg-inset', className)}>
      {!src || failed === src ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-12 text-fg-3">
          <HugeiconsIcon
            icon={ImageIcon}
            className={compact ? 'size-4' : 'size-5'}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {!compact && (src ? '封面无法加载' : '未设置封面')}
        </span>
      ) : (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(src)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </div>
  );
}
