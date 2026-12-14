import {
  CalendarClockIcon as Calendar,
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  ListFilterIcon as ListFilter,
  RotateCwIcon as RotateCw,
  SearchRemoveIcon as SearchRemove,
  ShieldCheckIcon as ShieldCheck,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AUDIT_PAGE_SIZE, type AuditEvent, type AuditFilters, listAuditRecordsApi } from '@/apis/infrastructure';
import { StatusDot } from '@/components/display/cells';
import { ViewSheet } from '@/components/panels/settings';
import { type DataColumn, useDataView } from '@/components/table/hooks/use-data-view';
import { useTableHotkeys } from '@/components/table/hooks/use-table-hotkeys';
import { ManagementTable } from '@/components/table/management-table';
import { type ActiveFilter, ActiveFilters, TableSearch, toolbarChipClass } from '@/components/table/table-toolbar';
import { ViewTabs } from '@/components/table/view-tabs';
import { Button, IconButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Menu, type MenuEntry } from '@/components/ui/menu';
import { Popover } from '@/components/ui/popover';
import { type Tint, tintClasses } from '@/constants/tint';
import { ActorAvatar, useActorAvatars } from '@/features/account/actor-avatar';
import { CopyId, DetailItem, JsonBlock } from '@/layout/components/detail-dialogs';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { actionGroups, actionLabel, actorLabel, resourceLabel, resourceLabels } from '@/services/audit';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime, relativeTime } from '@/utils/format';

const PAGE_SIZE = AUDIT_PAGE_SIZE;

type Result = AuditEvent['status'];
const statuses: Record<Result, { label: string; tint: Tint; pulse?: boolean }> = {
  pending: { label: '处理中', tint: 'sky', pulse: true },
  succeeded: { label: '成功', tint: 'teal' },
  failed: { label: '失败', tint: 'rose' },
  unknown: { label: '结果待确认', tint: 'amber' },
  interrupted: { label: '已中断', tint: 'amber' },
};

type ResultTab = 'all' | Result;
const tabs: { id: ResultTab; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'succeeded', label: '成功' },
  { id: 'failed', label: '失败' },
  { id: 'unknown', label: '结果待确认' },
  { id: 'interrupted', label: '已中断' },
  { id: 'pending', label: '处理中' },
];

type Range = { preset: string | null; since: string; until: string };
const presets = [
  { id: '1h', label: '最近 1 小时', ms: 3_600_000 },
  { id: '24h', label: '最近 24 小时', ms: 86_400_000 },
  { id: '7d', label: '最近 7 天', ms: 7 * 86_400_000 },
  { id: '30d', label: '最近 30 天', ms: 30 * 86_400_000 },
];
const anyTime: Range = { preset: null, since: '', until: '' };

const shortTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** `YYYY-MM-DDTHH:mm` (DatePicker value) → ISO, or '' when empty / invalid. */
function toIso(local: string) {
  if (!local) return '';
  const time = new Date(local).getTime();
  return Number.isNaN(time) ? '' : new Date(time).toISOString();
}

function rangeLabel(range: Range) {
  if (range.preset) return presets.find((p) => p.id === range.preset)?.label ?? '自定义';
  if (!range.since && !range.until) return '全部时间';
  const fmt = (v: string) => (v ? shortTime.format(new Date(v)).slice(0, 11) : '…');
  return `${fmt(range.since)} – ${fmt(range.until)}`;
}

