import {
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  AlertCircleIcon as CircleAlert,
  Clock01Icon as Clock,
  CreditCardIcon as CreditCard,
  LogInIcon as LogIn,
  PackageCheckIcon as PackageCheck,
  PlugZapIcon as PlugZap,
  RotateCwIcon as RotateCw,
  Settings02Icon as Settings2,
  ShieldCheckIcon as ShieldCheck,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { listRecordsApi } from '@/apis/infrastructure';
import { LoadingText } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Button, IconButton } from '@/components/ui/button';
import { type Tint, tintClasses } from '@/constants/tint';
import { ActorAvatar, useActorAvatars } from '@/features/account/actor-avatar';
import { cn } from '@/lib/utils';
import { OverviewCard } from '@/pages/clients/detail/overview-card';
import { actionLabel } from '@/services/audit';
import type { ClientEvent, ClientEventKind } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { formatDate, formatDateTime } from '@/utils/format';

const kindMeta: Record<
  ClientEventKind,
  {
    icon: IconSvgElement;
    tint: Tint | null;
  }
> = {
  alert: {
    icon: TriangleAlert,
    tint: 'amber',
  },
  recover: {
    icon: ShieldCheck,
    tint: 'teal',
  },
  reboot: {
    icon: RotateCw,
    tint: 'sky',
  },
  billing: {
    icon: CreditCard,
    tint: 'violet',
  },
  login: {
    icon: LogIn,
    tint: null,
  },
  deploy: {
    icon: PackageCheck,
    tint: 'lime',
  },
  offline: {
    icon: PlugZap,
    tint: 'rose',
  },
  config: {
    icon: Settings2,
    tint: null,
  },
};
function EventRow({ event, last, avatars }: { event: TimelineEvent; last: boolean; avatars: Map<string, string> }) {
  const meta = kindMeta[event.kind];
  const Icon = meta.icon;
  const { log } = event;
  const status = statusMeta[log.status] ?? {
    label: log.status,
    className: 'text-fg-3',
  };
  const failed = log.status === 'failed';
  const name = log.actor_name || '系统';
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span aria-hidden className="absolute top-7 bottom-0.5 left-3 w-px bg-line-subtle" />}
      <span
        aria-hidden
        className={cn(
          'inline-flex size-6 shrink-0 items-center justify-center rounded-control ring-1 ring-current/20 ring-inset',
          meta.tint ? cn(tintClasses[meta.tint].soft, tintClasses[meta.tint].text) : 'bg-inset text-fg-3',
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={Icon} className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline justify-between gap-4">
          <p
            className={cn('min-w-0 truncate text-13 leading-6 font-medium', failed ? 'text-amber' : 'text-fg')}
            title={log.action}
          >
            {event.title}
          </p>
          <time className="shrink-0 font-mono text-11 text-fg-3 tabular-nums">{event.time}</time>
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-12 text-fg-2">
          <ActorAvatar actorId={log.actor_id} name={name} avatars={avatars} size={16} />
          <span className="truncate">{name}</span>
          <span aria-hidden="true" className="text-fg-4">
            ·
          </span>
          <span className={cn('inline-flex shrink-0 items-center gap-1', status.className, failed && 'font-medium')}>
            {failed && <HugeiconsIcon icon={TriangleAlert} className="size-3" strokeWidth={2} aria-hidden="true" />}
            {status.label}
          </span>
        </p>
      </div>
    </li>
  );
}
const PAGE_SIZE = 15;
type Log = {
  id: string;
  action: string;
  status: string;
  actor_id: string | null;
  actor_name: string;
  details?: Record<string, unknown> | null;
  created_at: string;
};
const statusMeta: Record<
  string,
  {
    label: string;
    className: string;
  }
