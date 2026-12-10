import { ArrowLeft01Icon as ArrowLeft } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Sparkline, ThinBar } from '@/components/charts/meters';
import { CountryFlag } from '@/components/display/country-flag';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { type City, type Health, regionLabels, type regionSummary } from '@/pages/dashboard/cities';
import { ispLabels, isps, pingTint, statusMeta } from '@/services/clients/display';
import { formatBitRate, formatGiB } from '@/utils/format';

const healthTint: Record<Health['tone'], Tint | null> = { ok: 'teal', warn: 'amber', down: 'rose', idle: null };
const regionTint: Tint[] = ['sky', 'violet', 'orange'];
/** Combined live bandwidth (Mbps); an unmeasured direction counts as zero. */
const bandwidth = (server: { netIn: number | null; netOut: number | null }) =>
  (server.netIn ?? 0) + (server.netOut ?? 0);

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-control bg-inset px-3 py-2.5" title={hint}>
      <span className="truncate mono-label text-fg-3">{label}</span>
      <span className="truncate text-14 font-medium figure text-fg">{value}</span>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-h-0 flex-col gap-2.5 border-t border-line-subtle pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-13 font-medium text-fg">{title}</h3>
        {note && <span className="text-12 text-fg-3 tnum">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** 近 1 小时带宽迷你图；没有任何采样时显示占位说明。 */
function Trend({ values, tint }: { values: (number | null)[]; tint: Tint }) {
  const known = values.filter((value): value is number => value !== null);
  if (known.length < 2) return <p className="flex h-10 items-center text-12 text-fg-3">近 1 小时暂无带宽采样</p>;
  return <Sparkline values={known} max={Math.max(...known) * 1.15} tint={tint} className="h-10 w-full" />;
}

function BigNumber({ label, value, aside }: { label: string; value: string; aside?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="mono-label text-fg-3">{label}</span>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-28 font-medium figure text-fg">{value}</span>
        {aside}
      </div>
    </div>
  );
}

/** 右侧详情：选中城市时展示该城市，否则展示全网概况与城市排行。 */
export function CityPanel({
  cities,
  city,
  total,
  regions,
  firing,
  onSelect,
}: {
  cities: City[];
  city: City | null;
  total: { rate: number; today: number | null; online: number; servers: number; trend: (number | null)[] };
  regions: ReturnType<typeof regionSummary>;
  /** 按客户端 ID 统计的进行中告警条数；null 表示未知 */
  firing: Map<string, number> | null;
  onSelect: (key: string | null) => void;
}) {
  if (city) {
    const delta = city.hourAvg && city.hourAvg > 0 ? (city.rate - city.hourAvg) / city.hourAvg : null;
    const tint = healthTint[city.health.tone];
    const single = city.servers.length === 1 ? city.servers[0] : null;
    return (
      <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
        <Button variant="ghost" size="xs" className="-ml-1 w-fit text-fg-2" onClick={() => onSelect(null)}>
          <HugeiconsIcon icon={ArrowLeft} strokeWidth={1.75} />
          全部城市
        </Button>
        <div className="flex flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CountryFlag country={city.country} className="size-5" />
            <h2 className="min-w-0 truncate text-16 font-medium text-fg">{city.city}</h2>
            <Badge>{regionLabels[city.region]}</Badge>
            <Badge
              variant="secondary"
              className={tint ? cn(tintClasses[tint].soft, tintClasses[tint].text) : undefined}
            >
              {city.health.label}
            </Badge>
          </div>
          {(city.firing ?? 0) > 0 && (
            <Link
              to="/system/alerts"
              className="mt-1 flex items-center gap-2 rounded-control bg-rose/10 px-2.5 py-1.5 text-12 text-rose outline-none hover:bg-rose/15 focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-rose" />
              <span className="min-w-0 flex-1 truncate font-medium">有进行中告警</span>
              <span className="shrink-0 text-fg-3">查看告警</span>
            </Link>
          )}
          <p className="text-12 text-fg-3 tnum">
            第 {city.rank} / {cities.length} 个城市 · 占全网实时带宽 {(city.share * 100).toFixed(1)}%
          </p>
        </div>
        <BigNumber
          label="实时带宽"
          value={formatBitRate(city.rate)}
          aside={
            delta !== null && (
              <Badge
                variant="secondary"
                className={cn('tnum', delta >= 0 ? 'bg-teal/15 text-teal' : 'bg-amber/15 text-amber')}
              >
                {delta >= 0 ? '+' : ''}
                {Math.round(delta * 100)}% 较 1 小时均值
              </Badge>
            )
          }
        />
        <Trend values={city.trend} tint="orange" />
        <div className="grid grid-cols-3 gap-2">
          <Stat label="下行 / 上行" value={`${city.netIn.toFixed(0)} / ${city.netOut.toFixed(0)}`} hint="Mbps" />
          <Stat label="在线节点" value={`${city.online} / ${city.servers.length}`} />
          <Stat label="今日流量" value={city.today === null ? '—' : formatGiB(city.today)} />
        </div>
        <Section title="三网延迟" note="城市内最低值">
          <ul className="grid grid-cols-3 gap-2">
            {isps.map((isp) => {
              const ms = city.isp[isp];
              return (
                <li key={isp} className="flex items-center gap-1.5 text-12 text-fg-2">
                  <span
                    aria-hidden
                    className={cn('size-1.5 rounded-full', ms === null ? 'bg-fg-4' : tintClasses[pingTint(ms)].fill)}
                  />
                  {ispLabels[isp]}
                  <span className="ml-auto font-medium text-fg tnum">{ms === null ? '—' : `${Math.round(ms)} ms`}</span>
                </li>
              );
            })}
          </ul>
        </Section>
        <Section title="节点带宽" note={`${city.servers.length} 台`}>
          <ul className="-mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto">
            {[...city.servers]
              .sort((a, b) => bandwidth(b) - bandwidth(a))
              .map((server) => {
                const rate = bandwidth(server);
                const statusTint = statusMeta[server.status].tint;
                const warnings = firing?.get(server.id) ?? 0;
                return (
                  <li key={server.id}>
                    <Link
                      to={`/clients/${server.id}`}
                      className="flex flex-col gap-1.5 rounded-control px-1 py-1.5 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                    >
                      <span className="flex items-center gap-2 text-12">
                        <span
                          aria-hidden
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            statusTint ? tintClasses[statusTint].fill : 'bg-fg-4',
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate text-13 text-fg">{server.name}</span>
                        {warnings > 0 && (
                          <span className="shrink-0 rounded-pill bg-rose/15 px-1.5 text-11 leading-4 font-medium text-rose tnum">
                            告警
                          </span>
                        )}
                        <span className="shrink-0 text-fg-3 tnum">{formatBitRate(rate)}</span>
                      </span>
                      <ThinBar ratio={city.rate > 0 ? rate / city.rate : 0} tint="orange" className="h-1" />
                    </Link>
                  </li>
                );
              })}
          </ul>
        </Section>
        <ButtonLink
          to={single ? `/clients/${single.id}` : '/clients'}
          variant="strong"
          size="md"
          className="mt-auto w-full"
        >
          {single ? `查看 ${single.name}` : '前往客户端管理'}
        </ButtonLink>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-13 font-medium text-fg">全部城市</h2>
        <p className="text-12 text-fg-3 tnum">
          {cities.length} 个城市 · {total.online} / {total.servers} 台在线
        </p>
      </div>
      <BigNumber label="全网实时带宽" value={formatBitRate(total.rate)} />
      <Trend values={total.trend} tint="orange" />
      <div className="grid grid-cols-3 gap-2">
        <Stat label="城市" value={cities.length} />
        <Stat label="在线节点" value={`${total.online} / ${total.servers}`} />
        <Stat label="今日流量" value={total.today === null ? '—' : formatGiB(total.today)} />
      </div>
      <Section title="地区分布" note="按实时带宽">
        <ul className="flex flex-col gap-2.5">
          {regions.map((region, index) => (
            <li key={region.key} className="flex flex-col gap-1.5">
              <span className="flex items-baseline gap-2 text-12">
                <span className="min-w-0 flex-1 truncate text-fg-2">{region.label}</span>
                <span className="text-fg-3 tnum">
                  {region.cities} 城 · {region.servers} 台
                </span>
                <span className="w-10 text-right font-medium text-fg tnum">{Math.round(region.share * 100)}%</span>
              </span>
              <ThinBar ratio={region.share} tint={regionTint[index]} />
            </li>
          ))}
        </ul>
      </Section>
      <Section title="城市排行">
        {cities.length === 0 ? (
          <p className="text-12 text-fg-3">没有带坐标的客户端，补充经纬度后会显示在地球上。</p>
        ) : (
          <ol className="-mx-1 flex min-h-0 flex-col overflow-y-auto">
            {cities.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  onClick={() => onSelect(item.key)}
                  className="flex w-full items-center gap-2 rounded-control px-1 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                >
                  <span className="w-4 shrink-0 text-11 text-fg-3 tnum">{item.rank}</span>
                  <CountryFlag country={item.country} className="size-3.5" />
                  <span className="min-w-0 flex-1 truncate text-13 text-fg">{item.city}</span>
                  {(item.firing ?? 0) > 0 && (
                    <span className="shrink-0 rounded-pill bg-rose/15 px-1.5 text-11 leading-4 font-medium text-rose">
                      告警
                    </span>
                  )}
                  {item.health.tone !== 'ok' && (
                    <span className={cn('shrink-0 text-11', item.health.tone === 'down' ? 'text-rose' : 'text-amber')}>
                      {item.health.label}
                    </span>
                  )}
                  <span className="shrink-0 text-12 text-fg-2 tnum">{formatBitRate(item.rate)}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </Section>
      <ButtonLink to="/clients" variant="outline" size="md" className="mt-auto w-full">
        管理全部客户端
      </ButtonLink>
    </div>
  );
}