function RangePicker({ value, onChange }: { value: Range; onChange: (range: Range) => void }) {
  const [open, setOpen] = useState(false);
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const invalid = Boolean(since && until && toIso(since) > toIso(until));
  const active = value.preset !== null || Boolean(value.since || value.until);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="start"
      ariaLabel="时间范围"
      className="flex w-72 flex-col gap-1 p-1.5"
      trigger={
        <button type="button" className={cn(toolbarChipClass, active && 'bg-selected')}>
          <HugeiconsIcon icon={Calendar} className="size-3.5 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
          <span className="font-medium text-fg">{rangeLabel(value)}</span>
        </button>
      }
    >
      <div className="flex flex-col">
        {[{ id: null, label: '全部时间', ms: 0 }, ...presets].map((p) => {
          const on = value.preset === p.id && (p.id !== null || !active);
          return (
            <button
              key={p.id ?? 'all'}
              type="button"
              aria-pressed={on}
              onClick={() => {
                onChange(p.id ? { preset: p.id, since: '', until: '' } : anyTime);
                setOpen(false);
              }}
              className={cn(
                'flex h-8 items-center rounded-control px-2.5 text-left text-13 outline-none hover:bg-hover focus-visible:bg-hover',
                on ? 'font-medium text-fg' : 'text-fg-2',
              )}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col gap-2 border-t border-line-subtle px-1 pt-2.5 pb-1">
        <span className="text-11 font-medium text-fg-3">自定义范围</span>
        <DatePicker withTime clearable ariaLabel="开始时间" placeholder="开始时间" value={since} onChange={setSince} />
        <DatePicker withTime clearable ariaLabel="结束时间" placeholder="结束时间" value={until} onChange={setUntil} />
        {invalid && <p className="text-12 text-rose">开始时间不能晚于结束时间。</p>}
        <Button
          variant="primary"
          disabled={invalid || (!since && !until)}
          onClick={() => {
            onChange({ preset: null, since: toIso(since), until: toIso(until) });
            setOpen(false);
          }}
        >
          应用
        </Button>
      </div>
    </Popover>
  );
}

function ActorCell({ row }: { row: AuditEvent }) {
  const avatars = useActorAvatars();
  const name = actorLabel(row.actor_name, row.actor_id);
  return (
    <span className="flex min-w-0 items-center gap-2" title={row.actor_id ? `账号 ID：${row.actor_id}` : name}>
      <ActorAvatar actorId={row.actor_id} name={name} avatars={avatars} />
      <span className="truncate text-fg-2">{name}</span>
    </span>
  );
}

const columns: DataColumn<AuditEvent>[] = [
  {
    id: 'action',
    label: '操作',
    locked: true,
    width: 280,
    cell: (row) => (
      <span className="flex min-w-0 items-baseline gap-2" title={row.action}>
        <span className="shrink-0 truncate text-fg">{actionLabel(row.action, row.details)}</span>
        <span className="min-w-0 truncate font-mono text-11 text-fg-4 max-2xl:hidden">{row.action}</span>
      </span>
    ),
  },
  {
    id: 'result',
    label: '结果',
    width: 104,
    cell: (row) => {
      const s = statuses[row.status];
      return s ? <StatusDot tint={s.tint} label={s.label} pulse={s.pulse} /> : row.status;
    },
  },
  { id: 'actor', label: '操作人', width: 140, cell: (row) => <ActorCell row={row} /> },
  {
    id: 'target',
    label: '对象',
    cell: (row) => (
      <span className="flex min-w-0 items-baseline gap-1.5" title={row.target_id ?? undefined}>
        <span className="shrink-0 text-fg-2">{resourceLabel(row.resource)}</span>
        <span className="truncate font-mono text-12 text-fg-3">{row.target_id || '—'}</span>
      </span>
    ),
  },
  {
    id: 'ip',
    label: '来源 IP',
    width: 132,
    cell: (row) =>
      row.source_ip ? (
        <span className="block truncate font-mono text-12 text-fg-2" title={row.source_ip}>
          {row.source_ip}
        </span>
      ) : (
        <span className="block truncate text-12 text-fg-3">系统任务</span>
      ),
  },
  {
    id: 'time',
    label: '时间',
    width: 128,
    cell: (row) => (
      <span
        className="block truncate text-fg-2 tnum"
        title={`${formatDateTime(row.created_at)} · ${relativeTime(row.created_at)}`}
      >
        {shortTime.format(new Date(row.created_at))}
      </span>
    ),
  },
];

function AuditDetail({ event, onClose }: { event: AuditEvent; onClose: () => void }) {
  const s = statuses[event.status];
  return (
    <ViewSheet
      open
      icon={ShieldCheck}
      title={actionLabel(event.action, event.details)}
      description={<span className="font-mono text-12">{event.action}</span>}
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="flex flex-col gap-4 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {s && <StatusDot tint={s.tint} label={s.label} pulse={s.pulse} />}
          <span className="text-12 text-fg-3">
            HTTP {event.http_status ?? '—'}
            {event.http_status === null && '（系统执行）'}
          </span>
          <span className="ml-auto text-12 text-fg-3" title={formatDateTime(event.created_at)}>
            {relativeTime(event.created_at)}
          </span>
        </div>
        {event.status === 'unknown' && (
          <p className="text-12 text-pretty text-fg-3">
            操作意图已记录，但未收到确认结果（例如进程重启或异步任务中断）。请核对对象的实际状态。
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
          <DetailItem label="操作人">{actorLabel(event.actor_name, event.actor_id)}</DetailItem>
          <DetailItem label="账号 ID">
            <CopyId value={event.actor_id} label="账号 ID" />
          </DetailItem>
          <DetailItem label="对象类型">{resourceLabel(event.resource)}</DetailItem>
          <DetailItem label="对象 ID">
            <CopyId value={event.target_id || null} label="对象 ID" />
          </DetailItem>
          <DetailItem label="开始时间">{formatDateTime(event.created_at)}</DetailItem>
          <DetailItem label="最后更新">{formatDateTime(event.updated_at)}</DetailItem>
          <DetailItem label="来源 IP" mono={Boolean(event.source_ip)}>
            {event.source_ip || '系统任务'}
          </DetailItem>
          <DetailItem label="审计编号">
            <CopyId value={event.id} label="审计编号" />
          </DetailItem>
        </dl>
      </div>
      <div className="rounded-card bg-raised px-4 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        {Object.keys(event.details ?? {}).length ? (
          <JsonBlock title="记录字段" value={event.details} />
        ) : (
          <p className="text-12 text-fg-3">没有附加字段。</p>
        )}
        <p className="mt-2 text-12 text-pretty text-fg-3">
          审计只保留显式允许的字段名与标记，不保存密码、令牌、私钥、订阅地址或完整配置。
        </p>
      </div>
    </ViewSheet>
  );
}

export default function AuditPage() {
  const [tab, setTab] = useState<ResultTab>('all');
  const [actorText, setActorText] = useState('');
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [resource, setResource] = useState('');
  const [range, setRange] = useState<Range>(anyTime);
  const [page, setPage] = useState(1);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Debounce the operator search so typing doesn't fire a request per key.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActor(actorText.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [actorText]);

  const filters = useMemo<AuditFilters>(() => {
    const preset = presets.find((p) => p.id === range.preset);
    return {
      action,
      resource,
      actor,
      status: tab === 'all' ? '' : tab,
      // Presets are resolved when the filter changes, so the window stays fixed while paging.
      start: preset ? new Date(Date.now() - preset.ms).toISOString() : range.since,
      end: preset ? '' : range.until,
    };
  }, [action, resource, actor, tab, range]);

  const query = useQuery({
    queryKey: queryKeys.audit(filters, page),
    queryFn: ({ signal }) => listAuditRecordsApi(filters, page, signal),
    refetchInterval: page === 1 && !range.until ? 15_000 : false,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
  });
  const rows = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const view = useDataView({
    rows,
    columns,
    storageKey: 'shion.audit.columns.v3',
    searchText: () => '',
    defaultSort: { key: 'time', dir: 'desc' },
  });
  const detail = rows.find((row) => row.id === selected?.id) ?? selected;
  const narrowed = Boolean(actor || action || resource || range.preset || range.since || range.until);

  const reset = () => {
    setActorText('');
    setActor('');
    setAction('');
    setResource('');
    setRange(anyTime);
    setPage(1);
  };

  const changeAction = (next: string) => {
    setAction(next);
    setPage(1);
  };
  const changeResource = (next: string) => {
    setResource(next);
    setPage(1);
  };
  const filterCount = Number(Boolean(action)) + Number(Boolean(resource));
  const countBadge = (n: number) => (n ? <span className="text-11 text-fg-3 tnum">{n}</span> : undefined);

  const filterEntries: MenuEntry[] = [
    {
      id: 'action',
      label: '操作类型',
      trailing: countBadge(Number(Boolean(action))),
      children: actionGroups.map((group) => ({
        id: `action-group-${group.key}`,
        label: group.label,
        trailing: countBadge(Number(group.options.some((o) => o.value === action))),
        children: group.options.map((option) => ({
          id: `action-${option.value}`,
          label: option.label,
          checked: action === option.value,
          onSelect: () => changeAction(action === option.value ? '' : option.value),
        })),
      })),
    },
    {
      id: 'resource',
      label: '对象类型',
      trailing: countBadge(Number(Boolean(resource))),
      children: Object.entries(resourceLabels).map(([value, label]) => ({
        id: `resource-${value}`,
        label,
        checked: resource === value,
        onSelect: () => changeResource(resource === value ? '' : value),
      })),
    },
    ...(filterCount
      ? ([
          { type: 'separator' },
          {
            id: 'clear',
            label: '清除筛选',
            icon: <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.5} />,
            onSelect: () => {
              setAction('');
              setResource('');
              setPage(1);
            },
          },
        ] as MenuEntry[])
      : []),
  ];

  const activeChips: ActiveFilter[] = [
    ...(action
      ? [
          {
            key: 'action',
            label: (
              <>
                操作 <span className="text-fg">{actionLabel(action)}</span>
              </>
            ),
            clear: () => changeAction(''),
          },
        ]
      : []),
    ...(resource
      ? [
          {
            key: 'resource',
            label: (
              <>
                对象 <span className="text-fg">{resourceLabel(resource)}</span>
              </>
            ),
            clear: () => changeResource(''),
          },
        ]
      : []),
  ];

  useTableHotkeys({
    rows: view.flat,
    rowId: (row) => row.id,
    activeId,
    setActiveId: (id) => {
      setActiveId(id);
      if (selected) setSelected(rows.find((row) => row.id === id) ?? null);
    },
    onOpen: setSelected,
    searchRef,
  });

  return (
    <PageContainer
      crumbs={[{ label: '系统管理' }, { label: '操作审计' }]}
      scroll={false}
      title="操作审计"
      description="只记录核心变更与敏感操作，异步操作按实际执行结果更新；查询、上报和普通编辑不记录。"
      extra={
        query.data && (
          <span>
            当前条件下 <span className="text-fg-2 tnum">{total}</span> 条记录
          </span>
        )
      }
      tabs={
        <ViewTabs
          label="执行结果"
          value={tab}
          onChange={(next) => {
            setTab(next);
            setPage(1);
            setActiveId(null);
          }}
          views={tabs.map((t) => ({ ...t, count: t.id === tab && query.data ? total : undefined }))}
        />
      }
    >
      <div className="flex h-12 items-center gap-2 px-6 max-md:px-3">
        <TableSearch
          inputRef={searchRef}
          value={actorText}
          onChange={setActorText}
          label="搜索操作人"
          placeholder="操作人或账号 ID…"
          clearLabel="清除搜索"
        />

        <Menu
          entries={filterEntries}
          width={184}
          trigger={
            <button type="button" className={cn(toolbarChipClass, filterCount && 'bg-selected')}>
              <HugeiconsIcon aria-hidden="true" icon={ListFilter} className="size-3.5 text-fg-3" strokeWidth={1.75} />
              <span className="font-medium text-fg">筛选</span>
              {filterCount > 0 && <span className="text-fg-2 tnum">{filterCount}</span>}
            </button>
          }
        />

        <RangePicker
          value={range}
          onChange={(next) => {
            setRange(next);
            setPage(1);
          }}
        />

        <ActiveFilters filters={activeChips} removeLabel="移除筛选" />

        <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
        <IconButton label="刷新审计记录" title="刷新" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <HugeiconsIcon
            aria-hidden="true"
            icon={RotateCw}
            strokeWidth={1.5}
            className={cn(query.isFetching && !query.isPending && 'animate-spin')}
          />
        </IconButton>
      </div>

      <ManagementTable
        view={view}
        label="审计记录"
        fit
        rowId={(row) => row.id}
        rowLabel={(row) => `${actionLabel(row.action, row.details)} ${actorLabel(row.actor_name, row.actor_id)}`}
        rowMark={(row) => (
          <span
            aria-hidden="true"
            className={cn(
              'mx-auto block size-1.5 rounded-full',
              statuses[row.status] ? tintClasses[statuses[row.status].tint].fill : 'bg-fg-4',
            )}
          />
        )}
        state={
          query.isPending
            ? { kind: 'loading' }
            : query.error
              ? {
                  kind: 'error',
                  message: query.error.message,
                  onRetry: () => void query.refetch(),
                  retrying: query.isFetching,
                }
              : { kind: 'ready' }
        }
        empty={
          narrowed || tab !== 'all'
            ? {
                icon: SearchRemove,
                title: '没有符合条件的审计记录',
                description: '换个筛选条件，或清除筛选后再看。',
                action: (
                  <Button
                    variant="outline"
                    onClick={() => {
                      reset();
                      setTab('all');
                    }}
                  >
                    清除筛选
                  </Button>
                ),
              }
            : {
                icon: Calendar,
                title: '还没有审计记录',
                description: '账号、服务器、证书、设置等核心操作发生后会显示在这里。',
              }
        }
        sourceCount={total}
        onClearNarrowing={reset}
        activeId={detail?.id ?? activeId}
        onActivate={setActiveId}
        onOpen={setSelected}
        summary={
          <span className="flex items-center gap-2">
            <span>
              共 <span className="text-fg">{total}</span> 条
            </span>
            {total > PAGE_SIZE && (
              <span className="flex items-center gap-1">
                <IconButton
                  size="xs"
                  label="上一页"
                  disabled={page <= 1 || query.isFetching}
                  onClick={() => setPage((p) => p - 1)}
                >
                  <HugeiconsIcon icon={ChevronLeft} strokeWidth={1.75} aria-hidden="true" />
                </IconButton>
                <span className="text-fg-2">
                  {page} / {pages}
                </span>
                <IconButton
                  size="xs"
                  label="下一页"
                  disabled={page >= pages || query.isFetching}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <HugeiconsIcon icon={ChevronRight} strokeWidth={1.75} aria-hidden="true" />
                </IconButton>
              </span>
            )}
          </span>
        }
      />

      {detail && <AuditDetail event={detail} onClose={() => setSelected(null)} />}
    </PageContainer>
  );
}
