import {
  ArrowUpRight01Icon as ArrowUpRight,
  CopyIcon as Copy,
  Settings02Icon as Settings2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ThinBar } from '@/components/charts/meters';
import { Tag } from '@/components/display/cells';
import { DetailField, DetailFields, DetailHeader, DetailPanel, DetailSection } from '@/components/panels/detail-panel';
import { Button } from '@/components/ui/button';
import { OperatingSystemIcon } from '@/constants/icons';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { agentUpgradable } from '@/pages/clients/agent/agent-update';
import { ClientMark, ClientStatusLabel, NetworkLossValue, PingValue } from '@/pages/clients/client-visuals';
import type { ClientActions } from '@/pages/clients/use-client-actions';
import {
  bestPing,
  collectionItems,
  cycleLabels,
  daysLeft,
  expiryTint,
  formatAgo,
  formatBandwidth,
  formatCoordinates,
  formatPrice,
  formatUptime,
  ispLabels,
  isps,
  isReporting,
  monthlyUsd,
  pingTint,
  reported,
  usageRatio,
  usageTint,
} from '@/services/clients/display';
import { type Client, connectionModeLabels } from '@/services/clients/model';
import { formatBitRate, formatDate, formatGiB } from '@/utils/format';

/** 抽屉顶部统计卡：标签、主值（可带单位）与一行说明。 */
function StatCard({
  label,
  value,
  unit,
  hint,
  tone,
}: {
  label: string;
  value: string;
  unit?: string;
  hint: ReactNode;
  tone?: string;
}) {
  // "12.34 GB" 这类带单位的格式化结果拆成主值与小号单位
  const [figure, suffix = unit] = unit ? [value] : value.split(' ');
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-raised px-3 pt-2.5 pb-3">
      <span className="truncate mono-label text-fg-3">{label}</span>
      <span className="flex min-w-0 items-baseline gap-1">
        <span className={cn('truncate text-20 leading-6 font-medium figure tnum', tone ?? 'text-fg')}>{figure}</span>
        {suffix && <span className="shrink-0 text-12 text-fg-3">{suffix}</span>}
      </span>
      <span className="truncate text-11 text-fg-3 tabular-nums">{hint}</span>
    </div>
  );
}
function Usage({
  label,
  used,
  total,
  tint,
}: {
  label: string;
  used: number | null;
  total: number | null;
  tint: Client['tint'];
}) {
  const ratio = usageRatio(used, total) ?? 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-13">
        <span className="text-fg-3">{label}</span>
        <span className="tabular-nums">
          {formatGiB(used)} <span className="text-fg-3">/ {formatGiB(total)}</span>
          <span className="ml-2 text-12 text-fg-3">{(ratio * 100).toFixed(2)}%</span>
        </span>
      </div>
      <ThinBar ratio={ratio} tint={usageTint(ratio, tint)} className="w-full" />
    </div>
  );
}
function Uncollected({ label }: { label: string }) {
  return (
    <p className="flex items-baseline justify-between text-13">
      <span className="text-fg-3">{label}</span>
      <span className="text-12 text-fg-3">未采集</span>
    </p>
  );
}
export function ClientPanel({
  server,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  actions,
  latestAgent,
}: {
  server: Client;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  actions: ClientActions;
  /** 发布源中最新的已验证 Agent 版本；未知时为 null。 */
  latestAgent: string | null;
}) {
  const pending = server.status === 'pending';
  const reporting = isReporting(server);
  const days = daysLeft(server.expiresAt);
  const expiry = expiryTint(days);
  const upgradable = agentUpgradable(server.agentVersion, latestAgent);
  const traffic = server.trafficTotalGb ? (server.trafficUsedGb ?? 0) / server.trafficTotalGb : null;
  const best = bestPing(server);
  const collection = {
    ...server.collection,
    cpu: server.cpuAvailable,
    memory: server.memoryAvailable,
    disk: server.diskAvailable,
  };
  return (
    <DetailPanel
      label={`${server.name} 详情`}
      index={index}
      total={total}
      onPrev={onPrev}
      onNext={onNext}
      onClose={onClose}
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 text-13 font-normal text-fg-2"
          render={<Link to={`/clients/${server.id}`} />}
          nativeButton={false}
        >
          详情页
          <HugeiconsIcon aria-hidden="true" icon={ArrowUpRight} className="size-3.5" />
        </Button>
      }
      footer={
        <>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => actions.edit(server)}>
            <HugeiconsIcon aria-hidden="true" icon={Settings2} />
            客户端设置
          </Button>
          <Button size="sm" variant="primary" className="gap-1.5" onClick={() => void actions.install(server)}>
            <HugeiconsIcon aria-hidden="true" icon={Copy} />
            复制安装命令
          </Button>
        </>
      }
    >
      <DetailHeader
        mark={<ClientMark server={server} className="size-12 rounded-card" iconClassName="size-7" />}
        title={server.name}
        subtitle={
          <>
            {[server.city, server.provider].filter(Boolean).map((part) => (
              <span key={part} className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{part}</span>
                <span aria-hidden className="text-fg-4">
                  ·
                </span>
              </span>
            ))}
            <span className="truncate font-mono text-12">{server.hostname || '等待探针上报'}</span>
          </>
        }
        badges={
          <>
            <ClientStatusLabel status={server.status} />
            {!server.enabled && <Tag tint="rose">已停用接入</Tag>}
            {server.group && <Tag>{server.group}</Tag>}
            {server.tags.map((tag) => (
              <Tag key={tag} tint={server.tint}>
                {tag}
              </Tag>
            ))}
          </>
        }
      />

      {pending ? (
        <div className="px-6 pb-6 max-sm:px-4">
          <div className="flex flex-col gap-2.5 rounded-control bg-inset p-3 ring-1 ring-inset ring-line-subtle">
            <p className="text-13">在客户端上运行安装命令，探针首次上报后显示监控数据。</p>
            <code className="block truncate rounded-control bg-surface px-2.5 py-2 font-mono text-11 text-fg-2 ring-1 ring-inset ring-line-subtle">
              {'点击「复制安装命令」查看专属命令'}
            </code>
          </div>
        </div>
      ) : (
        <div className={cn('px-6 pb-6 max-sm:px-4', !reporting && 'opacity-60')}>
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-control bg-line-subtle ring-1 ring-line-subtle">
            <StatCard
              label="网络入站"
              value={!server.networkAvailable ? '—' : formatBitRate(server.netIn)}
              hint={!server.networkAvailable ? '暂无采样' : `出站 ${formatBitRate(server.netOut)}`}
            />
            <StatCard
              label="本月流量"
              value={formatGiB(server.trafficUsedGb)}
              tone={traffic !== null ? tintClasses[usageTint(traffic, server.tint)].text : undefined}
              hint={
                traffic !== null
                  ? `${(traffic * 100).toFixed(2)}% / ${formatGiB(server.trafficTotalGb ?? 0)}`
                  : '不限量'
              }
            />
            <StatCard
              label="最低延迟"
              value={best === null ? '—' : best.toFixed(2)}
              unit={best === null ? undefined : 'ms'}
              tone={best === null ? 'text-fg-3' : tintClasses[pingTint(best)].text}
              hint={best === null ? '三网均未取得样本' : '三网最近一轮'}
            />
          </div>
          <p className="mt-2 text-12 text-fg-3">
            {reporting
              ? `最近上报 ${formatAgo(server.lastReportSeconds)}`
              : `最后上报于 ${formatAgo(server.lastReportSeconds)}`}
          </p>
        </div>
      )}

      {(server.notes || server.routeInfo) && (
        <div className="flex flex-col gap-1.5 px-6 pb-5 text-13 max-sm:px-4">
          {server.notes && <p className="leading-relaxed text-pretty text-fg-2">{server.notes}</p>}
          {server.routeInfo && (
            <p className="text-12 text-fg-3">
              线路 · {server.routeInfo}
              {server.bandwidthMbps !== null && ` · ${formatBandwidth(server.bandwidthMbps)}`}
            </p>
          )}
        </div>
      )}

      <DetailFields>
        <DetailField label="IP 地址">
          <span className="font-mono text-12">{reported(server.ip)}</span>
        </DetailField>
        {server.showIpv6 && (
          <DetailField label="IPv6">
            <span className="truncate font-mono text-12">{reported(server.ipv6, '无')}</span>
          </DetailField>
        )}
        <DetailField label="国家 / 地区">{reported(server.country, '未知')}</DetailField>
        <DetailField label="城市">{reported(server.city, '未知')}</DetailField>
        <DetailField label="经度 / 纬度">
          <span className="font-mono text-12">{formatCoordinates(server)}</span>
        </DetailField>
        <DetailField label="系统">
          <span className="truncate">
            <span className="inline-flex items-center gap-1.5">
              <OperatingSystemIcon os={server.os} className="size-4 shrink-0" />
              {reported(server.os)}
            </span>
            {server.kernel && <span className="text-fg-3"> · {server.kernel}</span>}
          </span>
        </DetailField>
        <DetailField label="架构">
          <span className="truncate">
            {reported(server.arch)}
            {server.virt && <span className="text-fg-3"> · {server.virt}</span>}
          </span>
        </DetailField>
        <DetailField label="处理器">
          <span className="truncate">
            {reported(server.cpuModel)}
            {Boolean(server.cores) && <span className="text-fg-3"> · {server.cores} 核</span>}
          </span>
        </DetailField>
        <DetailField label="运行时间">
          <span className={!reporting && !pending ? 'text-rose' : undefined}>
            {pending ? '—' : reporting ? formatUptime(server.uptimeSeconds) : server.enabled ? '离线' : '已停用'}
          </span>
        </DetailField>
        {reporting && (
          <>
            <DetailField label="负载">
              <span className="font-mono text-12 tabular-nums" title="1 / 5 / 15 分钟">
                {server.load.map((value) => (value === null ? '—' : value.toFixed(2))).join(' · ')}
              </span>
            </DetailField>
            <DetailField label="进程数">
              <span className="tabular-nums">{server.processes ?? '—'}</span>
            </DetailField>
          </>
        )}
      </DetailFields>

      {!pending && (
        <DetailSection title="资源占用">
          <div className="flex flex-col gap-3.5">
            {collection.memory ? (
              <Usage label="内存" used={server.memoryUsedGb} total={server.memoryGb} tint={server.tint} />
            ) : (
              <Uncollected label="内存" />
            )}
            {collection.disk ? (
              <Usage label="磁盘" used={server.diskUsedGb} total={server.diskGb} tint={server.tint} />
            ) : (
              <Uncollected label="磁盘" />
            )}
            {server.trafficTotalGb ? (
              <Usage label="本月流量" used={server.trafficUsedGb} total={server.trafficTotalGb} tint={server.tint} />
            ) : (
              <p className="flex items-baseline justify-between text-13">
                <span className="text-fg-3">本月流量</span>
                <span className="tabular-nums">
                  {formatGiB(server.trafficUsedGb)} <span className="text-fg-3">· 不限量</span>
                </span>
              </p>
            )}
            <p className="text-12 text-fg-3">
              Swap {formatGiB(server.swapGb)} · 流量每月 {server.trafficResetDay} 日重置
            </p>
          </div>
        </DetailSection>
      )}

      {!pending && (
        <DetailSection title="三网延迟与丢包" count={isps.length}>
          <div className="grid grid-cols-3 gap-3">
            {isps.map((isp) => (
              <div key={isp} className="flex min-w-0 flex-col gap-1.5">
                <span className="text-12 text-fg-3">{ispLabels[isp]}</span>
                <PingValue ms={server.ping[isp]} />
                <span className="flex flex-wrap items-center gap-1 text-12">
                  <span className="text-fg-3">丢包率</span>
                  <NetworkLossValue value={server.networkQuality?.operators[isp]} />
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-11 text-fg-3">最近一轮 · 丢包率按各自探测方式分别统计</p>
        </DetailSection>
      )}

      <DetailSection title="接入与采集">
        <DetailFields className="px-0 pb-0 max-sm:px-0">
          <DetailField label="接入状态">
            <span className={server.enabled ? undefined : 'text-rose'}>{server.enabled ? '已启用' : '已停用'}</span>
          </DetailField>
          <DetailField label="连接模式">{connectionModeLabels[server.connectionMode]}</DetailField>
          <DetailField label="管理地址">
            <span className="truncate font-mono text-12">{server.agentAddress || '使用主动连接'}</span>
          </DetailField>
          <DetailField label="探针版本">
            <span className="flex min-w-0 items-center justify-end gap-1.5">
              <span className="truncate font-mono text-12">{reported(server.agentVersion)}</span>
              {upgradable && (
                <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-xs bg-accent-soft px-1.5 text-11 whitespace-nowrap text-accent-text">
                  <span aria-hidden className="size-1.5 rounded-full bg-accent" />
                  可更新 {latestAgent}
                </span>
              )}
            </span>
          </DetailField>
          <DetailField label="上报间隔">{'按系统上传设置'}</DetailField>
          <DetailField label="采集项">
            <span className="flex flex-wrap gap-1">
              {collectionItems(collection).map((item) => (
                <Tag
                  key={item.key}
                  tint={item.enabled ? 'teal' : undefined}
                  className={cn(!item.enabled && 'line-through opacity-70')}
                >
                  {item.label}
                </Tag>
              ))}
            </span>
          </DetailField>
        </DetailFields>
      </DetailSection>

      <DetailSection title="账单">
        <DetailFields className="px-0 pb-0 max-sm:px-0">
          <DetailField label="价格">
            <span className="font-medium tabular-nums">{formatPrice(server.price)}</span>
            {Number(server.price.amount) > 0 && server.price.cycle !== 'month' && (
              <span className="ml-2 text-12 text-fg-3 tabular-nums">约 ${monthlyUsd(server.price).toFixed(2)}/月</span>
            )}
          </DetailField>
          <DetailField label="计费周期">按{cycleLabels[server.price.cycle]}付费</DetailField>
          <DetailField label="购买日期">
            <span className="tabular-nums">{server.purchaseDate ?? '未设置'}</span>
          </DetailField>
          <DetailField label="到期时间">
            <span className="tabular-nums">{server.expiresAt ? formatDate(server.expiresAt) : '未设置'}</span>
            <span className={cn('ml-2 text-12 tabular-nums', expiry ? tintClasses[expiry].text : 'text-fg-3')}>
              {days < 0 ? `已过期 ${-days} 天` : Number.isFinite(days) ? `剩 ${days} 天` : '未设置到期日'}
            </span>
          </DetailField>
          <DetailField label="自动续费">{server.autoRenew ? '已开启' : '未开启'}</DetailField>
        </DetailFields>
      </DetailSection>
    </DetailPanel>
  );
}
