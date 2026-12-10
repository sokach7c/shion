import type { ReactNode } from 'react';
import { PillMeter, RangeGauge, RateBars, tintColor, UsageRing } from '@/components/charts/meters';
import { RollingNumber } from '@/components/motion/rolling-number';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { type fleetSummary, type planSummary, statusOrder } from '@/pages/dashboard/stats';
import { ispLabels, isps, monthlyUsd, pingTint, statusMeta, usageTint } from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { segmentAverages } from '@/services/clients/monitoring';
import { formatGiB } from '@/utils/format';

type Fleet = ReturnType<typeof fleetSummary>;
type Plans = ReturnType<typeof planSummary>;

/**
 * 指标格（与客户端卡片四格同一套小图）：标签，可选左侧小图（环），滚动数字主值与单位，
 * 右侧迷你图，底部说明。小图只是辅助，数值始终以文字给出。
 */
function Kpi({
  label,
  value,
  unit,
  foot,
  lead,
  children,
}: {
  label: string;
  value: string;
  unit?: string;
  foot: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="@container flex min-w-0 flex-col gap-1.5 px-4 py-3.5">
      <span className="truncate mono-label text-fg-3">{label}</span>
      <div className="flex min-h-7 items-end justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {lead}
          <span className="flex min-w-0 items-baseline gap-1 text-20 leading-7 font-medium figure text-fg">
            <RollingNumber value={value} />
            {unit && <span className="truncate text-12 font-normal text-fg-3">{unit}</span>}
          </span>
        </span>
        {children}
      </div>
      <div className="truncate text-12 text-fg-3">{foot}</div>
    </div>
  );
}

/** 三网延迟柱：每网一根，高度按延迟（越高越慢），颜色沿用延迟分级，下方为线路简称。 */
function IspBars({ ping }: { ping: Fleet['ping'] }) {
  const ceiling = Math.max(240, ...isps.map((isp) => ping[isp] ?? 0));
  return (
    <span
      role="img"
      aria-label={isps
        .map((isp) => `${ispLabels[isp]} ${ping[isp] === null ? '无数据' : `${Math.round(ping[isp] as number)} 毫秒`}`)
        .join('，')}
      className="flex h-7 shrink-0 items-end gap-[5px]"
    >
      {isps.map((isp) => {
        const ms = ping[isp];
        return (
          <span
            key={isp}
            aria-hidden="true"
            className="flex h-full w-[9px] flex-col items-center justify-end gap-[3px]"
          >
            <span
              className="w-full rounded-[2px] transition-[height] duration-500 motion-reduce:transition-none"
              style={{
                height: ms === null ? 3 : Math.max(3, (19 * ms) / ceiling),
                background: ms === null ? 'var(--data-track)' : tintColor(pingTint(ms)),
              }}
            />
            <span className="font-mono text-[8.5px] leading-[8px] text-fg-3">{ispLabels[isp].slice(0, 1)}</span>
          </span>
        );
      })}
    </span>
  );
}

const rate = (mbps: number) =>
  mbps >= 1000 ? { value: (mbps / 1000).toFixed(2), unit: 'Gbps' } : { value: mbps.toFixed(1), unit: 'Mbps' };

const onlineTint = (ratio: number) => (ratio >= 0.9 ? 'teal' : ratio >= 0.6 ? 'amber' : 'rose');

