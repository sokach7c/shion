import {
  BracesIcon as Braces,
  ChevronRightIcon as ChevronRight,
  CopyIcon as Copy,
  EllipsisIcon as Ellipsis,
  Settings02Icon as Settings2,
  TrashIcon as Trash2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Pill } from '@/components/display/pill';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { DragHandle } from '@/components/ui/sortable-list';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { SummaryLabel } from '@/pages/clients/detail/summary';
import { InboundRate, InboundTrafficPanel } from '@/pages/clients/detail/xray/inbounds/metrics-panel';
import { copySavedEntry, maskSecret } from '@/pages/clients/detail/xray/shared';
import {
  flowLabels,
  hasTransport,
  networkLabels,
  protocolHints,
  protocolLabels,
  protocolTone,
  securityLabels,
} from '@/services/xray/model';
import type { XrayInbound } from '@/services/xray/types';
import { copyText } from '@/utils/clipboard';

export const transportOf = (inbound: XrayInbound) =>
  inbound.protocol === 'hysteria'
    ? 'QUIC'
    : hasTransport(inbound.protocol)
      ? networkLabels[inbound.transport.network]
      : inbound.protocol === 'shadowsocks'
        ? inbound.ss.network.toUpperCase()
        : 'TCP';

export const securityOf = (inbound: XrayInbound) =>
  inbound.protocol === 'shadowsocks' ? 'AEAD' : securityLabels[inbound.security];

// 窄屏只留入站、速率与操作；md 起显示端口，xl 再显示传输与安全。
// 表头与每行各自成网格，列宽必须全部固定（末列 = 开关 2.25rem + 间距 + 菜单 1.5rem），否则 auto 列会让各行列线错开。
export const rowGrid =
  'grid grid-cols-[1.25rem_1.25rem_minmax(0,1fr)_6.5rem_4rem] items-center gap-x-3 md:grid-cols-[1.25rem_1.25rem_minmax(0,1fr)_7rem_7rem_4rem] xl:grid-cols-[1.25rem_1.25rem_minmax(0,1fr)_7rem_5.5rem_5rem_7rem_4rem]';

/** 等宽值 + 复制。 */
export function CopyValue({ value, label, display }: { value: string; label: string; display?: string }) {
  if (!value) return <span className="text-fg-3">未设置</span>;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 truncate font-mono text-12">{display ?? value}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`复制${label}`}
        title={`复制${label}`}
        className="shrink-0 text-fg-3"
        onClick={() => copyText(value, label)}
      >
        <HugeiconsIcon aria-hidden="true" icon={Copy} />
      </Button>
    </span>
  );
}

export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-12 leading-6 text-fg-3">{label}</dt>
      <dd className="flex min-h-6 min-w-0 items-center text-13">{children}</dd>
    </>
  );
}

/** 展开区左侧：客户端连接这台服务器需要的参数。 */
export function ConnectionDetails({ inbound, host }: { inbound: XrayInbound; host: string }) {
  const { transport, tls, reality, ipFilter } = inbound;
  const address = host ? `${host.includes(':') ? `[${host}]` : host}:${inbound.port}` : '';
  const streamExtra =
    transport.network === 'grpc'
      ? transport.serviceName && `serviceName ${transport.serviceName}`
      : [
          transport.path && `path ${transport.path}`,
          transport.host && `host ${transport.host}`,
          transport.network === 'xhttp' && `mode ${transport.mode}`,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
      <DetailRow label="地址">
        <CopyValue value={address} label="连接地址" />
      </DetailRow>
      {inbound.listen && (
        <DetailRow label="监听">{<span className="font-mono text-12">{inbound.listen}</span>}</DetailRow>
      )}
      {inbound.protocol === 'vless' && <DetailRow label="流控">{flowLabels[inbound.flow || '']}</DetailRow>}
      <DetailRow label="传输">
        <span className="truncate">
          {transportOf(inbound)}
          {hasTransport(inbound.protocol) && streamExtra && (
            <span className="font-mono text-12 text-fg-3"> · {streamExtra}</span>
          )}
        </span>
      </DetailRow>
      {inbound.protocol === 'shadowsocks' ? (
        <DetailRow label="加密">
          <span className="font-mono text-12">{inbound.ss.method}</span>
        </DetailRow>
      ) : inbound.security === 'reality' ? (
        <>
          <DetailRow label="安全">REALITY · {reality.fingerprint}</DetailRow>
          <DetailRow label="目标">
            <span className="truncate font-mono text-12">{reality.target || '未设置'}</span>
          </DetailRow>
          <DetailRow label="SNI">
            <span className="truncate font-mono text-12">{reality.serverNames.join(', ') || '未设置'}</span>
          </DetailRow>
          <DetailRow label="公钥">
            <CopyValue value={reality.publicKey} label="REALITY 公钥" display={maskSecret(reality.publicKey)} />
          </DetailRow>
          <DetailRow label="Short ID">
            <span className="truncate font-mono text-12">
              {reality.shortIds.map((id) => id || '空 ID').join(', ') || '未配置'}
            </span>
          </DetailRow>
        </>
      ) : inbound.security === 'tls' ? (
        <>
          <DetailRow label="安全">TLS{tls.alpn.length ? ` · ${tls.alpn.join(' / ')}` : ''}</DetailRow>
          <DetailRow label="SNI">
            <span className="truncate font-mono text-12">{tls.serverName || '未设置'}</span>
          </DetailRow>
        </>
      ) : (
        <DetailRow label="安全">
          <span className="text-fg-3">无</span>
        </DetailRow>
      )}
      {ipFilter && ipFilter.mode !== 'off' && (
        <DetailRow label="来源名单">
          <span className="truncate" title={ipFilter.entries.join('、')}>
            {ipFilter.mode === 'allow' ? '白名单' : '黑名单'} · {ipFilter.entries.slice(0, 3).join('、') || '暂无规则'}
            {ipFilter.entries.length > 3 && ` 等 ${ipFilter.entries.length} 条`}
          </span>
        </DetailRow>
      )}
      <DetailRow label="嗅探">
        {inbound.sniffing.enabled ? (
          <span className="font-mono text-12">{inbound.sniffing.destOverride.join(' / ') || '已开启'}</span>
        ) : (
          <span className="text-fg-3">关闭</span>
        )}
      </DetailRow>
    </dl>
  );
}

