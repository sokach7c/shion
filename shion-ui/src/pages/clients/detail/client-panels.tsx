import { CopyIcon as Copy, SquarePenIcon as SquarePen } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useId } from 'react';
import { Button } from '@/components/ui/button';
import { OperatingSystemIcon } from '@/constants/icons';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { OverviewCard } from '@/pages/clients/detail/overview-card';
import {
  collectionItems,
  cycleLabels,
  daysLeft,
  expiryTint,
  formatBandwidth,
  formatCoordinates,
  formatPrice,
  formatUptime,
  isReporting,
  monthlyUsd,
  reported,
} from '@/services/clients/display';
import { type Client, connectionModeLabels } from '@/services/clients/model';
import { copyText } from '@/utils/clipboard';
import { formatDate, formatDateTime, formatGiB } from '@/utils/format';

/** 信息卡中的一节：标题与右侧操作，上方以分隔线与卡片标题或上一节隔开，整体左对齐。 */
function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 border-t border-line-subtle py-4 last:pb-0">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h3 id={id} className="min-w-0 text-13 font-medium text-fg">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
function Rows({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-13">{children}</dl>;
}
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-12 leading-5 text-fg-3">{label}</dt>
      <dd className="min-w-0 truncate text-fg">{children}</dd>
    </>
  );
}
function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-12">{children}</span>;
}
function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={label} className="text-fg-3" onClick={onClick}>
      <HugeiconsIcon aria-hidden="true" icon={SquarePen} />
    </Button>
  );
}

/** 概况：备注为普通正文，下方以分隔线隔开，托管信息与其他面板同款「名称 / 值」两列文字行，分组前带客户端标识色圆点。 */
export function OverviewPanel({ server, onEdit }: { server: Client; onEdit: () => void }) {
  const muted = 'text-fg-4';
  return (
    <Panel title="概况" aside={<EditButton label="编辑概况" onClick={onEdit} />}>
      {server.notes ? (
        <p className="rounded-control bg-inset/60 px-3 py-2.5 text-13 leading-relaxed text-pretty whitespace-pre-line text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {server.notes}
        </p>
      ) : (
        <p className="rounded-control border border-dashed border-line px-3 py-2.5 text-13 text-fg-3">
          暂无备注。
          <button
            type="button"
            onClick={onEdit}
            className="ml-1 rounded-xs text-fg-2 underline-offset-4 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            补充用途或维护信息
          </button>
        </p>
      )}
      <div>
        <Rows>
          <Row label="分组">
            <span className="inline-flex max-w-full items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{
                  backgroundColor: 'var(--client-chart-primary, var(--accent))',
                }}
              />
              <span className={cn('truncate', !server.group && muted)}>{server.group || '未分组'}</span>
            </span>
          </Row>
          <Row label="服务商">
            <span className={cn(!server.provider && muted)}>{server.provider || '未填写'}</span>
          </Row>
          <Row label="线路">
            <span className={cn(!server.routeInfo && muted)}>{server.routeInfo || '未填写'}</span>
          </Row>
          <Row label="带宽">
            <span className={cn('tnum', server.bandwidthMbps === null && muted)}>
              {formatBandwidth(server.bandwidthMbps)}
            </span>
          </Row>
        </Rows>
      </div>
    </Panel>
  );
}
export function SystemPanel({ server }: { server: Client }) {
  return (
    <Panel
      title="系统"
      aside={
        server.ip ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="复制 IP"
            title="复制 IP"
            className="text-fg-3"
            onClick={() => copyText(server.ip, ' IP')}
          >
            <HugeiconsIcon aria-hidden="true" icon={Copy} />
          </Button>
        ) : undefined
      }
    >
      <Rows>
        <Row label="IPv4">
          <Mono>{reported(server.ip)}</Mono>
        </Row>
        <Row label="连接域名">
          <Mono>{server.domain || '未设置'}</Mono>
        </Row>
        {server.showIpv6 && (
          <Row label="IPv6">
            <Mono>{reported(server.ipv6, '无')}</Mono>
          </Row>
        )}
        <Row label="国家 / 地区">{reported(server.country, '未知')}</Row>
        <Row label="城市">{reported(server.city, '未知')}</Row>
        <Row label="经度 / 纬度">
          <Mono>{formatCoordinates(server)}</Mono>
        </Row>
        <Row label="主机名">
          <Mono>{reported(server.hostname)}</Mono>
        </Row>
        <Row label="系统">
          <span className="inline-flex items-center gap-1.5">
            <OperatingSystemIcon os={server.os} className="size-4 shrink-0" />
            {reported(server.os)}
          </span>
        </Row>
        <Row label="内核">
          <Mono>{reported(server.kernel)}</Mono>
        </Row>
        <Row label="架构">
          {reported(server.arch)}
          {server.virt && <span className="text-fg-3"> · {server.virt}</span>}
        </Row>
        <Row label="处理器">
          {reported(server.cpuModel)}
          {Boolean(server.cores) && <span className="text-fg-3"> · {server.cores} 核</span>}
        </Row>
        <Row label="运行时间">{isReporting(server) ? formatUptime(server.uptimeSeconds) : '—'}</Row>
        {isReporting(server) && (
          <Row label="进程数">
            <span className="tabular-nums">{server.processes ?? '—'}</span>
          </Row>
        )}
      </Rows>
    </Panel>
  );
}

