import {
  CopyIcon as Copy,
  Download01Icon as Download,
  EllipsisIcon as Ellipsis,
  FileTextIcon as FileText,
  Link02Icon as Link2,
  PowerIcon as Power,
  RefreshCwIcon as RefreshCw,
  Settings02Icon as Settings2,
  TerminalIcon as Terminal,
  TrashIcon as Trash2,
  Wrench01Icon as Wrench,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useState } from 'react';
import { downloadClientGeodataApi } from '@/apis/xray';
import { CountryFlag } from '@/components/display/country-flag';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast';
import { OperatingSystemIcon } from '@/constants/icons';
import { presetColorVar, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { ClientFavorite } from '@/pages/clients/client-favorite';
import { ClientMark } from '@/pages/clients/client-visuals';
import { AgentStatusBadge } from '@/pages/clients/detail/operations/agent-status';
import { ClientToolsDialog } from '@/pages/clients/detail/operations/client-tools-dialog';
import { FakeSiteBadge } from '@/pages/clients/detail/operations/fake-site';
import { XrayBadge } from '@/pages/clients/detail/xray/controls';
import type { ClientActions } from '@/pages/clients/use-client-actions';
import { clientAddress, isReporting, statusMeta } from '@/services/clients/display';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { copyText } from '@/utils/clipboard';

/** 头部标签（分组、虚拟化、自定义标签）。 */
const chipClass =
  'inline-flex h-5 items-center rounded-pill bg-raised/70 px-1.5 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]';

/** 名称后的接入状态：在线 / 高负载带脉冲。 */
function StatusPill({ server }: { server: Client }) {
  const status = statusMeta[server.status];
  const tone = !server.enabled || server.status === 'offline' ? 'rose' : status.tint;
  const reporting = isReporting(server);
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-pill px-2 text-12 font-medium',
        tone ? cn(tintClasses[tone].soft, tintClasses[tone].text) : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 rounded-full',
          tone ? tintClasses[tone].fill : 'border border-dashed border-fg-3',
          reporting && 'animate-pulse motion-reduce:animate-none',
        )}
      />
      {server.enabled ? status.label : '已停用接入'}
    </span>
  );
}

/**
 * 详情页头部卡片：客户端标识色的淡光晕作底；左侧标识、名称、状态、地址与身份信息，右侧为操作；
 * 下方分隔出「运行组件」一行（Agent / Xray / 伪装网站，点击打开对应管理弹窗）。
 */
