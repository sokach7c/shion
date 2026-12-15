import {
  ArrowDownWideNarrowIcon as ArrowDownWideNarrow,
  FolderTreeIcon as FolderTree,
  ListFilterIcon as ListFilter,
  PauseIcon as Pause,
  PlayIcon as Play,
  PlusIcon as Plus,
  Search01Icon as Search,
  ServerStack01Icon as ServerStack,
  CloudUploadIcon as Upgrade,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { EmptyState } from '@/components/feedback/notice';
import { useDetailPanel } from '@/components/table/hooks/use-detail-panel';
import { TableSearch, toolbarChipClass } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { Menu, type MenuEntry } from '@/components/ui/menu';
import { PageContainer } from '@/layout/components/page-container';
import { queryClient } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import {
  AgentReleaseTag,
  AgentUpdateNotice,
  agentUpgradable,
  useAgentReleases,
} from '@/pages/clients/agent/agent-update';
import { BatchUpgradeBar, useBatchUpgrade } from '@/pages/clients/agent/batch-upgrade';
import { ClientCard } from '@/pages/clients/client-card';
import { ClientPanel } from '@/pages/clients/client-panel';
import { useClientActions } from '@/pages/clients/use-client-actions';
import type { AlertEvent } from '@/services/alerts/model';
import { firingAlertsQuery } from '@/services/alerts/queries';
import { bestPing, daysLeft, isReporting, monthlyUsd, statusMeta, usageRatio } from '@/services/clients/display';
import { type Client, type ClientAsset, type ClientStatus, groupsOf } from '@/services/clients/model';
import { useLiveClientsState } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';
import { formatGiB } from '@/utils/format';

type StatusFilter = 'all' | ClientStatus;
/** 分组筛选：null 为全部，空字符串为未分组 */
type GroupFilter = string | null;
type SortKey = 'default' | 'name' | 'cpu' | 'memory' | 'ping' | 'expiry' | 'price';

const sortLabels: Record<SortKey, string> = {
  default: '默认',
  name: '名称',
  cpu: 'CPU 占用',
  memory: '内存占用',
  ping: '最低延迟',
  expiry: '最近到期',
  price: '月费用',
};

const UNGROUPED = '';

function sortClients(rows: Client[], sort: SortKey) {
  const collator = new Intl.Collator('zh-CN', { numeric: true });
  const by: Record<SortKey, (a: Client, b: Client) => number> = {
    default: () => 0,
    name: (a, b) => collator.compare(a.name, b.name),
    cpu: (a, b) => (b.cpu ?? -1) - (a.cpu ?? -1),
    memory: (a, b) =>
      (b.memoryAvailable ? (usageRatio(b.memoryUsedGb, b.memoryGb) ?? -1) : -1) -
      (a.memoryAvailable ? (usageRatio(a.memoryUsedGb, a.memoryGb) ?? -1) : -1),
    ping: (a, b) => (bestPing(a) ?? Number.POSITIVE_INFINITY) - (bestPing(b) ?? Number.POSITIVE_INFINITY),
    expiry: (a, b) =>
      (a.expiresAt ? Date.parse(a.expiresAt) : Infinity) - (b.expiresAt ? Date.parse(b.expiresAt) : Infinity),
    price: (a, b) => monthlyUsd(b.price) - monthlyUsd(a.price),
  };
  return [...rows].sort(by[sort]);
}

/** 接入新客户端（Crew「Hire an agent」同款）：登记配置后生成探针安装命令。 */
function AddClientCard({ index, onCreate }: { index: number; onCreate: () => void }) {
  return (
    <div
      className="flex min-h-80 rise-in flex-col items-center justify-center rounded-card p-6 text-center shadow-[inset_0_0_0_1px_var(--line-subtle)] transition-[background-color,box-shadow] duration-150 hover:bg-hover hover:shadow-[inset_0_0_0_1px_var(--line)]"
      style={{ animationDelay: `${Math.min(index, 12) * 50}ms` }}
    >
      <span className="flex size-9 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
        <HugeiconsIcon icon={Plus} className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <h2 className="mt-4 text-14 font-medium text-fg">接入新客户端</h2>
      <p className="mt-1.5 max-w-64 text-12 leading-4 text-pretty text-fg-3">
        先登记客户端配置，再在客户端上运行探针安装命令，首次上报后自动补全系统信息。
      </p>
      <div className="mt-4 flex items-center gap-1.5">
        <Button variant="outline" onClick={onCreate}>
          <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
          登记客户端
        </Button>
      </div>
    </div>
  );
}

export default function ClientManagementPage() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(true);
  const { clients: list, loading, error, metricError } = useLiveClientsState(live);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [group, setGroup] = useState<GroupFilter>(null);
  const [sort, setSort] = useState<SortKey>('default');

  const [favorites, setFavorites] = useState(false);
  const needle = query.trim().toLowerCase();
  const matches = (server: ClientAsset) =>
    (!favorites || server.isFavorite) &&
    (status === 'all' || server.status === status) &&
    (group === null || server.group === group) &&
    (!needle ||
      [
        server.name,
        server.group,
        server.hostname,
        server.ip,
        server.showIpv6 ? server.ipv6 : '',
        server.provider,
        server.city,
        server.os,
        server.country,
        server.routeInfo,
        server.notes,
        ...server.tags,
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle));
  const rows = sortClients(list.filter(matches), sort);
  const latestAgent = useAgentReleases().data?.latest_version ?? null;
  const upgradableCount = latestAgent
    ? list.filter((server) => agentUpgradable(server.agentVersion, latestAgent)).length
    : 0;
  const panel = useDetailPanel(rows, (server: Client) => server.id);
  // 批量升级只作用于当前筛选后的客户端。
  const batch = useBatchUpgrade(rows, list, latestAgent);
  const actions = useClientActions({
    onCreated: (id) => {
      const created = queryClient.getQueryData<ClientAsset[]>(queryKeys.clients.all)?.find((row) => row.id === id);
      if (created && matches(created)) panel.open(id);
    },
  });
  // 进行中的监控告警按客户端归组，卡片据此显示告警状态；读取失败时不显示，不当作无告警处理。
  const firing = useQuery({ ...firingAlertsQuery(), refetchInterval: 30_000 });
  const alertsByClient = new Map<string, AlertEvent[]>();
  for (const event of firing.data?.items ?? []) {
    if (!event.client_id) continue;
    alertsByClient.set(event.client_id, [...(alertsByClient.get(event.client_id) ?? []), event]);
  }

  const reporting = list.filter(isReporting);
  const sampled = reporting.filter((server) => server.cpuAvailable);
  const online = list.filter(
    (server) => server.enabled && (server.status === 'online' || server.status === 'warning'),
  ).length;
  const avgCpu = sampled.length ? sampled.reduce((sum, server) => sum + (server.cpu ?? 0), 0) / sampled.length : null;
  const monthly = list.reduce((sum, server) => sum + monthlyUsd(server.price), 0);
  const traffic = list.reduce((sum, server) => sum + (server.trafficUsedGb ?? 0), 0);
  const expiring = list.filter((server) => daysLeft(server.expiresAt) <= 30).length;
  const pendingCount = list.filter((server) => server.status === 'pending').length;
  const offline = list.length - reporting.length - pendingCount;
  const counts = (Object.keys(statusMeta) as ClientStatus[])
    .map((key) => ({ key, count: list.filter((server) => server.status === key).length }))
    .filter(({ key, count }) => count > 0 || key === status);
  const groupCounts = [
    ...groupsOf(list).map((name) => ({
      key: name,
      label: name,
      count: list.filter((server) => server.group === name).length,
    })),
    ...(list.some((server) => !server.group)
      ? [{ key: UNGROUPED, label: '未分组', count: list.filter((server) => !server.group).length }]
      : []),
  ];
  const filtered = favorites || status !== 'all' || group !== null || Boolean(needle);
  const notices = [
    expiring > 0 && `${expiring} 台 30 天内到期`,
    offline > 0 && `${offline} 台离线或停用`,
    pendingCount > 0 && `${pendingCount} 台待接入`,
  ].filter(Boolean);

  const countLabel = (count: number) => <span className="text-12 text-fg-3 tnum">{count}</span>;
  const statusEntries: MenuEntry[] = [
    { type: 'label', label: '按状态筛选' },
    {
      id: 'all',
      label: '全部',
      trailing: countLabel(list.length),
      checked: status === 'all',
      onSelect: () => setStatus('all'),
    },
    ...counts.map<MenuEntry>(({ key, count }) => ({
      id: key,
      label: statusMeta[key].label,
      trailing: countLabel(count),
      checked: status === key,
      onSelect: () => setStatus(key),
    })),
  ];
  const groupEntries: MenuEntry[] = [
    { type: 'label', label: '按分组筛选' },
    {
      id: 'all',
      label: '全部',
      trailing: countLabel(list.length),
      checked: group === null,
      onSelect: () => setGroup(null),
    },
    ...groupCounts.map<MenuEntry>(({ key, label, count }) => ({
      id: `g:${key}`,
      label: <span className={cn('truncate', !key && 'text-fg-3')}>{label}</span>,
      trailing: countLabel(count),
      checked: group === key,
      onSelect: () => setGroup(key),
    })),
  ];
  const sortEntries: MenuEntry[] = [
    { type: 'label', label: '排序方式' },
    ...(Object.keys(sortLabels) as SortKey[]).map<MenuEntry>((key) => ({
      id: key,
      label: sortLabels[key],
      checked: sort === key,
      onSelect: () => setSort(key),
    })),
  ];
  const clearFilters = () => {
    setFavorites(false);
    setQuery('');
    setStatus('all');
    setGroup(null);
  };

  return (
    <PageContainer
      crumbs={[{ label: '代理管理' }, { label: '客户端管理' }]}
      bodyClassName="px-6 pb-8"
      scrollRef={scrollRef}
      actions={() => (
        <>
          <Button
            variant="outline"
            className="pl-2"
            disabled={batch.active || !batch.eligible}
            onClick={batch.start}
            title={latestAgent ? '勾选客户端后批量升级 Agent' : '尚未取得已验证的 Agent 版本'}
          >
            <HugeiconsIcon icon={Upgrade} strokeWidth={1.75} aria-hidden="true" />
            批量升级
          </Button>
          <Button variant="primary" className="pl-2" onClick={actions.create}>
            <HugeiconsIcon icon={Plus} strokeWidth={1.75} aria-hidden="true" />
            接入客户端
          </Button>
        </>
      )}
      title={
        <span className="inline-flex flex-wrap items-baseline gap-x-[0.25em]">
          <span className="tnum">{`${online} / ${list.length}`}</span>
          <span>台在线，平均 CPU</span>
          <span className="tnum">{avgCpu === null ? '—' : `${avgCpu.toFixed(2)}%`}</span>
        </span>
      }
      description={
        <span className="tnum">
          {loading ? '正在加载客户端… ' : error ? `${error}（自动重试中） ` : ''}
          每月约 <span className="text-fg tnum">{`$${monthly.toFixed(2)}`}</span>
          ，本月已用 <span className="text-fg tnum">{formatGiB(traffic)}</span> 流量。
          {(error || metricError) && (
            <span role="alert">
              {' '}
              {metricError}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void queryClient.invalidateQueries({ queryKey: queryKeys.clients.all })}
              >
                重试
              </Button>
            </span>
          )}
          {notices.length > 0 && <span className="text-fg"> {notices.join('，')}。</span>}
        </span>
      }
      extra={
        <div className="flex flex-wrap items-center gap-2.5">
          <AgentReleaseTag upgradableCount={upgradableCount} />
          <button
            type="button"
            onClick={() => setLive((value) => !value)}
            aria-pressed={live}
            className="flex items-center gap-2 rounded-control px-1 text-13 text-fg-3 outline-none hover:text-fg-2 focus-visible:shadow-[0_0_0_2px_var(--focus)]"
          >
            <span
              aria-hidden="true"
              className={live ? 'size-1.5 live-dot rounded-full' : 'size-1.5 rounded-full bg-fg-4'}
            />
            {live ? '实时 · 每 3 秒更新' : '已暂停更新'}
            {live ? (
              <HugeiconsIcon icon={Pause} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <HugeiconsIcon icon={Play} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      }
    >
      <div className="mt-1 flex flex-col gap-4">
        {!batch.active && (
          <AgentUpdateNotice
            clients={list}
            onBatch={() => {
              clearFilters();
              batch.start();
            }}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <TableSearch
            value={query}
            onChange={setQuery}
            label="搜索客户端"
            placeholder="搜索名称、IP、地区…"
            clearLabel="清除搜索"
          />
          <button
            type="button"
            className={cn(toolbarChipClass, favorites && 'bg-selected text-accent-text')}
            aria-pressed={favorites}
            onClick={() => setFavorites(!favorites)}
          >
            仅看收藏
          </button>
          <Menu
            entries={statusEntries}
            width={184}
            trigger={
              <button type="button" className={cn(toolbarChipClass, status !== 'all' && 'bg-selected')}>
                <HugeiconsIcon aria-hidden="true" icon={ListFilter} className="size-3.5 text-fg-3" strokeWidth={1.75} />
                {status === 'all' ? (
                  <span className="font-medium text-fg">状态</span>
                ) : (
                  <>
                    <span className="text-fg-3">状态</span>
                    <span className="font-medium text-fg">{statusMeta[status].label}</span>
                  </>
                )}
              </button>
            }
          />
          {groupCounts.length > 0 && (
            <Menu
              entries={groupEntries}
              width={184}
              trigger={
                <button type="button" className={cn(toolbarChipClass, group !== null && 'bg-selected')}>
                  <HugeiconsIcon
                    aria-hidden="true"
                    icon={FolderTree}
                    className="size-3.5 text-fg-3"
                    strokeWidth={1.75}
                  />
                  {group === null ? (
                    <span className="font-medium text-fg">分组</span>
                  ) : (
                    <>
                      <span className="text-fg-3">分组</span>
                      <span className="max-w-32 truncate font-medium text-fg">{group || '未分组'}</span>
                    </>
                  )}
                </button>
              }
            />
          )}
          <span className="min-w-0 flex-1 truncate text-12 text-fg-3 tnum" aria-live="polite">
            {rows.length === list.length ? `${list.length} 台客户端` : `${rows.length} / ${list.length} 台客户端`}
          </span>
          <Menu
            entries={sortEntries}
            align="end"
            width={168}
            trigger={
              <button type="button" className={toolbarChipClass}>
                <HugeiconsIcon
                  aria-hidden="true"
                  icon={ArrowDownWideNarrow}
                  className="size-3.5 text-fg-3"
                  strokeWidth={1.75}
                />
                <span className="text-fg-3 max-md:hidden">排序</span>
                <span className="font-medium text-fg">{sortLabels[sort]}</span>
              </button>
            }
          />
        </div>

        {list.length === 0 ? (
          <EmptyState
            icon={ServerStack}
            title="还没有客户端"
            action={
              <Button variant="primary" onClick={actions.create}>
                <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
                接入客户端
              </Button>
            }
            description="登记第一台服务器后，运行探针安装命令即可开始监控。"
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Search}
            title="没有符合条件的客户端"
            action={
              <Button variant="outline" onClick={clearFilters}>
                清除搜索和筛选
              </Button>
            }
            description="换个关键词，或清除当前的搜索和筛选。"
          />
        ) : (
          <section
            aria-label="客户端"
            className="grid grid-cols-1 gap-3 @min-[720px]:grid-cols-2 @min-[1080px]:grid-cols-3 @min-[1440px]:grid-cols-4"
          >
            {rows.map((server, index) => (
              <ClientCard
                key={server.id}
                server={server}
                index={index}
                active={panel.selectedId === server.id}
                onOpen={() => panel.open(server.id)}
                actions={actions}
                latestAgent={latestAgent}
                alerts={alertsByClient.get(server.id)}
                selection={batch.selectionOf(server)}
              />
            ))}
            {!filtered && !batch.active && <AddClientCard index={rows.length} onCreate={actions.create} />}
          </section>
        )}
      </div>
      <BatchUpgradeBar batch={batch} />

      {panel.selected && !batch.active && (
        <ClientPanel
          key={panel.selected.id}
          server={panel.selected}
          index={panel.index}
          total={panel.total}
          onPrev={() => panel.move(-1)}
          onNext={() => panel.move(1)}
          onClose={panel.close}
          actions={actions}
          latestAgent={latestAgent}
        />
      )}
      {actions.dialog}
    </PageContainer>
  );
}