> = {
  succeeded: {
    label: '已完成',
    className: 'text-fg-3',
  },
  failed: {
    label: '失败',
    className: 'text-amber',
  },
  pending: {
    label: '执行中',
    className: 'text-sky',
  },
  unknown: {
    label: '结果待确认',
    className: 'text-fg-3',
  },
};
function toEvent(row: Log): ClientEvent & {
  log: Log;
} {
  const failed = row.status === 'failed';
  return {
    id: row.id,
    kind: failed ? 'alert' : 'config',
    time: formatDateTime(row.created_at),
    title: actionLabel(row.action, row.details),
    detail: '',
    source: 'manual',
    log: row,
  };
}
type TimelineEvent = ReturnType<typeof toEvent>;

/** 按日期分组（页内）。 */
function groupByDay(rows: Log[]): {
  label: string;
  events: TimelineEvent[];
}[] {
  const days = new Map<string, TimelineEvent[]>();
  for (const row of rows) {
    const label = formatDate(row.created_at, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    });
    days.set(label, [...(days.get(label) ?? []), toEvent(row)]);
  }
  return [...days].map(([label, events]) => ({
    label,
    events,
  }));
}

/** 事件时间线（Companies 时间线同款）：客户端核心操作记录，每页 15 条，按天分组。 */
export function ClientTimeline({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const logs = useQuery({
    queryKey: queryKeys.clients.events(id, page),
    queryFn: ({ signal }) =>
      listRecordsApi<Log>('/logs', page, signal, {
        resource: 'clients',
        target_id: id,
        size: String(PAGE_SIZE),
      }),
    placeholderData: keepPreviousData,
    refetchInterval: 30000,
  });
  const total = logs.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const days = groupByDay(logs.data?.items ?? []);
  const avatars = useActorAvatars();
  const from = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(total, page * PAGE_SIZE);
  return (
    <OverviewCard
      title="事件"
      count={total}
      actions={
        total > PAGE_SIZE && (
          <nav aria-label="事件分页" className="flex items-center gap-1 text-12 text-fg-3">
            <span className="mr-1 tnum max-sm:hidden">
              第 {from}–{to} 条
            </span>
            <IconButton
              size="xs"
              label="上一页"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <HugeiconsIcon aria-hidden="true" icon={ChevronLeft} strokeWidth={1.75} />
            </IconButton>
            <span className="min-w-10 text-center tnum">
              {page} / {pages}
            </span>
            <IconButton
              size="xs"
              label="下一页"
              disabled={page >= pages}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
            >
              <HugeiconsIcon aria-hidden="true" icon={ChevronRight} strokeWidth={1.75} />
            </IconButton>
          </nav>
        )
      }
    >
      <div
        className={cn('flex flex-col gap-4 transition-opacity', logs.isPlaceholderData && 'opacity-60')}
        aria-busy={logs.isFetching}
      >
        {logs.isPending ? (
          <LoadingText className="justify-center px-1 py-6 text-13">正在加载事件…</LoadingText>
        ) : logs.error ? (
          <EmptyState
            size="sm"
            framed={false}
            tone="danger"
            icon={CircleAlert}
            description="事件加载失败"
            action={
              <Button size="xs" variant="outline" onClick={() => void logs.refetch()}>
                重试
              </Button>
            }
          />
        ) : days.length === 0 ? (
          <EmptyState size="sm" framed={false} icon={Clock} description="暂无事件。" />
        ) : (
          days.map((day) => (
            <div key={day.label} className="flex flex-col gap-3">
              <h3 className="flex items-center gap-3 text-12 font-medium text-fg-2">
                <span className="rounded-pill bg-inset px-2 py-0.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                  {day.label}
                </span>
                <span aria-hidden className="h-px flex-1 bg-line-subtle" />
                <span className="font-normal text-fg-3 tnum">{day.events.length} 条</span>
              </h3>
              <ol className="flex flex-col">
                {day.events.map((event, index) => (
                  <EventRow key={event.id} event={event} avatars={avatars} last={index === day.events.length - 1} />
                ))}
              </ol>
            </div>
          ))
        )}
      </div>
    </OverviewCard>
  );
}