export function InboundRow({
  serverId,
  inbound,
  host,
  conflict,
  expanded,
  onExpand,
  onEdit,
  onChange,
  onDelete,
}: {
  inbound: XrayInbound;
  host: string;
  conflict: boolean;
  serverId: string;
  expanded: boolean;
  onExpand: () => void;
  onEdit: () => void;
  onChange: (inbound: XrayInbound) => void;
  onDelete: () => void;
}) {
  const panelId = `inbound-${inbound.id}-details`;
  const { ipFilter } = inbound;

  return (
    <div className={cn('bg-raised', !inbound.enable && 'bg-inset/30')}>
      <div className={cn(rowGrid, 'relative px-3 py-2.5 hover:bg-hover')}>
        <DragHandle />
        <HugeiconsIcon
          icon={ChevronRight}
          aria-hidden
          className={cn(
            'size-3.5 text-fg-3 transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90',
          )}
        />
        <div className={cn('flex min-w-0 items-center gap-2.5', !inbound.enable && 'opacity-60')}>
          <Pill tone={protocolTone[inbound.protocol]} className="w-[4.75rem] justify-center">
            {protocolLabels[inbound.protocol]}
          </Pill>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5">
              <button
                type="button"
                onClick={onExpand}
                aria-expanded={expanded}
                aria-controls={panelId}
                className="max-w-full truncate font-mono text-13 font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
              >
                {inbound.tag}
              </button>
              {inbound.forbidDirectUse && <Pill tone="amber">禁止直用</Pill>}
              {ipFilter && ipFilter.mode !== 'off' && (
                <Pill tone={ipFilter.mode === 'allow' ? 'teal' : 'amber'}>
                  {ipFilter.mode === 'allow' ? '白名单' : '黑名单'} {ipFilter.entries.length}
                </Pill>
              )}
            </div>
            <p className="truncate text-12 text-fg-3">{inbound.remark || protocolHints[inbound.protocol]}</p>
          </div>
        </div>
        <span
          className={cn(
            'hidden truncate font-mono text-12 md:block',
            conflict ? 'text-rose' : 'text-fg',
            !inbound.enable && 'opacity-60',
          )}
          title={conflict ? '与其他启用的入站端口冲突' : undefined}
        >
          {inbound.listen ? `${inbound.listen}:` : ':'}
          {inbound.port}
          {conflict && <span className="sr-only">（端口冲突）</span>}
        </span>
        <span className={cn('hidden truncate text-13 xl:block', !inbound.enable && 'opacity-60')}>
          {transportOf(inbound)}
        </span>
        <span className={cn('hidden truncate text-13 xl:block', !inbound.enable && 'opacity-60')}>
          {securityOf(inbound)}
        </span>
        <InboundRate id={serverId} editorId={inbound.id} dimmed={!inbound.enable} />

        <div className="relative z-10 flex items-center gap-1">
          <Switch
            aria-label={`${inbound.enable ? '停用' : '启用'}入站 ${inbound.tag}`}
            checked={inbound.enable}
            onChange={(enable) => onChange({ ...inbound, enable })}
          />
          <MenuRoot>
            <MenuTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={`${inbound.tag} 操作`} className="text-fg-3" />
              }
            >
              <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-40">
              <MenuGroup>
                <MenuItem onClick={onEdit}>
                  <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                  编辑
                </MenuItem>
                <MenuItem disabled={!inbound.enable} onClick={() => copySavedEntry(serverId, 'inbounds', inbound.tag)}>
                  <HugeiconsIcon aria-hidden="true" icon={Braces} />
                  复制 JSON
                </MenuItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem variant="destructive" onClick={onDelete}>
                  <HugeiconsIcon aria-hidden="true" icon={Trash2} />
                  删除
                </MenuItem>
              </MenuGroup>
            </MenuContent>
          </MenuRoot>
        </div>
      </div>
      {expanded && (
        <section
          id={panelId}
          aria-label={`${inbound.tag} 详情`}
          className="grid gap-6 border-t border-line-subtle bg-inset/30 py-4 pr-4 pl-[3.25rem] max-md:pl-4 md:grid-cols-2"
        >
          <div className="min-w-0 md:col-span-2">
            <InboundTrafficPanel id={serverId} editorId={inbound.id} />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <SummaryLabel>连接信息</SummaryLabel>
            <ConnectionDetails inbound={inbound} host={host} />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <SummaryLabel>用户授权</SummaryLabel>
              <Button variant="outline" size="xs" className="gap-1.5 bg-surface" onClick={onEdit}>
                <HugeiconsIcon aria-hidden="true" icon={Settings2} className="size-3" />
                编辑入站
              </Button>
            </div>
            <p className="text-13 text-fg-3">
              {inbound.forbidDirectUse
                ? '已禁止直接使用，仅供节点间出站或路由引用。'
                : '仅允许通过套餐获授权的用户连接。请在用户订阅中管理授权并获取连接凭据。'}
            </p>
          </div>
        </section>
      )}
    </div>
  );
}
