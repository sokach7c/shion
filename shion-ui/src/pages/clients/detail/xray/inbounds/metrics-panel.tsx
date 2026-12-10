import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { getXrayMetricSummaryApi } from '@/apis/xray';
import { seriesColor } from '@/components/charts/charts';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MetricHistory } from '@/pages/clients/detail/xray/inbounds/metrics-history';
import { xrayMetricStatuses } from '@/services/monitoring/model';
import { useMonitoringInterval } from '@/services/monitoring/queries';
import { queryKeys } from '@/services/query-keys';
import { formatBytes } from '@/utils/format';

export { xrayMetricStatuses };

/** Xray 入站指标汇总（按页面刷新周期读取）；列表各行与展开面板共用同一查询缓存。 */
export function useXrayMetricSummary(id: string, poll = true) {
  const interval = useMonitoringInterval(poll);
  return useQuery({
    queryKey: queryKeys.xrayMetrics.summary(id),
    queryFn: ({ signal }) => getXrayMetricSummaryApi(id, signal),
    refetchInterval: poll ? interval : false,
    refetchIntervalInBackground: false,
    staleTime: interval,
  });
}

function useInboundMetric(id: string, editorId: string) {
  const query = useXrayMetricSummary(id, false);
  const item = query.data?.items.find((i) => i.scope === 'inbound' && i.editor_id === editorId);
  return { query, item };
}

/** 入站列表的实时速率单元格：下载 / 上传两行；未发布、未采样或采集异常时显示状态。 */
export function InboundRate({ id, editorId, dimmed }: { id: string; editorId: string; dimmed?: boolean }) {
  const { query, item } = useInboundMetric(id, editorId);
  if (item?.status !== 'ok' || item.uplink_rate === null || item.downlink_rate === null) {
    const label = query.isPending
      ? '…'
      : query.isError
        ? '加载失败'
        : item
          ? (xrayMetricStatuses[item.status] ?? '未知')
          : '待发布';
    return (
      <span
        className="block truncate text-12 text-fg-3"
        title={item ? (xrayMetricStatuses[item.status] ?? item.status) : '发布后开始采样'}
      >
        {label}
      </span>
    );
  }
  const down = Number(item.downlink_rate) > 0;
  const up = Number(item.uplink_rate) > 0;
  return (
    <span
      className={cn('flex flex-col font-mono text-11 leading-4 tnum', dimmed && 'opacity-60')}
      title="实时速率（下载 / 上传）"
    >
      <RateLine arrow="↓" value={item.downlink_rate} color={down ? seriesColor('in') : undefined} />
      <RateLine arrow="↑" value={item.uplink_rate} color={up ? seriesColor('out') : undefined} />
    </span>
  );
}

/** 单方向速率：有流量时使用与速度曲线一致的方向色，空闲时为弱化文字色。 */
function RateLine({ arrow, value, color }: { arrow: string; value: string; color?: string }) {
  return (
    <span className={cn('truncate', !color && 'text-fg-3')} style={color ? { color } : undefined}>
      {arrow} {formatBytes(value)}/s
    </span>
  );
}

/** 展开详情中的入站速度面板；未发布或采集对象未就绪时显示说明。 */
export function InboundTrafficPanel({ id, editorId }: { id: string; editorId: string }) {
  const { query, item } = useInboundMetric(id, editorId);
  if (item)
    return (
      <div className="flex w-full min-w-0 flex-col gap-4">
        <MetricHistory id={id} item={item} />
        <Link
          className="text-12 text-accent underline underline-offset-4"
          to={`/analytics?client=${id}&inbound=${item.id}`}
        >
          在数据分析中查看用户速度与流量
        </Link>
      </div>
    );
  return (
    <div className="flex items-center justify-between gap-3 rounded-card bg-raised px-4 py-3 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      {query.isPending ? (
        <LoadingText>正在加载速度…</LoadingText>
      ) : query.isError ? (
        <>
          <span role="alert" className="text-rose">
            速度加载失败
          </span>
          <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
            重试
          </Button>
        </>
      ) : (
        <span>入站尚未发布或尚未采样；发布后且系统设置开启「Xray 总量」采集时显示速度曲线。</span>
      )}
    </div>
  );
}
