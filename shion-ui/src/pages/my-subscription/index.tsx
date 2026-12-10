import {
  ArrowUpRight01Icon as ArrowUpRight,
  Calendar03Icon as Calendar,
  CheckmarkCircle02Icon as Check,
  CopyIcon as Copy,
  Download01Icon as Download,
  GridViewIcon as Grid,
  LeftToRightListBulletIcon as List,
  Refresh01Icon as Refresh,
  RssIcon as Rss,
  ServerStack01Icon as ServerStack,
  ShieldCheckIcon as ShieldCheck,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  exportMySubscriptionApi,
  getMySubscriptionApi,
  renewMySubscriptionLinkApi,
  resetMySubscriptionLinkApi,
} from '@/apis/my-subscription';
import { LoadingBlock, Spinner } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { tintClasses } from '@/constants/tint';
import { ManualCopyDialog, SubscriptionLinkPanel } from '@/features/subscription/links';
import { cn } from '@/lib/utils';
import {
  dateTime,
  type NodeRow,
  NodeUsageCard,
  NodeUsageRow,
  nodeRows,
  Panel,
  panelClass,
  periodStatus,
} from '@/pages/my-subscription/node-usage';
import type { ProxyPlan, UserPlan } from '@/services/plans/model';
import { queryKeys } from '@/services/query-keys';
import type { SubscriptionExport } from '@/services/subscription';
import { useAuthStore } from '@/stores/auth';
import { copyRaw } from '@/utils/clipboard';
import { downloadBlob } from '@/utils/download';
import { errorMessage } from '@/utils/errors';
import { formatGiB } from '@/utils/format';
import { displayName } from '@/utils/user';

export default function MySubscriptionPage() {
  const user = useAuthStore((s) => s.user);
  return <SubscriptionContent key={user?.id} />;
}

const icon = (glyph: typeof Copy, className?: string) => (
  <HugeiconsIcon icon={glyph} className={className} strokeWidth={1.75} aria-hidden="true" />
);

type Assignment = { plan: ProxyPlan; assignment: UserPlan };

const NODE_VIEWS = ['list', 'card'] as const;
type NodeView = (typeof NODE_VIEWS)[number];

function planStatus(data: Assignment | null) {
  return data ? periodStatus(data.assignment) : { label: '未分配套餐', active: false };
}

/* ------------------------------------------------------------------ 首屏 */

/** 当前套餐卡：左上光晕、载入时扫光一次、悬停轻微倾斜（`plan-card`）。 */
function PlanCard({
  loading,
  data,
  status,
}: {
  loading: boolean;
  data: Assignment | null;
  status: ReturnType<typeof planStatus>;
}) {
  return (
    <div className="plan-card flex flex-col gap-4 rounded-card bg-surface p-5 shadow-[0_0_0_1px_color-mix(in_oklab,var(--accent)_22%,transparent)]">
      <div className="flex items-center justify-between gap-3">
        <span className="mono-label text-fg-3">当前套餐</span>
        {!loading && (
          <Badge
            className={cn(
              'font-normal',
              status.active &&
                cn(
                  tintClasses.teal.text,
                  'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_30%,transparent)]',
                ),
            )}
          >
            {status.label}
          </Badge>
        )}
      </div>
      <div className="text-20 font-medium tracking-tight wrap-anywhere text-fg">
        {loading ? (
          <span className="inline-flex h-7 items-center">
            <Spinner size={18} className="text-fg-3" />
            <span className="sr-only">正在加载套餐</span>
          </span>
        ) : (
          (data?.plan.name ?? '还没有分配套餐')
        )}
      </div>
      <div className="flex flex-col gap-2 text-12 text-fg-3">
        <p className="flex items-center gap-2">
          {icon(Calendar, 'size-3.5 shrink-0')}生效于
          <span className="text-fg-2 tnum">{dateTime(data?.assignment.starts_at)}</span>
        </p>
        <p className="flex items-center gap-2">
          {icon(ShieldCheck, 'size-3.5 shrink-0')}有效期至
          <span className="text-fg-2 tnum">{dateTime(data?.assignment.expires_at)}</span>
        </p>
      </div>
    </div>
  );
}

