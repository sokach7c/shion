import { hourBandwidth, type Region, serviceRegions } from '@/pages/dashboard/stats';
import { isps } from '@/services/clients/display';
import type { Client, ClientStatus, Isp } from '@/services/clients/model';
import type { LngLat } from '@/services/geo/projection';

/**
 * 仪表盘地球视图的城市统计：按真实坐标聚合客户端（同 serviceRegions），
 * 叠加排名、带宽占比、今日流量与近 1 小时均值。缺失的采样保持未知，不当作 0。
 */

export type RegionKey = 'amer' | 'emea' | 'apac';
export const regionKeys: RegionKey[] = ['amer', 'emea', 'apac'];
export const regionLabels: Record<RegionKey, string> = { amer: '美洲', emea: '欧洲·中东·非洲', apac: '亚太' };

/** 按经度粗分三大区：美洲 -170°～-25°，欧洲·中东·非洲 -25°～60°，其余为亚太。 */
export function regionOf([lng]: LngLat): RegionKey {
  if (lng >= -170 && lng < -25) return 'amer';
  if (lng >= -25 && lng < 60) return 'emea';
  return 'apac';
}

export type Health = { label: string; tone: 'ok' | 'warn' | 'down' | 'idle' };
const healthOf: Record<ClientStatus, Health> = {
  online: { label: '正常', tone: 'ok' },
  warning: { label: '高负载', tone: 'warn' },
  maintenance: { label: '维护中', tone: 'warn' },
  offline: { label: '离线', tone: 'down' },
  disabled: { label: '已停用', tone: 'idle' },
  pending: { label: '待接入', tone: 'idle' },
};

export type City = Region & {
  region: RegionKey;
  rate: number;
  share: number;
  rank: number;
  online: number;
  /** 今日（本地零点起）网卡流量 GiB；没有任何采样时为 null */
  today: number | null;
  /** 近 1 小时平均带宽（Mbps）；没有采样时为 null */
  hourAvg: number | null;
  health: Health;
  /** 是否需要在地球上标出虚线环（高负载、维护或离线） */
  alert: boolean;
  /** 城市内各节点进行中的监控告警条数；告警状态读取失败时为 null（未知，不当作无告警） */
  firing: number | null;
  /** 近 1 小时每分钟合计带宽（Mbps），无采样的分钟为 null */
  trend: (number | null)[];
  /** 城市内各线路的最低延迟（ms） */
  isp: Record<Isp, number | null>;
};

type TrafficRow = { t: number; rx: number | null; tx: number | null };
type RateRow = { t: number; netIn: number | null; netOut: number | null };

const startOfToday = (now: number) => {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export function cityStats(
  servers: Client[],
  origin: LngLat,
  traffic: Map<string, TrafficRow[]>,
  hour: Map<string, RateRow[]>,
  /** 按客户端 ID 统计的进行中告警条数；null 表示告警状态未知 */
  firing: Map<string, number> | null = new Map(),
  now = Date.now(),
): City[] {
  const midnight = startOfToday(now);
  const regions = serviceRegions(servers, origin);
  const total = regions.reduce((sum, region) => sum + region.netIn + region.netOut, 0);
  return regions.map((region, index) => {
    let today: number | null = null;
    let hourAvg: number | null = null;
    for (const server of region.servers) {
      for (const row of traffic.get(server.id) ?? [])
        if (row.t >= midnight && (row.rx !== null || row.tx !== null))
          today = (today ?? 0) + (row.rx ?? 0) + (row.tx ?? 0);
      const rates = (hour.get(server.id) ?? [])
        .map((row) => (row.netIn === null && row.netOut === null ? null : (row.netIn ?? 0) + (row.netOut ?? 0)))
        .filter((value): value is number => value !== null);
      if (rates.length) hourAvg = (hourAvg ?? 0) + rates.reduce((sum, value) => sum + value, 0) / rates.length;
    }
    const rate = region.netIn + region.netOut;
    const trend = hourBandwidth(region.servers.map((server) => hour.get(server.id) ?? [])).map((row) =>
      row.netIn === null && row.netOut === null ? null : (row.netIn ?? 0) + (row.netOut ?? 0),
    );
    const isp = Object.fromEntries(
      isps.map((key) => {
        const values = region.servers.map((server) => server.ping[key]).filter((ms): ms is number => ms !== null);
        return [key, values.length ? Math.min(...values) : null];
      }),
    ) as Record<Isp, number | null>;
    return {
      ...region,
      region: regionOf(region.at),
      rate,
      share: total > 0 ? rate / total : 0,
      rank: index + 1,
      online: region.servers.filter((server) => server.status === 'online' || server.status === 'warning').length,
      today,
      hourAvg,
      health: healthOf[region.status],
      alert: region.status !== 'online' && region.status !== 'pending' && region.status !== 'disabled',
      firing: firing ? region.servers.reduce((sum, server) => sum + (firing.get(server.id) ?? 0), 0) : null,
      trend,
      isp,
    };
  });
}

/** 今日（本地 0 点到 24 点）每小时网卡流量合计（GiB）；尚未到来的小时为 null。 */
export function todayHours(histories: TrafficRow[][], now = Date.now()) {
  const midnight = startOfToday(now);
  const current = Math.floor((now - midnight) / 3_600_000);
  const buckets: (number | null)[] = Array.from({ length: 24 }, () => null);
  for (const rows of histories)
    for (const row of rows) {
      const index = Math.floor((row.t - midnight) / 3_600_000);
      if (index < 0 || index > current || (row.rx === null && row.tx === null)) continue;
      buckets[index] = (buckets[index] ?? 0) + (row.rx ?? 0) + (row.tx ?? 0);
    }
  return { hours: buckets, current };
}

/** 按经度估算当地时间（整点时区），仅作参考。 */
export function approxLocalTime([lng]: LngLat, now = Date.now()) {
  const offset = Math.round(lng / 15);
  const date = new Date(now + offset * 3_600_000);
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

/** 三大区的实时带宽与城市数。 */
export function regionSummary(cities: City[]) {
  const total = cities.reduce((sum, city) => sum + city.rate, 0);
  return regionKeys.map((key) => {
    const list = cities.filter((city) => city.region === key);
    const rate = list.reduce((sum, city) => sum + city.rate, 0);
    return {
      key,
      label: regionLabels[key],
      rate,
      share: total > 0 ? rate / total : 0,
      cities: list.length,
      servers: list.reduce((sum, city) => sum + city.servers.length, 0),
    };
  });
}
