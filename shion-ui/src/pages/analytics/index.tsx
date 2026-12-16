import {
  ArrowUpRight01Icon as ArrowUpRight,
  ChartLineData02Icon as ChartLine,
  RefreshIcon as Refresh,
  ServerStack01Icon as ServerStack,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { getClientSummaryApi, type MonitoringWindow, monitoringWindowKey } from '@/apis/monitoring';
import { CountryFlag } from '@/components/display/country-flag';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { SelectMenu } from '@/components/form/controls';
import { Button, IconButton } from '@/components/ui/button';
import { TimeRangePicker } from '@/features/monitoring/time-range-picker';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { ClientView } from '@/pages/analytics/client-view';
import { TrafficPanel } from '@/pages/analytics/traffic-panel';
import { useClientList } from '@/services/clients/queries';
import { parseWindowParams, windowLabel } from '@/services/monitoring/history';
import { useMonitoringInterval } from '@/services/monitoring/queries';
import { queryKeys } from '@/services/query-keys';

/** 旧链接中表示「全部客户端」的取值，现回到默认客户端。 */
const LEGACY_ALL = 'all';

/**
 * 数据分析：按客户端查看监控观测。页头选择客户端与时间范围，依次为区间汇总、Xray 入站与用户流量、资源与网卡、
 * 三网质量；全网概览见仪表盘，按用户的流量见「用户订阅」。
 * 状态都在地址参数中（client、range / start+end、inbound、user），可直接分享与回退。
 */
export default function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const cache = useQueryClient();
  const window = parseWindowParams(params, '1h');
  const windowKey = monitoringWindowKey(window);
  const clients = useClientList(false);
  const interval = useMonitoringInterval();
  // 历史聚合按分钟更新，刷新不快于每分钟一次；自定义固定区间不自动轮询。
  const historyInterval = Math.max(60000, interval);
  const clientParam = params.get('client');
  // 未指定时默认首个客户端，客户端监控图表才有内容。
  const clientId = clientParam && clientParam !== LEGACY_ALL ? clientParam : (clients.data?.[0]?.id ?? '');
  const asset = clients.data?.find((client) => client.id === clientId);
  const summary = useQuery({
    queryKey: queryKeys.monitoring.summary(clientId, windowKey),
    queryFn: ({ signal }) => getClientSummaryApi(clientId, window, signal),
    enabled: !!asset,
    refetchInterval: window.kind === 'preset' ? historyInterval : false,
    refetchIntervalInBackground: false,
    staleTime: 30000,
  });

  function update(values: Record<string, string | null>) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        // 旧链接中的视图参数已不再使用。
        next.delete('view');
        return next;
      },
      { replace: true },
    );
  }

  function setWindow(next: MonitoringWindow) {
    if (next.kind === 'preset') update({ range: next.range, start: null, end: null });
    else update({ range: null, start: next.start, end: next.end });
  }

  const userDetails = summary.data ? summary.data.user_details && summary.data.groups.xray : true;
  const updated = summary.dataUpdatedAt
    ? new Date(summary.dataUpdatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : null;

  let body: ReactNode;
  if (clients.isPending) body = <LoadingBlock label="正在加载客户端…" className="min-h-80" />;
  else if (clients.isError)
    body = (
      <Notice
        tone="error"
        title="客户端加载失败"
        action={
          <Button size="xs" variant="outline" onClick={() => void clients.refetch()}>
            重试
          </Button>
        }
      >
        {clients.error.message}
      </Notice>
    );
  else if (!clients.data?.length)
    body = <EmptyState icon={ChartLine} title="暂无客户端" description="添加客户端并开启监控后查看分析图表。" />;
  else if (!asset)
    body = (
      <EmptyState
        icon={ServerStack}
        title="客户端不存在"
        description="该客户端可能已被删除，请重新选择。"
        action={
          <Button variant="outline" onClick={() => update({ client: null, inbound: null, user: null })}>
            重新选择
          </Button>
        }
      />
    );
  else
    body = (
      <>
        {summary.isError && (
          <Notice
            tone="error"
            title="区间汇总加载失败"
            action={
              <Button size="xs" variant="outline" onClick={() => void summary.refetch()}>
                重试
              </Button>
            }
          >
            {summary.error.message}
          </Notice>
        )}
        <ClientView
          key={clientId}
          clientId={clientId}
          window={window}
          interval={historyInterval}
          summary={summary.data}
        >
          <TrafficPanel
            key={`${windowKey}:${clientId}`}
            clientId={clientId}
            window={window}
            interval={interval}
            historyInterval={historyInterval}
            // 汇总返回前不判断监控组开关，避免闪出「未开启」。
            xray={summary.data?.groups.xray ?? true}
            userDetails={userDetails}
            scope={{ inboundId: params.get('inbound') ?? '', userId: params.get('user') ?? '' }}
            onScope={(values) => {
              const next: Record<string, string | null> = {};
              if (values.inboundId !== undefined) next.inbound = values.inboundId || null;
              if (values.userId !== undefined) next.user = values.userId || null;
              update(next);
            }}
          />
        </ClientView>
      </>
    );

  return (
    <PageContainer
      crumbs={[{ label: '数据分析' }]}
      title="数据分析"
      description={`按客户端查看监控观测与用户流量，最长可选 365 天；当前为${windowLabel(window)}。观测流量与套餐计费用量分开核算。`}
      extra={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-12 text-fg-3 tnum max-sm:hidden" aria-live="polite">
            {updated ? `${updated} 更新` : ''}
          </span>
          <IconButton
            label="刷新分析数据"
            title="刷新分析数据"
            disabled={summary.isFetching}
            onClick={() => void cache.invalidateQueries({ queryKey: queryKeys.monitoring.all })}
          >
            <HugeiconsIcon
              aria-hidden="true"
              icon={Refresh}
              strokeWidth={1.75}
              className={cn(summary.isFetching && 'animate-spin motion-reduce:animate-none')}
            />
          </IconButton>
          {(clients.data?.length ?? 0) > 0 && (
            <SelectMenu
              ariaLabel="分析客户端"
              value={clientId}
              onChange={(value) => update({ client: value, inbound: null, user: null })}
              options={(clients.data ?? []).map((client) => ({
                value: client.id,
                label: (
                  <span className="flex min-w-0 items-center gap-2">
                    <CountryFlag country={client.country} className="size-3.5" />
                    <span className="truncate">{client.name}</span>
                  </span>
                ),
              }))}
              className="h-8 w-52 max-sm:w-40"
            />
          )}
          {asset && (
            <Link
              to={`/clients/${clientId}`}
              aria-label={`${asset.name} 的客户端详情`}
              title="客户端详情"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]"
            >
              <HugeiconsIcon aria-hidden="true" icon={ArrowUpRight} className="size-4" strokeWidth={1.75} />
            </Link>
          )}
          <TimeRangePicker value={window} onChange={setWindow} ariaLabel="分析时间范围" />
        </div>
      }
      bodyClassName="pb-10"
    >
      <div className="flex min-w-0 flex-col gap-4 px-6 pt-1 max-md:px-3">{body}</div>
    </PageContainer>
  );
}