/** 顶部指标：服务器、吞吐、流量、延迟、套餐与成本。 */
export function KpiStrip({
  fleet,
  plans,
  servers,
  bandwidth,
}: {
  fleet: Fleet;
  plans: Plans;
  servers: Client[];
  /** 近 1 小时每分钟全网带宽（Mbps），无采样的分钟为 null。 */
  bandwidth: (number | null)[];
}) {
  const throughput = rate(fleet.netIn + fleet.netOut);
  const pings = isps.map((isp) => fleet.ping[isp]).filter((ms): ms is number => ms !== null);
  const avgPing = pings.length ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : null;
  const used = formatGiB(fleet.trafficUsed).split(' ');
  const online = fleet.total ? fleet.reporting / fleet.total : 0;
  // 吞吐迷你图：近 1 小时分 8 段平均（与客户端卡片网络格相同），最新一段实心
  const bars = segmentAverages(bandwidth, 8);
  const limitRatio =
    fleet.trafficLimit > 0 && fleet.trafficLimitUsed !== null ? fleet.trafficLimitUsed / fleet.trafficLimit : null;
  const planRatio = plans.users ? plans.active / plans.users : 0;
  // 成本集中度：月成本最高的 8 台（升序，最贵的一根实心）
  const costs = servers
    .map((server) => monthlyUsd(server.price))
    .filter((cost) => Number.isFinite(cost) && cost > 0)
    .sort((a, b) => a - b)
    .slice(-8);
  return (
    <div className="grid grid-cols-2 overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)] md:grid-cols-3 xl:grid-cols-6 [&>*]:shadow-[inset_-1px_-1px_0_var(--line-subtle)]">
      <Kpi
        label="在线服务器"
        value={String(fleet.reporting)}
        unit={`/ ${fleet.total}`}
        lead={<UsageRing ratio={online} tint={onlineTint(online)} label={`在线率 ${Math.round(online * 100)}%`} />}
        foot={
          fleet.total === fleet.reporting ? (
            fleet.total ? (
              '全部在线'
            ) : (
              '尚未接入服务器'
            )
          ) : (
            <span className="flex items-center gap-2">
              {statusOrder
                .filter((status) => fleet.byStatus[status] > 0 && status !== 'online')
                .map((status) => (
                  <span key={status} className="flex items-center gap-1">
                    <span
                      aria-hidden
                      className={cn(
                        'size-1.5 rounded-full',
                        statusMeta[status].tint ? tintClasses[statusMeta[status].tint].fill : 'bg-fg-4',
                      )}
                    />
                    {statusMeta[status].label} {fleet.byStatus[status]}
                  </span>
                ))}
            </span>
          )
        }
      />
      <Kpi
        label="实时吞吐"
        value={fleet.networkKnown ? throughput.value : '—'}
        unit={throughput.unit}
        foot={
          fleet.networkKnown ? `↓ ${fleet.netIn.toFixed(0)} · ↑ ${fleet.netOut.toFixed(0)} Mbps` : '尚无有效网络采样'
        }
      >
        <RateBars
          values={bars}
          tint="orange"
          label={`近 1 小时全网带宽趋势，当前 ${throughput.value} ${throughput.unit}`}
        />
      </Kpi>
      <Kpi
        label={fleet.trafficIncomplete ? '本月流量 · 不完整' : '本月流量'}
        value={used[0]}
        unit={used[1]}
        foot={limitRatio !== null ? `限额服务器已用 ${Math.round(limitRatio * 100)}%` : '全部不限量'}
      >
        {limitRatio !== null && (
          <PillMeter
            ratio={limitRatio}
            tint={usageTint(limitRatio, 'sky')}
            label={`限额服务器已用 ${Math.round(limitRatio * 100)}%`}
          />
        )}
      </Kpi>
      <Kpi
        label="平均延迟"
        value={avgPing === null ? '—' : String(avgPing)}
        unit={avgPing === null ? undefined : 'ms'}
        foot={isps
          .map((isp) => `${ispLabels[isp]} ${fleet.ping[isp] === null ? '—' : Math.round(fleet.ping[isp] as number)}`)
          .join(' · ')}
      >
        <IspBars ping={fleet.ping} />
      </Kpi>
      <Kpi
        label="有效套餐"
        value={String(plans.active)}
        unit={`/ ${plans.users} 用户`}
        foot={plans.expiringSoon ? `${plans.expiringSoon} 个将在 7 天内到期` : `${plans.plans} 个套餐模板`}
      >
        {plans.users > 0 && (
          <RangeGauge ratio={planRatio} tint="violet" label={`${Math.round(planRatio * 100)}% 的用户有有效套餐`} />
        )}
      </Kpi>
      <Kpi
        label="月度成本"
        value={fleet.monthlyCost.toFixed(0)}
        unit="USD"
        foot={`平均每台 $${(fleet.monthlyCost / Math.max(fleet.total, 1)).toFixed(1)} · 汇率近似`}
      >
        {costs.length > 1 && (
          <RateBars
            values={costs}
            tint="lime"
            label={`月成本最高的 ${costs.length} 台，最高 $${costs[costs.length - 1].toFixed(1)}`}
          />
        )}
      </Kpi>
    </div>
  );
}
