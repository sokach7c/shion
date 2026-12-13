import { Cancel01Icon as Close, Search01Icon as Search } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { getXraySpeedHistoryApi } from '@/apis/monitoring';
import { Loader } from '@/components/motion/loader';
import { IconButton } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { cityStats, regionSummary, todayHours } from '@/pages/dashboard/cities';
import { CityPanel } from '@/pages/dashboard/city-panel';
import { LatencyCard } from '@/pages/dashboard/fleet-cards';
import { Globe, useClientLocation } from '@/pages/dashboard/globe';
import { KpiStrip } from '@/pages/dashboard/kpi-strip';
import { NetworkCard, type NetworkData, type NetworkView } from '@/pages/dashboard/network-charts';
import { dailyTraffic, dailyXray, fleetSummary, hourBandwidth, planSummary } from '@/pages/dashboard/stats';
import { FIRING_LIMIT } from '@/services/alerts/model';
import { firingAlertsQuery } from '@/services/alerts/queries';
import { historyRefetch } from '@/services/clients/monitoring';
import { clientHistory, clientTraffic, useLiveClientsState } from '@/services/clients/queries';
import { usePlans } from '@/services/plans/queries';
import { queryKeys } from '@/services/query-keys';

/** 地球左下角的读图说明。 */
function Legend() {
  const row = 'flex items-center gap-2';
  return (
    <div className="pointer-events-none absolute bottom-4 left-4 flex w-52 flex-col gap-2 rounded-control bg-raised/85 p-3 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)] backdrop-blur max-md:hidden">
      <span className="mono-label text-fg-3">读图说明</span>
      <span className={row}>
        <span aria-hidden className="flex w-5 items-center gap-0.5">
          <span className="size-1 rounded-full bg-fg" />
          <span className="size-2 rounded-full bg-fg" />
        </span>
        圆点大小 · 实时带宽
      </span>
      <span className={row}>
        <span aria-hidden className="relative h-px w-5 bg-fg-3">
          <span className="absolute top-1/2 right-0 h-0.5 w-2 -translate-y-1/2 rounded-full bg-accent" />
        </span>
        飞线 · 起点到节点城市
      </span>
      <span className={row}>
        <span aria-hidden className="flex w-5 justify-center">
          <span className="size-3 rounded-full border border-dashed border-amber" />
        </span>
        虚线环 · 高负载或离线
      </span>
      <span className={row}>
        <span aria-hidden className="flex w-5 justify-center">
          <span className="size-2 rounded-full bg-rose ring-3 ring-rose/30" />
        </span>
        红点 · 节点有进行中告警
      </span>
      <span className={row}>
        <span aria-hidden className="flex w-5 justify-center">
          <span className="size-2 rounded-full bg-accent" />
        </span>
        橙点 · 飞线起点
      </span>
    </div>
  );
}

/**
 * 仪表盘：KPI 条 → 点阵地球（三网目标起点到各节点城市的飞线、城市详情与今日时间轴）
 * → 全网流量与三网质量。告警在页头显示总数，并在地球与城市面板中标注到所在城市。
 * 数据复用各管理页的查询缓存；飞线起点按系统设置中的三网目标省份定位，未配置时默认上海。
 */