export function ClientHeader({ server, actions }: { server: Client; actions: ClientActions }) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const cache = useQueryClient();
  const updateGeodata = useMutation({
    mutationFn: () => downloadClientGeodataApi(server.id),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.inbox });
      void cache.invalidateQueries({ queryKey: queryKeys.clients.xray(server.id) });
      toast.success('已触发 GEO 数据更新', {
        description: 'Agent 正在下载并验证最新 GEO 文件，若出现异常可在 Agent 日志中查看。',
      });
    },
  });
  const address = clientAddress(server);
  const reporting = isReporting(server);
  const location = [server.city, server.country].filter(Boolean).join(' · ');
  const identity = [server.provider, server.hostname].filter(Boolean);
  const chips = [server.group, server.virt, ...server.tags].filter(Boolean);

  return (
    <section
      aria-label={`${server.name} 基本信息`}
      className="relative isolate overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
      style={{ '--client-tint': presetColorVar(server.tint) } as CSSProperties}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_60%_120%_at_0%_0%,color-mix(in_oklab,var(--client-tint)_13%,transparent),transparent_70%)]"
      />
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4 px-5 pt-5 pb-4">
        <div className="flex min-w-0 items-start gap-4">
          <ClientMark
            server={server}
            className="size-14 rounded-card shadow-[0_8px_20px_-12px_var(--client-tint)]"
            iconClassName="size-8"
          />
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-20 leading-7 font-medium tracking-tight text-balance text-fg">{server.name}</h1>
              <ClientFavorite client={server} variant="chip" />
              <StatusPill server={server} />
            </div>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-fg-2">
              {address ? (
                <button
                  type="button"
                  onClick={() => void copyText(address, ' IP')}
                  title="复制 IP"
                  className="group/ip inline-flex items-center gap-1.5 rounded-xs font-mono text-12 text-fg outline-none hover:text-accent-text focus-visible:shadow-[0_0_0_2px_var(--focus)]"
                >
                  {address}
                  <HugeiconsIcon
                    icon={Copy}
                    className="size-3 text-fg-3 opacity-60 transition-opacity group-hover/ip:opacity-100 group-focus-visible/ip:opacity-100"
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <span className="font-mono text-12 text-fg-3">等待探针上报</span>
              )}
              {location && (
                <span className="flex items-center gap-1.5">
                  <Dot />
                  {server.country && <CountryFlag country={server.country} className="size-3.5" />}
                  {location}
                </span>
              )}
              {server.os && (
                <span className="flex items-center gap-1.5">
                  <Dot />
                  <OperatingSystemIcon os={server.os} className="size-4 shrink-0" />
                  {server.os}
                </span>
              )}
              {identity.map((part) => (
                <span key={part} className="flex items-center gap-2">
                  <Dot />
                  {part}
                </span>
              ))}
            </p>
            {chips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {chips.map((chip) => (
                  <span key={chip} className={chipClass}>
                    {chip}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" className="pl-2" disabled={!reporting} onClick={() => actions.report(server)}>
            <HugeiconsIcon aria-hidden="true" icon={RefreshCw} className="text-fg-3" strokeWidth={1.75} />
            立即上报
          </Button>
          <Button variant="outline" className="pl-2" onClick={() => actions.logs(server)}>
            <HugeiconsIcon aria-hidden="true" icon={FileText} className="text-fg-3" strokeWidth={1.75} />
            日志
          </Button>
          <Button variant="outline" className="pl-2" onClick={() => actions.edit(server)} aria-keyshortcuts="E">
            <HugeiconsIcon aria-hidden="true" icon={Settings2} className="text-fg-3" strokeWidth={1.75} />
            设置
            <Kbd className="ml-0.5">E</Kbd>
          </Button>
          <MenuRoot>
            <MenuTrigger render={<Button variant="outline" size="icon-sm" aria-label={`${server.name} 更多操作`} />}>
              <HugeiconsIcon aria-hidden="true" icon={Ellipsis} strokeWidth={1.75} />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-40">
              <MenuGroup>
                <MenuItem onClick={() => void copyText(window.location.href, '页面链接')}>
                  <HugeiconsIcon aria-hidden="true" icon={Link2} />
                  复制页面链接
                </MenuItem>
                <MenuItem disabled={!address} onClick={() => void copyText(address, ' IP')}>
                  <HugeiconsIcon aria-hidden="true" icon={Copy} />
                  复制 IP
                </MenuItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem onClick={() => setToolsOpen(true)}>
                  <HugeiconsIcon aria-hidden="true" icon={Terminal} />
                  实用工具
                </MenuItem>
                <MenuItem
                  disabled={!server.online || !server.enabled || updateGeodata.isPending}
                  onClick={() => updateGeodata.mutate()}
                >
                  <HugeiconsIcon aria-hidden="true" icon={Download} />
                  {updateGeodata.isPending ? '正在下发 GEO 更新…' : '立即更新 GEO 数据'}
                </MenuItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem onClick={() => actions.toggleMaintenance(server)}>
                  <HugeiconsIcon aria-hidden="true" icon={Wrench} />
                  {server.status === 'maintenance' ? '结束维护' : '进入维护'}
                </MenuItem>
                <MenuItem onClick={() => void actions.toggleEnabled(server)}>
                  <HugeiconsIcon aria-hidden="true" icon={Power} />
                  {server.enabled ? '停用接入' : '启用接入'}
                </MenuItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuItem onClick={() => void actions.resetDisplay(server)}>重置网卡展示累计</MenuItem>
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
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-subtle bg-inset/40 px-5 py-2.5">
        <span className="mono-label">运行组件</span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <AgentStatusBadge server={server} />
          <XrayBadge server={server} />
          <FakeSiteBadge server={server} />
        </div>
      </div>
      <ClientToolsDialog open={toolsOpen} onClose={() => setToolsOpen(false)} server={server} />
    </section>
  );
}

function Dot() {
  return (
    <span aria-hidden="true" className="text-fg-4">
      ·
    </span>
  );
}
