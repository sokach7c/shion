import type { MetricHistory } from '@/apis/monitoring';
import { isps, isReporting, monthlyUsd } from '@/services/clients/display';
import type { Client, ClientStatus, Isp } from '@/services/clients/model';
import { clientCoordinates, distanceKm, type LngLat } from '@/services/geo/projection';
import { metricRows, trafficColumns } from '@/services/monitoring/model';
import { assignmentState, type ProxyPlan, type ProxyUser, type UserPlan } from '@/services/plans/model';
import { formatDate } from '@/utils/format';

/**
 * 使用业务页面共享的服务端快照汇总；监控仅纳入有效采样。
 */

const finite = (values: (number | null)[]) => values.filter((value): value is number => Number.isFinite(value));
const sum = (values: (number | null)[]) => finite(values).reduce((total, value) => total + value, 0);
const avg = (values: number[]) => (values.length ? sum(values) / values.length : null);
export const statusOrder: ClientStatus[] = ['online', 'warning', 'maintenance', 'offline', 'pending', 'disabled'];

/** 有限值的平均；没有任何有效值时为 null（未知，不当作 0）。 */
const known = (values: (number | null)[]) => avg(finite(values));
export type IspQuality = {
  /** 上报中服务器的平均延迟（ms） */
  latency: number | null;
  /** ICMP 探测的平均丢包率（%），仅统计 ICMP 引擎 */
  loss: number | null;
  /** TCP 探测的平均连接失败率（%），仅统计 TCP 引擎；与 ICMP 丢包分开计算 */
  failure: number | null;
  /** 有有效延迟的服务器数 */
  measured: number;
};
export function fleetSummary(servers: Client[]) {
  const reporting = servers.filter(isReporting);
  const byStatus = Object.fromEntries(
    statusOrder.map((status) => [status, servers.filter((server) => server.status === status).length]),
  ) as Record<ClientStatus, number>;
  const measured = reporting.filter((server) => server.networkAvailable);
  const limited = servers.filter((server) => server.trafficTotalGb);
  const pingOf = (isp: Isp) =>
    avg(reporting.map((server) => server.ping[isp]).filter((ms): ms is number => ms !== null));
  const qualityOf = (isp: Isp): IspQuality => {
    const probes = reporting.map((server) => server.networkQuality.operators[isp]);
    const rates = (pick: (probe: (typeof probes)[number]) => number | null) =>
      avg(probes.map(pick).filter((rate): rate is number => rate !== null && Number.isFinite(rate)));
    return {
      latency: pingOf(isp),
      loss: rates((probe) => (probe.target?.engine === 'icmp_echo' ? probe.loss_rate : null)),
      failure: rates((probe) => (probe.target?.engine === 'tcp_connect' ? probe.failure_rate : null)),
      measured: reporting.filter((server) => server.ping[isp] !== null).length,
    };
  };
  return {
    total: servers.length,
    reporting: reporting.length,
    byStatus,
    networkKnown: measured.length > 0,
    netIn: sum(measured.map((server) => server.netIn)),
    netOut: sum(measured.map((server) => server.netOut)),
    trafficUsed: servers.some((s) => Number.isFinite(s.trafficUsedGb))
      ? sum(servers.map((server) => server.trafficUsedGb))
      : null,
    trafficIncomplete: servers.some((s) => s.trafficIncomplete),
    trafficLimitUsed: limited.some((s) => Number.isFinite(s.trafficUsedGb))
      ? sum(limited.map((server) => server.trafficUsedGb))
      : null,
    trafficLimit: sum(limited.map((server) => server.trafficTotalGb ?? 0)),
    ping: {
      ct: pingOf('ct'),
      cu: pingOf('cu'),
      cm: pingOf('cm'),
    } satisfies Record<Isp, number | null>,
    quality: Object.fromEntries(isps.map((isp) => [isp, qualityOf(isp)])) as Record<Isp, IspQuality>,
    monthlyCost: sum(servers.map((server) => monthlyUsd(server.price))),
    cpu: known(reporting.filter((server) => server.collection.cpu && server.cpuAvailable).map((server) => server.cpu)),
    memory: known(
      reporting
        .filter((server) => server.memoryAvailable)
        .map((server) =>
          server.memoryUsedGb !== null && server.memoryGb ? (server.memoryUsedGb / server.memoryGb) * 100 : null,
        ),
    ),
  };
}