export default function DashboardPage() {
  const live = useLiveClientsState();
  const servers = live.clients;
  const { plans, users, userPlans: assignments } = usePlans(5000).data;
  const { origin } = useClientLocation();
  const [view, setView] = useState<NetworkView>('bandwidth');
  // 24 小时网卡流量：5 分钟增量（与客户端详情共用缓存）；同时用于今日时间轴与城市今日流量
  const daily = useQueries({
    queries: servers.map((server) => ({
      queryKey: queryKeys.clients.trafficRange(server.id, '24h'),
      queryFn: ({ signal }: { signal: AbortSignal }) => clientTraffic(server.id, '24h', signal),
      refetchInterval: historyRefetch('24h'),
    })),
  });
  // 近 1 小时 1 分钟均值：带宽曲线、迷你图与「较 1 小时均值」
  const hour = useQueries({
    queries: servers.map((server) => ({
      queryKey: queryKeys.clients.history(server.id, '1h'),
      queryFn: ({ signal }: { signal: AbortSignal }) => clientHistory(server.id, '1h', signal),
      refetchInterval: historyRefetch('1h'),
    })),
  });
  // Xray 入站 24 小时增量：只在切到该视图时加载
  const xray = useQueries({
    queries: servers.map((server) => ({
      queryKey: queryKeys.clients.xraySpeed(server.id, '24h'),
      queryFn: ({ signal }: { signal: AbortSignal }) => getXraySpeedHistoryApi(server.id, '24h', signal),
      refetchInterval: historyRefetch('24h'),
      enabled: view === 'xray',
    })),
  });
  const firing = useQuery({ ...firingAlertsQuery(), refetchInterval: 30_000 });
  const alerts = firing.data?.items ?? [];
  const alertsCapped = (firing.data?.total ?? 0) > FIRING_LIMIT;

  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [resetSignal, setResetSignal] = useState(0);

  const fleet = fleetSummary(servers);
  const planStats = planSummary(plans, users, assignments);
  const bandwidth = hourBandwidth(hour.map((query) => query.data?.points ?? []));
  // 无采样的分钟保持 null，不当作 0
  const sparkline = bandwidth.map((row) =>
    row.netIn === null && row.netOut === null ? null : (row.netIn ?? 0) + (row.netOut ?? 0),
  );

  const traffic = new Map(servers.map((server, index) => [server.id, daily[index]?.data?.traffic ?? []]));
  const rates = new Map(servers.map((server, index) => [server.id, hour[index]?.data?.points ?? []]));
  // 进行中告警按客户端计数，地球与城市面板据此标注；读取失败时为未知，不当作无告警。
  const firingByClient = firing.data ? new Map<string, number>() : null;
  for (const event of alerts)
    if (event.client_id && firingByClient)
      firingByClient.set(event.client_id, (firingByClient.get(event.client_id) ?? 0) + 1);
  const cities = cityStats(servers, origin.at, traffic, rates, firingByClient);
  const regions = regionSummary(cities);
  const timeline = todayHours(daily.map((query) => query.data?.traffic ?? []));

  const keyword = search.trim().toLowerCase();
  const shown = cities.filter(
    (city) =>
      !keyword ||
      [city.city, city.country, ...city.servers.map((server) => server.name)].some((text) =>
        text.toLowerCase().includes(keyword),
      ),
  );
  const visible = new Set(shown.map((city) => city.key));
  const city = cities.find((item) => item.key === selected) ?? null;
  const total = {
    rate: shown.reduce((sum, item) => sum + item.rate, 0),
    today: timeline.hours.some((value) => value !== null)
      ? timeline.hours.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null,
    online: fleet.byStatus.online + fleet.byStatus.warning,
    servers: servers.length,
    trend: sparkline,
  };

  const trafficRows = dailyTraffic(daily.map((query) => query.data?.traffic ?? []));
  const pending = (queries: { isPending: boolean }[]) =>
    queries.length > 0 && queries.every((query) => query.isPending);
  const retry = (queries: { isError: boolean; refetch: () => unknown }[]) => () => {
    for (const query of queries) if (query.isError) void query.refetch();
  };
  const inbound = dailyXray(xray.map((query) => query.data));
  const network: Record<NetworkView, NetworkData> = {
    bandwidth: {
      rows: bandwidth,
      incomplete: hour.some((query) => !query.data || query.data.incomplete),
      loading: pending(hour),
      error: hour.some((query) => query.isError),
      onRetry: retry(hour),
    },
    traffic: {
      rows: trafficRows,
      incomplete: daily.some((query) => !query.data || query.data.incomplete),
      loading: pending(daily),
      error: daily.some((query) => query.isError),
      onRetry: retry(daily),
    },
    xray: {
      rows: inbound.rows,
      incomplete: inbound.incomplete,
      loading: pending(xray),
      error: xray.some((query) => query.isError),
      onRetry: retry(xray),
    },
  };

  const reset = () => {
    setSelected(null);
    setSearch('');
    setResetSignal((value) => value + 1);
  };

  return (
    <PageContainer
      crumbs={[{ label: '仪表盘' }]}
      title="仪表盘"
      description="访问位置到各节点城市的实时流量与三网质量；趋势来自历史聚合，缺失时段保持空白。"
      extra={
        <span className="flex items-center gap-3" aria-live="polite">
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-1.5 live-dot rounded-full bg-teal" />
            实时 · {fleet.reporting} 台上报中
          </span>
          {firing.isError ? (
            <span className="text-amber" title={firing.error.message}>
              告警状态未知
            </span>
          ) : (
            firing.data && (
              <Link
                to="/system/alerts"
                className={cn(
                  'flex items-center gap-1.5 rounded-pill px-2 py-0.5 transition-colors hover:bg-hover',
                  alerts.length ? 'text-rose' : 'text-fg-3',
                )}
              >
                <span aria-hidden className={cn('size-1.5 rounded-full', alerts.length ? 'bg-rose' : 'bg-fg-4')} />
                {alerts.length ? `${alerts.length}${alertsCapped ? '+' : ''} 条告警` : '无进行中告警'}
              </Link>
            )
          )}
        </span>
      }
    >
      <div className="flex flex-col gap-4 px-6 pt-1 pb-12 max-md:px-3">
        {live.error && (
          <p className="rounded-card bg-rose/[0.06] px-4 py-3 text-13 text-rose">客户端列表加载失败：{live.error}</p>
        )}
        <KpiStrip fleet={fleet} plans={planStats} servers={servers} bandwidth={sparkline} />

        <section
          aria-label="全球流量"
          className="flex rise-in flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
        >
          <h2 className="border-b border-line-subtle px-4 py-3 text-13 font-medium text-fg">全球流量</h2>
          <div className="grid lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="flex min-w-0 flex-col">
              <div className="relative h-[700px] bg-surface max-lg:h-[560px] max-md:h-[420px]">
                {live.loading ? (
                  <div className="grid h-full place-items-center">
                    <Loader label="正在加载客户端" />
                  </div>
                ) : (
                  <Globe
                    cities={cities}
                    visible={visible}
                    origin={origin}
                    selected={selected}
                    onSelect={setSelected}
                    resetSignal={resetSignal}
                  />
                )}
                <div className="absolute top-3 left-4 flex items-center gap-2">
                  <IconInput
                    icon={Search}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索城市、国家或客户端"
                    aria-label="搜索城市、国家或客户端"
                    className="w-56 bg-raised/85 backdrop-blur max-sm:w-44"
                  />
                  {city && (
                    <span className="flex h-8 items-center gap-1 rounded-control bg-raised/85 pr-1 pl-2.5 text-12 text-fg shadow-[inset_0_0_0_1px_var(--line)] backdrop-blur">
                      <span className="text-fg-3">显示</span>
                      {city.city}
                      <IconButton size="xs" label="取消选中" onClick={() => setSelected(null)}>
                        <HugeiconsIcon icon={Close} strokeWidth={1.75} />
                      </IconButton>
                    </span>
                  )}
                </div>
                <Legend />
                {!live.loading && servers.length > 0 && cities.length === 0 && (
                  <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-12 text-fg-3">
                    客户端都没有经纬度，补充坐标后会出现在地球上
                  </p>
                )}
                {!live.loading && servers.length === 0 && !live.error && (
                  <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-12 text-fg-3">
                    尚未接入客户端
                  </p>
                )}
                {cities.length > 0 && shown.length === 0 && (
                  <p className="absolute inset-x-0 top-1/2 flex flex-col items-center gap-1 text-12 text-fg-3">
                    没有匹配的城市
                    <button type="button" onClick={reset} className="text-fg underline-offset-4 hover:underline">
                      重置视图
                    </button>
                  </p>
                )}
              </div>
            </div>
            <aside
              aria-label={city ? `${city.city} 详情` : '城市排行'}
              className="relative min-h-0 border-line-subtle max-lg:border-t lg:border-l"
            >
              <div className="lg:absolute lg:inset-0">
                <CityPanel
                  cities={city ? cities : shown}
                  city={city}
                  total={total}
                  regions={regions}
                  firing={firingByClient}
                  onSelect={setSelected}
                />
              </div>
            </aside>
          </div>
        </section>

        <div className="grid gap-4 xl:grid-cols-3">
          <NetworkCard view={view} onView={setView} data={network[view]} className="xl:col-span-2" />
          <LatencyCard servers={servers} fleet={fleet} />
        </div>
      </div>
    </PageContainer>
  );
}