function Hero({
  name,
  loading,
  data,
  status,
  refreshing,
  onRefresh,
}: {
  name: string;
  loading: boolean;
  data: Assignment | null;
  status: ReturnType<typeof planStatus>;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <section
      className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
      aria-labelledby="subscription-title"
    >
      <div className="flex flex-col items-start gap-4">
        <span className="mono-label text-fg-3">你的专属连接</span>
        <h1 id="subscription-title" className="text-28 leading-tight font-medium tracking-tight text-fg">
          我的订阅<span className="text-accent">.</span>
        </h1>
        <p className="max-w-lg text-14 leading-6 text-pretty text-fg-2">
          你好，{name || '欢迎回来'}。在这里查看分配给你的套餐、导出连接配置，了解每个节点的用量与连接状态。
        </p>
        <Button className="gap-1.5" disabled={refreshing} onClick={onRefresh}>
          {icon(Refresh)}
          {refreshing ? '更新中…' : '刷新用量'}
        </Button>
      </div>
      <PlanCard loading={loading} data={data} status={status} />
    </section>
  );
}

/* ------------------------------------------------------------------ 概览 */

function Overview({ data, rows }: { data: Assignment | null; rows: NodeRow[] }) {
  const reported = rows.filter((row) => row.usage.available);
  const total = reported.reduce((sum, row) => sum + row.usage.billed, 0);
  const direct = rows.filter((row) => row.source === 'direct').length;
  const planned = rows.length - direct;
  const resets = data?.assignment.is_reset;
  const cells: { label: string; value: ReactNode; note?: string }[] = [
    {
      label: '我的节点',
      value: (
        <>
          {rows.length}
          <span className="ml-1.5 text-12 font-normal text-fg-3">个</span>
        </>
      ),
      note: !direct ? '全部来自当前套餐' : !planned ? '全部为直绑节点' : `套餐 ${planned} · 直绑 ${direct}`,
    },
    {
      label: '计费用量',
      value: reported.length ? formatGiB(total) : '—',
      note: !reported.length
        ? '等待节点上报'
        : reported.length < rows.length
          ? `已统计 ${reported.length} / ${rows.length} 个节点`
          : '已统计全部节点，额度按节点独立',
    },
    {
      label: '额度重置',
      value: !data ? '各节点独立' : resets ? `每月 ${data.assignment.reset_day} 日` : '不自动重置',
      note: data && direct ? '直绑节点按各自周期重置' : !data || resets ? '具体时间见节点卡片' : '额度不会按月恢复',
    },
  ];
  return (
    <section
      aria-label="订阅概览"
      className="grid gap-px overflow-hidden rounded-card bg-line shadow-[0_0_0_1px_var(--line)] sm:grid-cols-3"
    >
      {cells.map((cell) => (
        <div key={cell.label} className="flex flex-col gap-2 bg-surface p-5">
          <span className="text-12 text-fg-3">{cell.label}</span>
          <strong className="text-[24px] leading-8 font-medium text-fg tnum">{cell.value}</strong>
          {cell.note && <span className="text-12 text-fg-3">{cell.note}</span>}
        </div>
      ))}
    </section>
  );
}

/* ------------------------------------------------------------------ 页面 */

/**
 * 我的订阅（订阅门户）：首屏问候与套餐卡 → 概览条 → 订阅地址 → 一次性导出 → 节点与用量。
 * 只使用当前登录账号的数据。
 */