/**
 * 近 1 小时全网带宽：各服务器 1 分钟均值（Mbps）按分钟求和。某分钟所有服务器都没有有效值时为 null，
 * 只要有一台有值就计入（缺失的服务器不当作 0 以外的任何值）。
 */
export function hourBandwidth(
  histories: {
    t: number;
    netIn: number | null;
    netOut: number | null;
  }[][],
) {
  const buckets = new Map<
    number,
    {
      netIn: number | null;
      netOut: number | null;
    }
  >();
  for (const rows of histories)
    for (const row of rows) {
      const bucket = buckets.get(row.t) ?? {
        netIn: null,
        netOut: null,
      };
      if (row.netIn !== null) bucket.netIn = (bucket.netIn ?? 0) + row.netIn;
      if (row.netOut !== null) bucket.netOut = (bucket.netOut ?? 0) + row.netOut;
      buckets.set(row.t, bucket);
    }
  return [...buckets]
    .sort(([a], [b]) => a - b)
    .map(([t, value]) => {
      const date = new Date(t);
      const label = date.toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return {
        label,
        full: `${formatDate(date, {
          month: '2-digit',
          day: '2-digit',
        })} ${label}`,
        netIn: value.netIn === null ? null : Math.round(value.netIn * 10) / 10,
        netOut: value.netOut === null ? null : Math.round(value.netOut * 10) / 10,
      };
    });
}
const HOUR = 3_600_000;

/**
 * 近 24 小时每小时流量合计（GB）：把各服务器的 5 分钟增量按整点小时求和，固定 24 根连续的柱子，
 * 时间轴不因缺数据而压缩。某小时所有服务器都没有有效增量时为 null（显示「无数据」，不当作 0）；
 * 最后一根是进行中的当前小时。
 */
export function dailyTraffic(
  histories: {
    t: number;
    rx: number | null;
    tx: number | null;
  }[][],
  now = Date.now(),
) {
  const current = Math.floor(now / HOUR) * HOUR;
  const first = current - 23 * HOUR;
  const buckets = Array.from(
    {
      length: 24,
    },
    () => ({
      rx: null as number | null,
      tx: null as number | null,
    }),
  );
  for (const rows of histories)
    for (const row of rows) {
      const index = Math.floor((row.t - first) / HOUR);
      if (index < 0 || index > 23) continue;
      const bucket = buckets[index];
      if (row.rx !== null) bucket.rx = (bucket.rx ?? 0) + row.rx;
      if (row.tx !== null) bucket.tx = (bucket.tx ?? 0) + row.tx;
    }
  const clock = (t: number) =>
    new Date(t).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  return buckets.map((value, index) => {
    const start = first + index * HOUR;
    const day = formatDate(start, {
      month: '2-digit',
      day: '2-digit',
    });
    return {
      label: clock(start),
      full: `${day} ${clock(start)}–${clock(start + HOUR)}${start === current ? '（进行中）' : ''}`,
      ...value,
    };
  });
}

/**
 * 近 24 小时 Xray 入站流量（GiB，按整点小时）：各服务器全部入站的 5 分钟上传 / 下载增量求和。
 * 每个方向独立核对入站序列，缺失时不计入；保留部分覆盖桶的已观测流量并标记不完整。
 * 某小时没有任何有效桶时为 null。
 */
