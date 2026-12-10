import {
  ChevronDownIcon as ChevronDown,
  FileEditIcon as FileEdit,
  PlusIcon as Plus,
  RotateCwIcon as RotateCw,
  RssIcon as Rss,
  Shield01Icon as Shield,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  deleteSubscriptionApi,
  listSubscriptionsApi,
  refreshSubscriptionApi,
  type SubscriptionSummary,
} from '@/apis/clash';
import { Monogram } from '@/components/display/monogram';
import { useDataView } from '@/components/table/hooks/use-data-view';
import { useTableHotkeys } from '@/components/table/hooks/use-table-hotkeys';
import { DataViewToolbar, ManagementTable, type TableState } from '@/components/table/management-table';
import { Button, ButtonLink, IconButton } from '@/components/ui/button';
import { MenuContent, MenuOptionItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast';
import { downloadExternalLink } from '@/features/subscription/links';
import { SourceSecurityDialog, SubscriptionSettingsDialog } from '@/features/subscription/subscription-dialogs';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { SubscriptionRowActions, subscriptionColumns } from '@/pages/clash/subscriptions/subscriptions-table';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { hueOf, initialsOf } from '@/utils/avatar';
import { copyRaw } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';
import { relativeTime } from '@/utils/format';

/** Tells once (per disable time) when the server turned automatic updates off. */
function useDisabledNotice(items: SubscriptionSummary[] | undefined) {
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const unseen = (items ?? []).filter((sub) => {
      const { disabledAt, disabledReason } = sub.autoUpdateState;
      if (!disabledAt || !disabledReason) return false;
      const key = `shion:clash:auto-update-disabled:${sub.id}`;
      const fingerprint = `${disabledAt}:${disabledReason}`;
      try {
        if (localStorage.getItem(key) === fingerprint) return false;
        localStorage.setItem(key, fingerprint);
      } catch {
        // Without storage the notice shows on every visit.
      }
      return true;
    });
    if (!unseen.length) return;
    const eventKey = unseen.map((s) => `${s.id}:${s.autoUpdateState.disabledAt}`).join('|');
    if (shown.current === eventKey) return;
    shown.current = eventKey;
    toast.warning(
      unseen.length === 1 ? `「${unseen[0].name}」的自动更新已关闭` : `${unseen.length} 个订阅的自动更新已关闭`,
      {
        description: (
          <span className="whitespace-pre-line">
            {unseen.map((s) => `${s.name}：${s.autoUpdateState.disabledReason}`).join('\n')}
          </span>
        ),
      },
    );
  }, [items]);
}

