import {
  ChevronRightIcon as ChevronRight,
  Location01Icon as Location,
  RefreshCwIcon as RefreshCw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { listSourceIPsApi, releaseSourceIPApi } from '@/apis/plans';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { HelpPopover } from '@/components/feedback/help-popover';
import { LoadingText } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import type { IPFilter } from '@/services/plans/model';
import { queryKeys } from '@/services/query-keys';

/** 已绑定来源 IP（授权详情信息列表中的一行）：展开时才向 Agent 查询；数量为全部绑定，列表按地址分页。 */
export function SourceBindings({
  user,
  inbound,
  limit,
  filter,
}: {
  user: string;
  inbound: string;
  limit: number;
  filter: IPFilter;
}) {
  const headingId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [after, setAfter] = useState('');
  const query = useQuery({
    queryKey: queryKeys.plans.sourceIPs(user, inbound, after),
    queryFn: ({ signal }) => listSourceIPsApi(user, inbound, after, signal),
    enabled: open,
    retry: false,
  });
  const release = useMutation({
    mutationFn: (binding: string) => releaseSourceIPApi(user, inbound, binding),
    onSuccess: () => query.refetch(),
  });
  const data = query.data;
  const applied =
    data?.confirmed &&
    data.ip_limit === limit &&
    data.ip_filter?.mode === filter.mode &&
    JSON.stringify(data.ip_filter.entries) === JSON.stringify(filter.entries);
  const needsAgentUpgrade = !data?.source_geoip && filter.entries.some((item) => item.startsWith('geoip:'));
  const problem = data?.missing_geoip
    ? `节点无法加载 ${data.missing_geoip}，请检查 GeoIP 数据文件和分类`
    : needsAgentUpgrade
      ? '需升级 Agent 以应用 GeoIP 名单'
      : null;
  const loading = query.isFetching && (query.isPending || query.isError);
  const ready = open && !loading && !query.isError && data;
  const status: { label: string; dot: string; text: string } | null = !ready
    ? null
    : data.missing_geoip
      ? { label: '规则异常', dot: 'bg-rose', text: 'text-rose' }
      : needsAgentUpgrade
        ? { label: '需升级', dot: 'bg-amber', text: 'text-amber' }
        : applied
          ? { label: '已生效', dot: 'bg-teal', text: 'text-fg-2' }
          : { label: '等待应用', dot: 'bg-amber', text: 'text-amber' };
  const ratio = ready && limit > 0 ? Math.min(1, data.count / limit) : 0;
  const meterTint: Tint = ratio >= 1 ? 'rose' : ratio >= 0.8 ? 'amber' : 'teal';

  return (
    // 授权详情信息列表（dl）中的整行：dt / dd 直接排在网格里，展开后的地址列表是同一组的最后一个 dd。
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] bg-raised sm:col-span-2">
      <dt id={headingId} className="col-start-1 row-start-1 flex items-center gap-0.5 pt-2 pl-3 text-11 text-fg-3">
        已绑定 IP
        <HelpPopover label="已绑定 IP 说明" align="end">
          每个用户在每个入站分别登记历史来源，断开连接仍占名额。解绑后释放名额，该地址再次连接时需要重新登记。
        </HelpPopover>
      </dt>
      <dd className="col-start-1 row-start-2 flex min-w-0 items-center gap-2 pb-2 pl-3 text-12 text-fg-2 tnum">
        <span className="truncate">
          {ready ? `${data.count} / ${limit || '不限'} 个` : `上限 ${limit ? `${limit} 个` : '不限'}`}
        </span>
        {status && (
          <span className={cn('inline-flex shrink-0 items-center gap-1.5', status.text)}>
            <span aria-hidden="true" className={cn('size-1.5 rounded-full', status.dot)} />
            {status.label}
          </span>
        )}
      </dd>
      <dd className="col-start-2 row-span-2 row-start-1 flex items-center gap-1 pr-1.5">
        {open && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="刷新已绑定 IP"
            title="刷新"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <HugeiconsIcon
              icon={RefreshCw}
              aria-hidden="true"
              className={cn(query.isFetching && 'animate-spin motion-reduce:animate-none')}
            />
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          className="text-fg-2"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-describedby={headingId}
          onClick={() => {
            setOpen(!open);
            setAfter('');
            release.reset();
          }}
        >
          {open ? '收起' : '查看'}
          <HugeiconsIcon
            icon={ChevronRight}
            className={cn('transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-90')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </Button>
      </dd>

      {open && (
        <dd
          id={panelId}
          className="col-span-2 flex flex-col gap-2.5 border-t border-line-subtle p-3"
          aria-live="polite"
        >
          {loading ? (
            <LoadingText className="py-2">正在查询 Agent…</LoadingText>
          ) : query.isError ? (
            <Notice
              tone="error"
              action={
                <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
                  重试
                </Button>
              }
            >
              状态未知 · {query.error.message}
            </Notice>
          ) : (
            ready && (
              <>
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-3 text-12 text-fg-3">
                    <span className="tnum">
                      <span className="font-medium text-fg">{data.count}</span> 个绑定
                      {limit > 0 ? ` · 剩余 ${Math.max(0, limit - data.count)} 个名额` : ' · 不限数量'}
                    </span>
                    {status && (
                      <span className={cn('inline-flex shrink-0 items-center gap-1.5', status.text)}>
                        <span aria-hidden="true" className={cn('size-1.5 rounded-full', status.dot)} />
                        {status.label}
                      </span>
                    )}
                  </div>
                  {limit > 0 && (
                    <div
                      role="progressbar"
                      aria-label="历史 IP 名额使用"
                      aria-valuemin={0}
                      aria-valuemax={limit}
                      aria-valuenow={Math.min(data.count, limit)}
                      className="h-1 overflow-hidden rounded-full bg-track"
                    >
                      <span
                        className={cn('block h-full rounded-full', tintClasses[meterTint].fill)}
                        style={{ width: `${ratio * 100}%` }}
                      />
                    </div>
                  )}
                </div>

                {problem && <Notice tone={data.missing_geoip ? 'error' : 'warn'}>{problem}</Notice>}

                {data.items.length ? (
                  <ul
                    aria-label="已绑定的来源 IP"
                    className="max-h-56 divide-y divide-line-subtle overflow-y-auto overscroll-contain rounded-control bg-inset/40 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
                  >
                    {data.items.map((item) => (
                      <li key={item.binding} className="flex min-h-9 items-center gap-2 py-1 pr-1 pl-3">
                        <code className="min-w-0 flex-1 truncate font-mono text-12 text-fg" title={item.address}>
                          {item.address}
                        </code>
                        <span className="shrink-0 text-11 text-fg-3">
                          {item.address.includes(':') ? 'IPv6' : 'IPv4'}
                        </span>
                        <ConfirmPopover
                          title={`解绑 ${item.address}？`}
                          description="释放名额后，该地址再次连接时需要重新登记。"
                          confirmText="解绑"
                          trigger={
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={release.isPending || query.isFetching}
                              className="text-fg-3 hover:bg-rose/10 hover:text-rose"
                            >
                              解绑
                            </Button>
                          }
                          onConfirm={() => release.mutateAsync(item.binding)}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState
                    size="sm"
                    icon={Location}
                    description={after ? '这一页没有更多地址。' : '暂无已绑定的来源 IP。'}
                  />
                )}

                {(after || data.more) && (
                  <div className="flex items-center justify-between gap-2">
                    <Button variant="ghost" size="xs" disabled={!after} onClick={() => setAfter('')}>
                      返回首页
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={!data.more}
                      onClick={() => setAfter(data.items[data.items.length - 1].address)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </>
            )
          )}
          {release.isError && (
            <p role="alert" className="text-12 text-rose">
              {release.error.message}
            </p>
          )}
        </dd>
      )}
    </div>
  );
}