/** 接入与采集（原项目「连接与接入」「采集策略」）：配置项与逐项采集状态。 */
export function AccessPanel({ server, onEdit }: { server: Client; onEdit: () => void }) {
  return (
    <Panel
      title="接入与采集"
      aside={
        <span className="flex items-center gap-1">
          <span className="flex items-center gap-1.5 text-12 text-fg-3">
            <span aria-hidden className={cn('size-1.5 rounded-full', server.enabled ? 'bg-teal' : 'bg-rose')} />
            {server.enabled ? '已启用' : '已停用'}
          </span>
          <EditButton label="编辑接入与采集" onClick={onEdit} />
        </span>
      }
    >
      <Rows>
        <Row label="连接模式">{connectionModeLabels[server.connectionMode]}</Row>
        <Row label="管理地址">
          {server.agentAddress ? <Mono>{server.agentAddress}</Mono> : <span className="text-fg-3">使用主动连接</span>}
        </Row>
        <Row label="探针版本">
          <Mono>{reported(server.agentVersion, '未部署')}</Mono>
        </Row>
        <Row label="网卡展示累计">{formatGiB(server.displayTrafficGb)}</Row>
        <Row label="展示重置时间">{server.displayResetAt ? formatDateTime(server.displayResetAt) : '尚未重置'}</Row>
        <Row label="IPv6">{server.showIpv6 ? '显示' : '隐藏'}</Row>
      </Rows>
      <ul className="flex flex-col gap-2 border-t border-dashed border-line-subtle pt-3">
        {collectionItems(server.collection).map((item) => (
          <li key={item.key} className="flex items-center justify-between gap-3 text-13">
            {item.label}
            <span className="flex items-center gap-1.5 text-12 text-fg-3">
              <span aria-hidden className={cn('size-1.5 rounded-full', item.enabled ? 'bg-teal' : 'bg-fg-4')} />
              {item.enabled ? '采集中' : '未启用'}
            </span>
          </li>
        ))}
      </ul>
      {server.connectionMode === 'pull' && (
        <p className="text-12 text-pretty text-fg-3">Pull 模式仅提供网卡速率和流量，不采集 CPU、内存、磁盘。</p>
      )}
    </Panel>
  );
}
export function BillingPanel({ server }: { server: Client }) {
  const days = daysLeft(server.expiresAt);
  const expiry = expiryTint(days);
  return (
    <Panel
      title="账单"
      aside={
        <span className="rounded-pill bg-inset px-2 py-0.5 text-13 font-medium tabular-nums shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {formatPrice(server.price)}
        </span>
      }
    >
      <Rows>
        <Row label="服务商">{server.provider || '未填写'}</Row>
        <Row label="计费周期">按{cycleLabels[server.price.cycle]}</Row>
        <Row label="折合月费">
          <span className="tabular-nums">
            {server.price.amount ? `约 $${monthlyUsd(server.price).toFixed(2)}` : '免费'}
          </span>
        </Row>
        <Row label="购买日期">
          <span className="tabular-nums">{server.purchaseDate ?? '未设置'}</span>
        </Row>
        <Row label="到期时间">
          <span className="tabular-nums">{server.expiresAt ? formatDate(server.expiresAt) : '未设置'}</span>
          <span className={cn('ml-2 text-12 tabular-nums', expiry ? tintClasses[expiry].text : 'text-fg-3')}>
            {days < 0 ? `已过期 ${-days} 天` : Number.isFinite(days) ? `剩 ${days} 天` : '未设置到期日'}
          </span>
        </Row>
        <Row label="自动续费">{server.autoRenew ? '已开启' : '未开启'}</Row>
      </Rows>
    </Panel>
  );
}

/** 右栏客户端信息卡：概况、系统、接入与采集、账单四节合为一张默认卡片，节间以分隔线隔开。 */
export function ProfileCard({ server, onEdit }: { server: Client; onEdit: () => void }) {
  return (
    <OverviewCard title="客户端信息" bodyClassName="flex flex-col">
      <OverviewPanel server={server} onEdit={onEdit} />
      <SystemPanel server={server} />
      <AccessPanel server={server} onEdit={onEdit} />
      <BillingPanel server={server} />
    </OverviewCard>
  );
}