function SubscriptionContent() {
  const user = useAuthStore((state) => state.user);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState('');
  const [exportError, setExportError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [manualCopy, setManualCopy] = useState('');
  const [nodeView, setNodeView] = useState<NodeView>('list');
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => () => exportController.current?.abort(), []);

  const query = useQuery({
    queryKey: queryKeys.mySubscription(user?.id),
    queryFn: ({ signal }) => getMySubscriptionApi(signal),
    enabled: Boolean(user),
    // 不自动轮询，也不在切回窗口时重新读取；只在首次进入、手动「刷新用量」与地址操作后更新
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (count, error) => (error as { status?: number }).status !== 404 && count < 2,
    gcTime: 0,
  });
  const data = query.data;
  const current = data?.plan && data.assignment ? { plan: data.plan, assignment: data.assignment } : null;
  const status = planStatus(current);
  const failed = Boolean(query.error);
  const loading = query.isPending;
  const canUseSubscription = (Boolean(current) || !!data?.direct_bindings?.length) && !failed;

  const owner = {
    id: String(user?.id ?? ''),
    username: user?.username ?? '',
    uuid: user?.uuid ?? '',
    enabled: user?.enabled ?? true,
  };
  const rows = data ? nodeRows(data, owner) : [];
  const directCount = rows.filter((row) => row.source === 'direct').length;
  const canExport = canUseSubscription && !query.isFetching && !exporting;

  async function exportSubscription(action: 'copy' | 'download') {
    if (!canExport || exportController.current) return;
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(true);
    setMessage('');
    setExportError('');
    setWarnings([]);
    try {
      const result: SubscriptionExport = await exportMySubscriptionApi(controller.signal);
      if (controller.signal.aborted) return;
      setWarnings(result.warnings);
      const text = result.nodes.map((node) => node.link).join('\n');
      if (!text) throw new Error('当前没有可导出的节点配置，请联系管理员。');
      if (action === 'copy') {
        if (await copyRaw(text)) {
          if (!controller.signal.aborted)
            setMessage(`已复制 ${result.nodes.length} 个节点，请在客户端中从剪贴板导入。`);
        } else if (!controller.signal.aborted) {
          setManualCopy(text);
        }
      } else {
        downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'shion-subscription.txt');
        setMessage(`已导出 ${result.nodes.length} 个节点，文件包含你的连接凭据。`);
      }
    } catch (error) {
      if (!controller.signal.aborted) setExportError(errorMessage(error, '订阅导出失败，请稍后重试。'));
    } finally {
      exportController.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  async function rotateLinks() {
    await resetMySubscriptionLinkApi();
    await query.refetch({ throwOnError: true });
  }

  async function renewLinks() {
    await renewMySubscriptionLinkApi();
    await query.refetch({ throwOnError: true });
  }

  return (
    <div className="flex flex-col gap-8 sm:gap-10">
      <Hero
        name={user ? displayName(user) : ''}
        loading={loading}
        data={current}
        status={status}
        refreshing={query.isFetching || exporting}
        onRefresh={() => void query.refetch()}
      />

      {failed && (
        <Notice tone="error" title="订阅信息读取失败">
          {query.error?.message || '请稍后重试。'}
          {query.data ? ' 当前展示上次成功读取的数据，订阅导出暂不可用。' : ''}
        </Notice>
      )}
      {loading && <LoadingBlock label="正在加载订阅…" className="min-h-40" />}
      {data && !canUseSubscription && (
        <EmptyState
          framed={false}
          icon={Rss}
          title="你的订阅还未就绪"
          description="管理员为你分配套餐或直接绑定入站后，节点与流量信息会显示在这里。无需手动填写连接凭据。"
          className={cn(panelClass, 'min-h-64')}
        />
      )}

      {data && canUseSubscription && (
        <>
          <Overview data={current} rows={rows} />

          {data.warnings.length > 0 && (
            <Notice tone="warn" title="订阅提示">
              <ul className="flex flex-col gap-1">
                {data.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </Notice>
          )}

          <SubscriptionLinkPanel
            formats={data.formats}
            expiresAt={data.links_expires_at}
            publicUrlConfigured={data.public_url_configured}
            hasPlan={canUseSubscription}
            readVersion={query.dataUpdatedAt}
            onRotate={rotateLinks}
            onRenew={renewLinks}
          />

          <Panel
            aria-labelledby="subscription-export-title"
            className="flex flex-wrap items-center justify-between gap-5 p-5 sm:p-6"
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text">
                {icon(ArrowUpRight, 'size-5')}
              </span>
              <div className="flex flex-col gap-1.5">
                <h2 id="subscription-export-title" className="text-16 font-medium text-fg">
                  一次性导出节点
                </h2>
                <p className="text-12 leading-5 text-pretty text-fg-3">
                  复制原始节点列表或下载文本文件，在支持相应协议的客户端中导入。配置包含你的个人凭据，请勿分享。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="md"
                className="gap-1.5"
                disabled={!canExport}
                onClick={() => void exportSubscription('download')}
              >
                {icon(Download)}下载节点文件
              </Button>
              <Button
                size="md"
                className="gap-1.5"
                disabled={!canExport}
                onClick={() => void exportSubscription('copy')}
              >
                {icon(Copy)}
                {exporting ? '正在生成…' : '复制节点列表'}
              </Button>
            </div>
          </Panel>
          {message && (
            <p role="status" className="-mt-4 flex items-center gap-2 text-12 text-teal sm:-mt-6">
              {icon(Check, 'size-4')}
              {message}
            </p>
          )}
          {exportError && (
            <Notice tone="error" title="导出未完成">
              {exportError}
            </Notice>
          )}
          {warnings.length > 0 && (
            <Notice tone="warn" title="部分节点未导出">
              <ul className="flex flex-col gap-1">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </Notice>
          )}

          <section className="flex flex-col gap-4" aria-labelledby="subscription-nodes-title">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2 id="subscription-nodes-title" className="text-16 font-medium text-fg">
                  节点与用量
                </h2>
                <p className="text-12 leading-5 text-fg-3">
                  套餐与直绑入站分别标识。用量来自节点最近一次上报，并非实时测量；离线或未确认时显示为未知。
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-12 text-fg-3 tnum">
                  {rows.length} 个节点 · 套餐 {rows.length - directCount} · 直绑 {directCount}
                </span>
                {rows.length > 0 && (
                  <Segmented
                    fit
                    label="节点视图"
                    options={NODE_VIEWS}
                    value={nodeView}
                    onChange={setNodeView}
                    renderOption={(view) => (
                      <>
                        {icon(view === 'list' ? List : Grid)}
                        {view === 'list' ? '列表' : '卡片'}
                      </>
                    )}
                  />
                )}
              </div>
            </div>
            {rows.length === 0 ? null : nodeView === 'list' ? (
              <Panel aria-label="节点列表" className="overflow-hidden">
                <ul className="divide-y divide-line-subtle">
                  {rows.map((row, index) => (
                    <NodeUsageRow key={row.id} row={row} index={index} />
                  ))}
                </ul>
              </Panel>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {rows.map((row, index) => (
                  <NodeUsageCard key={row.id} row={row} index={index} />
                ))}
              </div>
            )}
            {rows.length === 0 && (
              <EmptyState
                framed={false}
                icon={ServerStack}
                title="套餐尚未配置节点"
                description="请联系管理员为当前套餐关联入站。"
                className={panelClass}
              />
            )}
          </section>
        </>
      )}

      <ManualCopyDialog
        open={Boolean(manualCopy)}
        onClose={() => setManualCopy('')}
        value={manualCopy}
        title="手动复制节点列表"
        description="浏览器未允许自动复制，请选择下方文本并复制。内容包含个人连接凭据。"
        ariaLabel="原始节点订阅"
        rows={10}
      />
    </div>
  );
}