export function dailyXray(results: (MetricHistory | undefined)[], now = Date.now()) {
  const current = Math.floor(now / HOUR) * HOUR;
  const first = current - 23 * HOUR;
  const buckets = Array.from(
    {
      length: 24,
    },
    () => ({
      up: null as number | null,
      down: null as number | null,
    }),
  );
  let incomplete = false;
  for (const result of results) {
    if (!result) {
      incomplete = true;
      continue;
    }
    if (result.incomplete) incomplete = true;
    for (const row of metricRows(result, trafficColumns('xray.inbound'), 'sum')) {
      const index = Math.floor((row.t - first) / HOUR);
      if (index < 0 || index > 23) continue;
      const bucket = buckets[index];
      for (const direction of ['up', 'down'] as const) {
        const value = row.values[direction];
        if (value === null) incomplete = true;
        else bucket[direction] = (bucket[direction] ?? 0) + value / 1024 ** 3;
      }
    }
  }
  const clock = (t: number) =>
    new Date(t).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const rows = buckets.map((value, index) => {
    const start = first + index * HOUR;
    const day = formatDate(start, {
      month: '2-digit',
      day: '2-digit',
    });
    return {
      label: clock(start),
      full: `${day} ${clock(start)}–${clock(start + HOUR)}${start === current ? '（进行中）' : ''}`,
      ...value,
    };
  });
  return {
    rows,
    incomplete,
  };
}
export type Region = {
  key: string;
  country: string;
  city: string;
  at: LngLat;
  servers: Client[];
  /** 区域内最差状态，决定飞线颜色 */
  status: ClientStatus;
  netIn: number;
  netOut: number;
  /** 区域内上报服务器的最低三网延迟 */
  ping: number | null;
  distance: number;
};
const severity: Record<ClientStatus, number> = {
  online: 0,
  warning: 1,
  maintenance: 2,
  offline: 3,
  pending: 4,
  disabled: 5,
};

/** 按真实坐标聚合客户端；同城不同坐标独立绘制，无坐标不上图。 */
export function serviceRegions(servers: Client[], origin: LngLat): Region[] {
  const groups = new Map<string, Client[]>();
  for (const server of servers) {
    const at = clientCoordinates(server);
    if (!at) continue;
    const key = JSON.stringify(at);
    groups.set(key, [...(groups.get(key) ?? []), server]);
  }
  const regions: Region[] = [];
  for (const [key, list] of groups) {
    const at = clientCoordinates(list[0]);
    if (!at) continue;
    const live = list.filter(isReporting);
    const pings = live.flatMap((server) => Object.values(server.ping).filter((ms): ms is number => ms !== null));
    // 有任一服务器在线即视为在线；全部不可用时取最差状态
    const status = live.length
      ? live.reduce<ClientStatus>(
          (worst, server) => (severity[server.status] > severity[worst] ? server.status : worst),
          'online',
        )
      : list.reduce<ClientStatus>(
          (best, server) => (severity[server.status] < severity[best] ? server.status : best),
          'pending',
        );
    regions.push({
      key,
      country: list[0].country,
      city: list[0].city || list[0].country || '未知城市',
      at,
      servers: list,
      status,
      netIn: sum(live.map((server) => server.netIn)),
      netOut: sum(live.map((server) => server.netOut)),
      ping: pings.length ? Math.min(...pings) : null,
      distance: distanceKm(origin, at),
    });
  }
  return regions.sort((a, b) => b.netIn + b.netOut - (a.netIn + a.netOut));
}

/** 顶部指标用的套餐概况：模板数、用户数、有效分配与 7 天内到期的分配。 */
export function planSummary(plans: ProxyPlan[], users: ProxyUser[], assignments: UserPlan[], now = Date.now()) {
  const states = assignments.map((assignment) => assignmentState(assignment, now));
  return {
    plans: plans.length,
    users: users.length,
    active: states.filter((state, index) => state === 'active' && assignments[index].enabled).length,
    expiringSoon: assignments.filter(
      (assignment, index) => states[index] === 'active' && Date.parse(assignment.expires_at) - now <= 7 * 86_400_000,
    ).length,
  };
}
