import {
  Alert02Icon as Alert,
  ArrowUpRight01Icon as ArrowUpRight,
  CalendarClockIcon as CalendarClock,
  CopyIcon as Copy,
  EllipsisIcon as Ellipsis,
  PanelRightIcon as PanelRight,
  PowerIcon as Power,
  RefreshCwIcon as RefreshCw,
  Settings02Icon as Settings2,
  TrashIcon as Trash2,
  CloudUploadIcon as Upgrade,
  Wrench01Icon as Wrench,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { PillMeter, RangeGauge, RateBars, ThinBar, UsageRing } from '@/components/charts/meters';
import { Tag } from '@/components/display/cells';
import { Button, ButtonLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { AgentUpgradeDialog, agentUpgradable } from '@/pages/clients/agent/agent-update';
import type { UpgradeSelection, UpgradeTone } from '@/pages/clients/agent/batch-upgrade';
import { ClientFavorite } from '@/pages/clients/client-favorite';
import {
  ClientMark,
  ClientStatusLabel,
  MetricCell,
  NetworkLossValue,
  PingValue,
  statGrid,
} from '@/pages/clients/client-visuals';
import type { ClientActions } from '@/pages/clients/use-client-actions';
import type { AlertEvent } from '@/services/alerts/model';
import {
  clientAddress,
  daysLeft,
  expiryTint,
  formatAgo,
  formatPrice,
  formatUptime,
  ispLabels,
  isps,
  isReporting,
  networkProbeDescription,
  usageRatio,
  usageTint,
} from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { segmentAverages } from '@/services/clients/monitoring';
import { useClientHistory } from '@/services/clients/queries';
import { formatDuration } from '@/services/tasks/model';
import { useXrayStore } from '@/services/xray/store';
import { copyText } from '@/utils/clipboard';
import { formatBitRate, formatDate, formatGiB } from '@/utils/format';

const upgradeToneClass: Record<UpgradeTone, string> = {
  muted: 'text-fg-3',
  sky: 'text-sky',
  teal: 'text-teal',
  amber: 'text-amber',
  rose: 'text-rose',
};

/** 选择模式下名称行右侧的说明：提交结果优先，其次为不可选原因。 */
function SelectionNote({ selection }: { selection: UpgradeSelection }) {
  const { progress, blocked } = selection;
  if (progress)
    return (
      <span
        className={cn('max-w-32 truncate text-11', upgradeToneClass[progress.tone])}
        title={progress.error ? `${progress.label}：${progress.error}` : progress.label}
      >
        {progress.label}
      </span>
    );
  return blocked ? (
    <span className="max-w-32 truncate text-11 text-fg-3" title={blocked}>
      {blocked}
    </span>
  ) : null;
}

/** 四格探针指标（Crew 指标格与图表同款）：CPU 使用率环、内存分段胶囊、磁盘刻度条、网络速率柱。 */
function ServerMetrics({ server }: { server: Client }) {
  const memory = usageRatio(server.memoryUsedGb, server.memoryGb) ?? 0;
  const disk = usageRatio(server.diskUsedGb, server.diskGb) ?? 0;
  const cpu = server.cpu ?? 0;
  const cpuTint = usageTint(cpu / 100, server.tint);
  const networkMissing = !server.networkAvailable;
  // 网络迷你图：近 1 小时的 1 分钟均值分成 8 段平均，不使用实时采样
  const netHistory = useClientHistory(server.id, '1h', server.status !== 'pending' && !networkMissing);
  const netBars = segmentAverages(
    (netHistory.data?.points ?? []).map((point) => point.netIn),
    8,
  );
  const collection = {
    ...server.collection,
    cpu: server.collection.cpu && server.cpuAvailable,
    memory: server.collection.memory && server.memoryAvailable,
    disk: server.collection.disk && server.diskAvailable,
  };
  if (server.status === 'pending') {
    return (
      <div className="flex h-[118px] flex-col items-center justify-center gap-1 rounded-control bg-inset px-4 text-center shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <span className="text-13 text-fg-2">等待探针首次上报</span>
        <span className="text-12 text-fg-3">运行安装命令后自动显示 CPU、内存、磁盘与网络</span>
      </div>
    );
  }
  const load1 = server.load[0];
  const netIn = server.netIn ?? 0;
  return (
    <div className={statGrid}>
      <MetricCell
        label="CPU"
        meta={collection.cpu ? `${server.cores ?? '—'} 核` : '未采集'}
        value={collection.cpu ? `${cpu.toFixed(2)}%` : '—'}
        lead={
          collection.cpu ? (
            <UsageRing ratio={cpu / 100} tint={cpuTint} label={`CPU 使用率 ${cpu.toFixed(2)}%`} />
          ) : (
            <span aria-hidden className="size-6 shrink-0 rounded-full shadow-[inset_0_0_0_3px_var(--data-track)]" />
          )
        }
      >
        {collection.cpu && load1 !== null && (
          <span className="truncate pb-0.5 text-11 text-fg-3 tnum @max-[150px]:hidden" title="1 分钟负载">
            负载 {load1.toFixed(2)}
          </span>
        )}
      </MetricCell>
      <MetricCell
        label="内存"
        meta={collection.memory ? `${formatGiB(server.memoryUsedGb)} / ${formatGiB(server.memoryGb)}` : '未采集'}
        value={collection.memory ? `${(memory * 100).toFixed(2)}%` : '—'}
      >
        {collection.memory && (
          <PillMeter
            ratio={memory}
            tint={usageTint(memory, server.tint)}
            label={`内存已用 ${(memory * 100).toFixed(2)}%`}
          />
        )}
      </MetricCell>
      <MetricCell
        label="磁盘"
        meta={collection.disk ? `${formatGiB(server.diskUsedGb)} / ${formatGiB(server.diskGb)}` : '未采集'}
        value={collection.disk ? `${(disk * 100).toFixed(2)}%` : '—'}
      >
        {collection.disk && (
          <RangeGauge ratio={disk} tint={usageTint(disk, server.tint)} label={`磁盘已用 ${(disk * 100).toFixed(2)}%`} />
        )}
      </MetricCell>
      <MetricCell
        label="网络"
        meta={networkMissing ? '暂无采样' : `↑ ${formatBitRate(server.netOut)}`}
        value={networkMissing ? '—' : netIn >= 1000 ? (netIn / 1000).toFixed(2) : netIn.toFixed(2)}
        unit={netIn >= 1000 ? 'Gbps' : 'Mbps'}
      >
        {!networkMissing && (
          <RateBars values={netBars} tint={server.tint} label={`近 1 小时下行速率趋势，当前 ${formatBitRate(netIn)}`} />
        )}
      </MetricCell>
    </div>
  );
}
function InfoRow({ label, children, wrap = false }: { label: string; children: ReactNode; wrap?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2 text-12', wrap ? 'min-h-4' : 'h-4')}>
      <span className="w-8 shrink-0 text-fg-3">{label}</span>
      <div className={cn('flex min-w-0 flex-1 items-center gap-3', wrap && 'flex-wrap gap-y-1')}>{children}</div>
    </div>
  );
}

/** 进行中告警提示条：首条告警的规则名与持续时间，多条时显示数量；点击前往告警页。 */
function AlertStrip({ alerts }: { alerts: AlertEvent[] }) {
  const [first] = alerts;
  const more = alerts.length - 1;
  return (
    <Link
      to={alerts.length === 1 ? `/system/alerts?event=${encodeURIComponent(first.id)}` : '/system/alerts'}
      title={alerts.map((item) => item.rule_name).join('\n')}
      aria-label={`${alerts.length} 条进行中的告警，查看详情`}
      className="relative z-10 mt-3 flex h-7 min-w-0 items-center gap-2 rounded-control bg-rose/10 px-2.5 text-12 text-rose transition-colors outline-none hover:bg-rose/15 focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
    >
      <span className="relative flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
        <span className="absolute size-2 animate-ping rounded-full bg-rose opacity-40 motion-reduce:animate-none" />
        <HugeiconsIcon icon={Alert} className="relative size-3.5" strokeWidth={1.75} />
      </span>
      <span className="shrink-0 font-medium">告警</span>
      <span className="min-w-0 flex-1 truncate text-fg-2">{first.rule_name}</span>
      {more > 0 && <span className="shrink-0 rounded-xs bg-rose/15 px-1 font-medium tnum">+{more}</span>}
      <span className="shrink-0 text-11 text-fg-3 tnum">{formatDuration(first.created_at, null)}</span>
    </Link>
  );
}
export function ClientCard({
  server,
  index,
  active,
  onOpen,
  actions,
  latestAgent,
  alerts = [],
  selection,
}: {
  server: Client;
  index: number;
  active: boolean;
  onOpen: () => void;
  actions: ClientActions;
  /** 发布源中最新的已验证 Agent 版本；未知时为 null。 */
  latestAgent: string | null;
  /** 该客户端进行中的监控告警；未取得告警数据时为空。 */
  alerts?: AlertEvent[];
  /** 批量升级的选择模式：点击卡片切换勾选，不打开详情。 */
  selection?: UpgradeSelection;
}) {
  const offline = server.status === 'offline';
  const pending = server.status === 'pending';
  const reporting = isReporting(server);
  const address = clientAddress(server);
  const traffic = server.trafficTotalGb ? (server.trafficUsedGb ?? 0) / server.trafficTotalGb : null;
  const days = daysLeft(server.expiresAt);
  const expiry = expiryTint(days);
  const upgradable = agentUpgradable(server.agentVersion, latestAgent);
  const hasDraft = useXrayStore((state) => !!state.drafts[server.id]);
  const [upgrading, setUpgrading] = useState(false);
  return (
    <article
      aria-labelledby={`server-${server.id}`}
      data-row-id={server.id}
      className={cn(
        'group/card relative flex rise-in flex-col rounded-card bg-raised p-3.5 shadow-[inset_0_0_0_1px_var(--line-subtle)] transition-shadow duration-200 hover:shadow-[inset_0_0_0_1px_var(--line)] motion-reduce:transition-none',
        alerts.length > 0 &&
          'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_40%,transparent)] hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_60%,transparent)]',
        active && 'shadow-[inset_0_0_0_1px_var(--line-strong)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
        selection?.selected &&
          'bg-accent-soft/40 shadow-[inset_0_0_0_1.5px_var(--accent)] hover:shadow-[inset_0_0_0_1.5px_var(--accent)]',
        selection?.blocked && 'opacity-55',
      )}
      style={{
        animationDelay: `${Math.min(index, 12) * 50}ms`,
      }}
    >
      <header className="flex items-start gap-3">
        {selection && (
          <Checkbox
            checked={selection.selected}
            disabled={Boolean(selection.blocked)}
            onCheckedChange={selection.onToggle}
            aria-label={`选择 ${server.name}`}
            className="relative z-10 mt-2.5"
          />
        )}
        <ClientMark server={server} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 id={`server-${server.id}`} className="min-w-0 truncate text-14 leading-4 font-medium">
              {/* 整卡可点：伪元素铺满卡片，打开详情抽屉 */}
              {selection ? (
                <button
                  type="button"
                  onClick={selection.onToggle}
                  disabled={Boolean(selection.blocked)}
                  aria-pressed={selection.selected}
                  tabIndex={-1}
                  className="outline-none after:absolute after:inset-0 after:rounded-card disabled:cursor-not-allowed"
                >
                  {server.name}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpen}
                  aria-expanded={active}
                  className="outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
                >
                  {server.name}
                </button>
              )}
            </h2>
            {/* 收藏、状态与操作按钮同一行垂直居中；负外边距保持名称行高度不变。 */}
            <div className="-my-1.5 -mr-1 ml-auto flex shrink-0 items-center gap-0.5">
              {!selection && hasDraft && <span className="text-11 text-amber">有草稿</span>}
              {selection ? <SelectionNote selection={selection} /> : <ClientFavorite client={server} />}
              <span className="px-1.5">
                <ClientStatusLabel status={server.status} />
              </span>
              {!selection && (
                <>
                  <ButtonLink
                    variant="ghost"
                    size="icon-sm"
                    to={`/clients/${server.id}`}
                    aria-label={`打开 ${server.name} 详情页`}
                    title="打开详情页"
                    className="relative z-10 text-fg-3 hover:text-fg [&_svg]:size-3.5"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowUpRight} strokeWidth={1.75} />
                  </ButtonLink>
                  <MenuRoot>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${server.name} 操作`}
                          className="relative z-10 text-fg-3 hover:text-fg [&_svg]:size-3.5"
                        />
                      }
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
                    </MenuTrigger>
                    <MenuContent align="end" className="min-w-40">
                      <MenuGroup>
                        <MenuItem onClick={onOpen}>
                          <HugeiconsIcon aria-hidden="true" icon={PanelRight} />
                          快速查看
                        </MenuItem>
                        <MenuItem render={<Link to={`/clients/${server.id}`} />}>
                          <HugeiconsIcon aria-hidden="true" icon={ArrowUpRight} />
                          打开详情页
                        </MenuItem>
                        <MenuItem disabled={!address} onClick={() => copyText(address, ' IP')}>
                          <HugeiconsIcon aria-hidden="true" icon={Copy} />
                          复制 IP
                        </MenuItem>
                      </MenuGroup>
                      <MenuSeparator />
                      <MenuGroup>
                        <MenuItem onClick={() => actions.logs(server)}>查看日志</MenuItem>
                        <MenuItem onClick={() => actions.edit(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                          客户端设置
                        </MenuItem>
                        <MenuItem disabled={!reporting} onClick={() => actions.report(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={RefreshCw} />
                          立即上报
                        </MenuItem>
                        <MenuItem onClick={() => actions.toggleMaintenance(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Wrench} />
                          {server.status === 'maintenance' ? '结束维护' : '进入维护'}
                        </MenuItem>
                        <MenuItem onClick={() => void actions.toggleEnabled(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Power} />
                          {server.enabled ? '停用接入' : '启用接入'}
                        </MenuItem>
                        <MenuItem disabled={pending} onClick={() => setUpgrading(true)}>
                          <HugeiconsIcon aria-hidden="true" icon={Upgrade} />
                          升级 Agent
                          {upgradable && <span className="ml-auto text-11 text-accent-text">{latestAgent}</span>}
                        </MenuItem>
                      </MenuGroup>
                      <MenuSeparator />
                      <MenuGroup>
                        <MenuItem onClick={() => void actions.install(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Copy} />
                          复制安装命令
                        </MenuItem>
                        <MenuItem onClick={() => void actions.uninstall(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Copy} />
                          复制卸载命令
                        </MenuItem>
                        <MenuItem variant="destructive" onClick={() => void actions.remove(server)}>
                          <HugeiconsIcon aria-hidden="true" icon={Trash2} />
                          删除客户端
                        </MenuItem>
                      </MenuGroup>
                    </MenuContent>
                  </MenuRoot>
                </>
              )}
            </div>
          </div>
          <p className="mt-1 flex min-w-0 items-center gap-1.5 text-12 leading-4 text-fg-3">
            {(server.country || server.city) && (
              <>
                <span className="truncate" title={[server.country, server.city].filter(Boolean).join(' · ')}>
                  {[server.country, server.city].filter(Boolean).join(' · ')}
                </span>
                <span aria-hidden className="text-fg-4">
                  ·
                </span>
              </>
            )}
            {server.provider && (
              <>
                <span className="truncate">{server.provider}</span>
                <span aria-hidden className="text-fg-4">
                  ·
                </span>
              </>
            )}
            {address ? (
              <span className="truncate font-mono text-11">{address}</span>
            ) : (
              <span className="truncate">等待探针上报地区与 IP</span>
            )}
          </p>
        </div>
      </header>
      {alerts.length > 0 && <AlertStrip alerts={alerts} />}
      {upgrading && (
        <AgentUpgradeDialog
          online={server.online && server.enabled}
          id={server.id}
          name={server.name}
          onClose={() => setUpgrading(false)}
        />
      )}

      <div className={cn('mt-3 transition-opacity', (offline || !server.enabled) && 'opacity-55')}>
        <ServerMetrics server={server} />
      </div>

      <div className="mt-3 flex flex-col gap-2">
        <InfoRow label="延迟">
          {isps.map((isp) => (
            <span
              role="img"
              key={isp}
              title={networkProbeDescription(server.networkQuality?.operators[isp])}
              aria-label={networkProbeDescription(server.networkQuality?.operators[isp])}
              className="flex items-center gap-1.5"
            >
              <span className="text-fg-3">{ispLabels[isp]}</span>
              <PingValue ms={server.ping[isp]} />
            </span>
          ))}
        </InfoRow>
        <InfoRow label="丢包" wrap>
          {isps.map((isp) => (
            <span key={isp} className="flex items-center gap-1.5">
              <span className="text-fg-3">{ispLabels[isp]}</span>
              <NetworkLossValue value={server.networkQuality?.operators[isp]} />
            </span>
          ))}
          <span className="sr-only">最近一轮丢包率</span>
        </InfoRow>
        <InfoRow label="运行">
          <span className={cn('truncate tabular-nums', pending ? 'text-fg-3' : offline ? 'text-rose' : 'text-fg')}>
            {pending
              ? '等待首次上报'
              : !server.enabled
                ? '已停用接入'
                : offline
                  ? `离线 ${formatAgo(server.lastReportSeconds).replace('前', '')}`
                  : formatUptime(server.uptimeSeconds)}
          </span>
          {reporting && (
            <span className="ml-auto shrink-0 font-mono text-11 text-fg-3 tabular-nums" title="1 / 5 / 15 分钟负载">
              <span className="tnum">
                {server.load.map((value) => (value === null ? '—' : value.toFixed(2))).join('  ')}
              </span>
            </span>
          )}
        </InfoRow>
        <InfoRow label="版本">
          <span className={cn('truncate font-mono text-11', server.agentVersion ? 'text-fg-2' : 'text-fg-3')}>
            {server.agentVersion ? `Agent ${server.agentVersion}` : 'Agent 版本未上报'}
          </span>
          {!selection && upgradable && (
            <button
              type="button"
              onClick={() => setUpgrading(true)}
              className="relative z-10 ml-auto inline-flex h-4 shrink-0 items-center gap-1 rounded-xs bg-accent-soft px-1.5 text-11 text-accent-text outline-none hover:bg-accent-soft/70 focus-visible:shadow-[0_0_0_2px_var(--focus)]"
              title={`发布源最新版本 ${latestAgent}，点击在线更新`}
            >
              <span aria-hidden className="size-1.5 rounded-full bg-accent" />
              可更新 {latestAgent}
            </button>
          )}
        </InfoRow>
        <InfoRow label="流量">
          {server.trafficIncomplete && <span className="sr-only">数据不完整，仅统计已观测流量</span>}
          {traffic === null ? (
            <span className="text-fg">
              <span className="tnum">{formatGiB(server.trafficUsedGb)}</span>
              <span className="text-fg-3"> · 不限量</span>
            </span>
          ) : (
            <>
              <ThinBar ratio={traffic} tint={usageTint(traffic, server.tint)} className="min-w-0 flex-1" />
              <span className="shrink-0 text-fg-3 tabular-nums">
                <span className="text-fg tnum">{formatGiB(server.trafficUsedGb)}</span> /{' '}
                {formatGiB(server.trafficTotalGb ?? 0)}
              </span>
            </>
          )}
        </InfoRow>
      </div>

      <div className="-mx-3.5 mt-3 h-px bg-line-subtle" />

      <footer className="mt-3 flex min-w-0 items-center gap-2 text-12">
        <span className="shrink-0 font-medium tabular-nums">{formatPrice(server.price)}</span>
        <span aria-hidden className="text-fg-4">
          ·
        </span>
        <span
          className={cn(
            'flex min-w-0 items-center gap-1 tabular-nums',
            expiry ? tintClasses[expiry].text : 'text-fg-3',
          )}
          title={server.expiresAt ? formatDate(server.expiresAt) : '未设置'}
        >
          <HugeiconsIcon icon={CalendarClock} className="size-3 shrink-0" aria-hidden />
          <span className="truncate">
            {days < 0 ? `已过期 ${-days} 天` : Number.isFinite(days) ? `${days} 天后到期` : '未设置到期日'}
          </span>
        </span>
        {server.autoRenew && <Tag className="shrink-0">自动续费</Tag>}
        {!server.enabled && (
          <Tag tint="rose" className="shrink-0">
            已停用
          </Tag>
        )}
        <span className="ml-auto shrink-0 text-fg-3 tabular-nums">
          {reporting ? <span className="tnum">{formatAgo(server.lastReportSeconds)}</span> : '无上报'}
        </span>
      </footer>
    </article>
  );
}
