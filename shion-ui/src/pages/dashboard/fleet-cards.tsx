import { ServerStack01Icon as ServerStack } from '@hugeicons/core-free-icons';
import { Link } from 'react-router';
import { SignalBars } from '@/components/display/cells';
import { CountryFlag } from '@/components/display/country-flag';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { Card, CardEmpty, CardHeader } from '@/pages/dashboard/card';
import type { fleetSummary, IspQuality } from '@/pages/dashboard/stats';
import { bestPing, ispLabels, isps, isReporting, pingLevel, pingTint } from '@/services/clients/display';
import type { Client, Isp } from '@/services/clients/model';

type Fleet = ReturnType<typeof fleetSummary>;

function ProbeCell({ server, isp }: { server: Client; isp: Isp }) {
  const probe = server.networkQuality.operators[isp];
  const ms = server.ping[isp];
  const timedOut = ms === null && probe.status === 'ok' && probe.sent !== null && probe.sent > 0 && probe.success === 0;
  const rate =
    probe.target?.engine === 'icmp_echo'
      ? probe.loss_rate !== null && `丢包 ${probe.loss_rate.toFixed(1)}%`
      : probe.failure_rate !== null && `连接失败 ${probe.failure_rate.toFixed(1)}%`;
  if (ms === null)
    return timedOut ? (
      <span className="text-rose" title={rate || undefined}>
        超时
      </span>
    ) : (
      <span className="text-fg-4" title="暂无有效探测">
        —
      </span>
    );
  const tint = pingTint(ms);
  return (
    <span className="flex items-center gap-1.5" title={rate || undefined}>
      <SignalBars level={pingLevel(ms)} className={tintClasses[tint].text} />
      <span className="text-fg">{Math.round(ms)}</span>
      <span className="-ml-1 text-fg-3">ms</span>
    </span>
  );
}

/** 线路汇总：平均延迟；丢包（ICMP）与连接失败（TCP）分别统计，不混算。 */
function IspSummary({ isp, quality }: { isp: Isp; quality: IspQuality }) {
  const tint = quality.latency === null ? null : pingTint(quality.latency);
  const rates = [
    quality.loss !== null && { label: '丢包', value: quality.loss },
    quality.failure !== null && { label: '失败', value: quality.failure },
  ].filter((item): item is { label: string; value: number } => Boolean(item));
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-inset px-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-11 text-fg-3">
        <span aria-hidden className={cn('size-1.5 rounded-full', tint ? tintClasses[tint].fill : 'bg-fg-4')} />
        {ispLabels[isp]}
      </dt>
      <dd className="flex items-baseline gap-1 text-14 leading-5 font-medium text-fg tnum">
        {quality.latency === null ? '—' : Math.round(quality.latency)}
        {quality.latency !== null && <span className="text-11 font-normal text-fg-3">ms</span>}
      </dd>
      <dd className="truncate text-11 text-fg-3 tnum">
        {rates.length
          ? rates.map((item) => `${item.label} ${item.value.toFixed(1)}%`).join(' · ')
          : `${quality.measured} 台有数据`}
      </dd>
    </div>
  );
}

/** 三网质量：线路汇总 + 上报中服务器的最新延迟（按最低延迟排序，超过一屏时在卡片内滚动）。 */
export function LatencyCard({ servers, fleet }: { servers: Client[]; fleet: Fleet }) {
  const list = servers
    .filter(isReporting)
    .sort((a, b) => (bestPing(a) ?? Number.POSITIVE_INFINITY) - (bestPing(b) ?? Number.POSITIVE_INFINITY));
  return (
    <Card className="gap-3">
      <CardHeader title="三网质量" note="国内三网到各服务器的最新探测 · 按最低延迟排序" />
      <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-control bg-line-subtle">
        {isps.map((isp) => (
          <IspSummary key={isp} isp={isp} quality={fleet.quality[isp]} />
        ))}
      </dl>
      {list.length === 0 ? (
        <CardEmpty icon={ServerStack}>暂无上报中的服务器</CardEmpty>
      ) : (
        <div className="-mx-1 max-h-60 overflow-y-auto px-1">
          <table className="w-full table-fixed text-12 tnum">
            <caption className="sr-only">各服务器三网延迟</caption>
            <thead className="sticky top-0 z-10 bg-raised">
              <tr className="text-left text-11 text-fg-3">
                <th scope="col" className="pb-1.5 font-normal">
                  服务器
                </th>
                {isps.map((isp) => (
                  <th key={isp} scope="col" className="w-16 pb-1.5 font-normal">
                    {ispLabels[isp]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((server) => (
                <tr key={server.id} className="border-t border-line-subtle">
                  <td className="py-1.5 pr-2">
                    <Link
                      to={`/clients/${server.id}`}
                      className="flex min-w-0 items-center gap-1.5 rounded-xs text-fg outline-none hover:text-accent-text focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                    >
                      <CountryFlag country={server.country} className="size-3.5" />
                      <span className="truncate">{server.name}</span>
                    </Link>
                  </td>
                  {isps.map((isp) => (
                    <td key={isp} className="py-1.5">
                      <ProbeCell server={server} isp={isp} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
