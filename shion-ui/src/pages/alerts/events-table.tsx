import {
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  Notification01Icon as Notification,
  SearchRemoveIcon as SearchRemove,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { listAlertEventsApi } from '@/apis/alerts';
import { StatusDot } from '@/components/display/cells';
import { SelectMenu } from '@/components/form/controls';
import { type DataColumn, useDataView } from '@/components/table/hooks/use-data-view';
import { ManagementTable } from '@/components/table/management-table';
import { IconButton } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import type { AlertEvent, MetricCatalog } from '@/services/alerts/model';
import type { ClientAsset } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { formatDuration } from '@/services/tasks/model';
import { formatDateTime, relativeTime } from '@/utils/format';
import { metricIcon, ValueText } from './meta';
import { eventStatusMeta, metricName, metricUnit } from './model';

const PAGE_SIZE = 50;
type StatusFilter = 'all' | 'firing' | 'recovered' | 'closed';

const shortTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function columns(metrics?: MetricCatalog): DataColumn<AlertEvent>[] {
  return [
    {
      id: 'rule',
      label: '规则',
      locked: true,
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          <HugeiconsIcon
            icon={metricIcon(row.metric)}
            className="size-3.5 shrink-0 text-fg-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate text-fg">{row.rule_name}</span>
          <span className="truncate text-12 text-fg-3 max-xl:hidden">{metricName(metrics, row.metric)}</span>
        </span>
      ),
    },
    {
      id: 'status',
      label: '状态',
      width: 110,
      cell: (row) => {
        const m = eventStatusMeta[row.status];
        return m ? <StatusDot tint={m.tint} label={m.label} pulse={m.pulse} hollow={m.hollow} /> : row.status;
      },
    },
    {
      id: 'client',
      label: '节点',
      width: 160,
      cell: (row) => <span className="block truncate text-fg-2">{row.client_name}</span>,
    },
    {
      id: 'value',
      label: '触发值',
      width: 110,
      cell: (row) => (
        <ValueText
          value={row.value}
          unit={metricUnit(metrics, row.metric)}
          className={cn('block truncate', row.status === 'firing' ? 'text-rose' : 'text-fg-2')}
        />
      ),
    },
    {
      id: 'time',
      label: '开始时间',
      width: 130,
      cell: (row) => (
        <span
          className="block truncate text-fg-2 tnum"
          title={`${formatDateTime(row.created_at)} · ${relativeTime(row.created_at)}`}
        >
          {shortTime.format(new Date(row.created_at))}
        </span>
      ),
    },
    {
      id: 'duration',
      label: '持续',
      width: 120,
      cell: (row) => (
        <span
          className="block truncate text-fg-3 tnum"
          title={row.closed_at ? `结束于 ${formatDateTime(row.closed_at)}` : '尚未结束'}
        >
          {formatDuration(row.created_at, row.closed_at)}
        </span>
      ),
    },
  ];
}

/** 告警记录页签：服务端分页（每页 50 条），按状态与节点筛选，点击行查看告警详情。 */
export function EventsTable({
  metrics,
  clients,
  onOpen,
}: {
  metrics?: MetricCatalog;
  clients: ClientAsset[];
  onOpen: (event: AlertEvent) => void;
}) {
  const [status, setStatus] = useState<StatusFilter>('all');
  const [clientId, setClientId] = useState('');
  const [page, setPage] = useState(1);
  const [activeId, setActiveId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: queryKeys.alerts.eventList(status, clientId, page),
    queryFn: ({ signal }) =>
      listAlertEventsApi(
        {
          page,
          size: PAGE_SIZE,
          ...(status === 'all' ? {} : { status }),
          ...(clientId ? { client_id: clientId } : {}),
        },
        signal,
      ),
    refetchInterval: 15_000,
    placeholderData: (previous) => previous,
  });
  const rows = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const narrowed = status !== 'all' || Boolean(clientId);
  const view = useDataView({
    rows,
    columns: columns(metrics),
    storageKey: 'shion.alerts.events.columns.v1',
    searchText: () => '',
    defaultSort: { key: 'time', dir: 'desc' },
  });

  const reset = () => {
    setStatus('all');
    setClientId('');
    setPage(1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 py-2.5 max-md:px-3">
        <SegmentFilter
          label="告警状态"
          value={status}
          onChange={(next) => {
            setStatus(next);
            setPage(1);
          }}
          options={[
            { value: 'all', label: '全部' },
            { value: 'firing', label: '告警中' },
            { value: 'recovered', label: '已恢复' },
            { value: 'closed', label: '已关闭' },
          ]}
        />
        <SelectMenu
          ariaLabel="节点"
          value={clientId}
          onChange={(next) => {
            setClientId(next);
            setPage(1);
          }}
          className="w-44"
          contentClassName="max-h-80"
          options={[{ value: '', label: '全部节点' }, ...clients.map((c) => ({ value: c.id, label: c.name }))]}
        />
      </div>
      <ManagementTable
        fit
        view={view}
        label="告警记录"
        rowId={(row) => row.id}
        rowLabel={(row) => `${row.rule_name} ${row.client_name}`}
        rowMark={(row) => {
          const tint = eventStatusMeta[row.status]?.tint;
          return (
            <span
              aria-hidden="true"
              className={cn('mx-auto block size-1.5 rounded-full', tint ? tintClasses[tint].fill : 'bg-fg-4')}
            />
          );
        }}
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
          narrowed
            ? { icon: SearchRemove, title: '没有符合条件的告警记录', description: '换个状态或节点再看。' }
            : {
                icon: Notification,
                title: '还没有告警记录',
                description: '规则触发后，开始、恢复与关闭都会记录在这里。',
              }
        }
        sourceCount={total}
        onClearNarrowing={reset}
        activeId={activeId}
        onActivate={setActiveId}
        onOpen={onOpen}
        summary={
          <span className="flex items-center gap-2">
            <span>
              共 <span className="text-fg tnum">{total}</span> 条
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
                <span className="text-fg-2 tnum">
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
    </div>
  );
}