export default function ClashSubscriptionsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: queryKeys.clash.subscriptions,
    queryFn: ({ signal }) => listSubscriptionsApi(signal),
    // Every 3 s while a subscription refreshes in the background, otherwise 30 s; paused while hidden.
    refetchInterval: (query) => (query.state.data?.some((s) => s.refreshing) ? 3000 : 30_000),
    refetchIntervalInBackground: false,
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [settingsForId, setSettingsForId] = useState<string | null>(null);
  const [securityOpen, setSecurityOpen] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.clash.subscriptions });
  useDisabledNotice(list.data);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const items = list.data ?? [];
  const settingsFor = settingsForId ? (items.find((item) => item.id === settingsForId) ?? null) : null;
  const busy = (sub: SubscriptionSummary) => sub.refreshing || refreshingId === sub.id;
  const columns = subscriptionColumns(busy);
  const view = useDataView({
    rows: items,
    columns,
    storageKey: 'shion.subscriptions.columns',
    searchText: (sub) => `${sub.name} ${sub.subscriptionInfo?.planName ?? ''} ${sub.subscriptionUrl}`,
    defaultSort: { key: 'lastUpdatedAt', dir: 'desc' },
  });

  const copy = async (sub: SubscriptionSummary) => {
    if (await copyRaw(sub.subscriptionUrl)) {
      setCopiedId(sub.id);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 2000);
    } else {
      toast.error('复制失败，请手动复制订阅链接');
    }
  };

  const refresh = async (sub: SubscriptionSummary, quiet = false) => {
    if (sub.refreshing) return false;
    setRefreshingId(sub.id);
    try {
      const result = await refreshSubscriptionApi(sub.id);
      if (result.failedSourceCount)
        toast.warning(`${sub.name} 部分导入源更新失败`, {
          description: `${result.refreshedSourceCount} 个成功，${result.failedSourceCount} 个失败；失败的源保留上次的节点。`,
        });
      else if (!quiet) toast.success('订阅已刷新', { description: `${result.nodeCount} 个节点` });
      return true;
    } catch (error) {
      toast.error(errorMessage(error, '刷新失败，请稍后重试'), { description: sub.name });
      return false;
    } finally {
      setRefreshingId(null);
      void invalidate();
    }
  };

  const download = (sub: SubscriptionSummary) => downloadExternalLink(sub.subscriptionUrl);

  const removeMany = async (subs: SubscriptionSummary[]) => {
    const targets = subs.filter((sub) => !busy(sub));
    if (!targets.length) return;
    const single = targets.length === 1;
    const ok = await confirmDialog({
      title: single ? '确定要删除这个订阅吗？' : `删除 ${targets.length} 个订阅？`,
      description: single
        ? `「${targets[0].name}」的配置与节点会一并删除，订阅链接随即失效。`
        : '所选订阅的配置与节点会一并删除，订阅链接随即失效。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (!ok) return;
    const results = await Promise.allSettled(targets.map((sub) => deleteSubscriptionApi(sub.id)));
    const deleted = new Set(targets.filter((_, i) => results[i].status === 'fulfilled').map((sub) => sub.id));
    queryClient.setQueryData<SubscriptionSummary[]>(queryKeys.clash.subscriptions, (prev) =>
      prev?.filter((s) => !deleted.has(s.id)),
    );
    void invalidate();
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed)
      toast.error(single ? '删除失败' : `${deleted.size} 个已删除，${targets.length - deleted.size} 个失败`, {
        description: failed.reason instanceof Error ? failed.reason.message : undefined,
      });
    else
      toast.success(single ? '订阅已删除' : `已删除 ${deleted.size} 个订阅`, {
        description: single ? targets[0].name : undefined,
      });
  };

  const dialogOpen = settingsFor !== null || securityOpen;
  useTableHotkeys({
    rows: view.flat,
    rowId: (sub) => sub.id,
    activeId,
    setActiveId,
    onOpen: (sub) => setSettingsForId(sub.id),
    searchRef,
    enabled: !dialogOpen,
  });

  const nodes = items.reduce((sum, sub) => sum + sub.nodeCount, 0);
  const sources = items.reduce((sum, sub) => sum + sub.sourceCount, 0);
  const refreshingCount = items.filter((sub) => sub.refreshing).length;
  const latest = items.reduce<string | null>(
    (value, sub) => (sub.lastUpdatedAt && (!value || sub.lastUpdatedAt > value) ? sub.lastUpdatedAt : value),
    null,
  );
  const expiring = items.filter((sub) => {
    const expire = sub.subscriptionInfo?.expire;
    return expire ? expire * 1000 - Date.now() < 7 * 86_400_000 && expire * 1000 > Date.now() : false;
  }).length;

  let state: TableState = { kind: 'ready' };
  if (list.isPending) state = { kind: 'loading' };
  else if (list.isError && !list.data)
    state = {
      kind: 'error',
      message: list.error.message,
      onRetry: () => void list.refetch(),
      retrying: list.isFetching,
    };

  const shownNodes = view.rows.reduce((sum, sub) => sum + sub.nodeCount, 0);

  return (
    <>
      <PageContainer
        crumbs={[{ label: '在线工具' }, { label: '配置管理' }]}
        title="配置管理"
        description={
          list.data ? (
            <>
              <span className="text-fg tnum">{items.length}</span> 个订阅，汇聚{' '}
              <span className="text-fg tnum">{nodes}</span> 个节点
              {latest && <>，最近更新于 {relativeTime(latest)}</>}
              {expiring > 0 && <span className="text-amber">，{expiring} 个 7 天内到期</span>}
            </>
          ) : (
            '汇聚订阅源与节点，支持 Clash 配置编排与订阅发布。'
          )
        }
        extra={
          refreshingCount > 0 && (
            <span className="inline-flex items-center gap-2" aria-live="polite">
              <span aria-hidden="true" className="size-1.5 live-dot rounded-full" />
              <span>
                正在刷新 <span className="text-fg-2 tnum">{refreshingCount}</span> 个
              </span>
            </span>
          )
        }
        actions={() => (
          <MenuRoot>
            <MenuTrigger render={<Button variant="primary" />}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
              <span className="max-sm:sr-only">新建订阅</span>
              <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.75} />
            </MenuTrigger>
            <MenuContent align="end" className="w-72 p-1.5">
              <MenuOptionItem
                onClick={() => navigate('/clash/editor')}
                icon={<HugeiconsIcon aria-hidden="true" icon={FileEdit} strokeWidth={1.5} />}
                title="新建订阅配置"
                description="在配置生成器中合并订阅源与节点"
              />
              <MenuSeparator className="my-1.5" />
              <MenuOptionItem
                onClick={() => setSecurityOpen(true)}
                icon={<HugeiconsIcon aria-hidden="true" icon={Shield} strokeWidth={1.5} />}
                title="订阅源安全设置"
                description="拦截内网与本机地址的订阅链接"
              />
            </MenuContent>
          </MenuRoot>
        )}
      >
        <DataViewToolbar
          view={view}
          searchRef={searchRef}
          searchLabel="搜索订阅"
          searchPlaceholder="搜索名称、套餐或链接…"
        >
          <IconButton label="刷新订阅列表" title="刷新" disabled={list.isFetching} onClick={() => void list.refetch()}>
            <HugeiconsIcon
              aria-hidden="true"
              icon={RotateCw}
              strokeWidth={1.5}
              className={cn(list.isFetching && !list.isPending && 'animate-spin')}
            />
          </IconButton>
        </DataViewToolbar>

        {list.isError && list.data && (
          <p
            role="alert"
            className="mx-6 mb-2 flex items-center gap-2 rounded-control bg-rose-soft px-3 py-1.5 text-12 text-rose"
          >
            <span className="min-w-0 flex-1 truncate">刷新失败：{list.error.message}</span>
            <button
              type="button"
              className="shrink-0 font-medium underline-offset-2 outline-none hover:underline"
              onClick={() => void list.refetch()}
            >
              重试
            </button>
          </p>
        )}

        <ManagementTable
          view={view}
          label="订阅"
          rowId={(sub) => sub.id}
          rowLabel={(sub) => sub.name}
          rowMark={(sub) => (
            <Monogram label={sub.name} initials={initialsOf(sub.name)} hue={hueOf(sub.name)} size={20} />
          )}
          state={state}
          empty={{
            icon: Rss,
            title: '还没有订阅',
            description: '新建订阅后，可从机场链接或节点合并生成 Clash 订阅。',
            action: (
              <ButtonLink to="/clash/editor" variant="outline">
                <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.5} />
                新建订阅
              </ButtonLink>
            ),
          }}
          sourceCount={items.length}
          onClearNarrowing={view.clearNarrowing}
          activeId={activeId}
          onActivate={setActiveId}
          onOpen={(sub) => setSettingsForId(sub.id)}
          actions={(sub) => (
            <SubscriptionRowActions
              sub={sub}
              copied={copiedId === sub.id}
              busy={busy(sub)}
              actions={{
                onCopy: copy,
                onRefresh: (s) => void refresh(s),
                onDownload: (s) => void download(s),
                onSettings: (s) => setSettingsForId(s.id),
                onEdit: (s) => navigate(`/clash/editor/${s.id}`),
                onDelete: (s) => void removeMany([s]),
              }}
            />
          )}
          summary={
            <>
              <span className="text-fg">{view.rows.length}</span> 个订阅 <span className="text-fg-4">·</span>{' '}
              <span className="text-fg-2">{shownNodes}</span> 个节点 <span className="text-fg-4">·</span>{' '}
              <span className="text-fg-2">{sources}</span> 个导入源
            </>
          }
        />
      </PageContainer>

      <SubscriptionSettingsDialog subscription={settingsFor} onOpenChange={(open) => !open && setSettingsForId(null)} />
      <SourceSecurityDialog open={securityOpen} onOpenChange={setSecurityOpen} />
    </>
  );
}
