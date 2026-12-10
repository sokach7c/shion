import { CopyIcon as Copy, SquareLock02Icon as Lock } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import type { ClashNode } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { Monogram } from '@/components/display/monogram';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogRoot, DialogTitle } from '@/components/ui/dialog';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { NodeRow } from '@/pages/nodes/nodes-table';
import { proxyYaml, securityOf, typeLabel } from '@/services/nodes/model';
import { flowLabels } from '@/services/xray/model';
import type { Flow } from '@/services/xray/types';
import { hueOf } from '@/utils/avatar';
import { copyText } from '@/utils/clipboard';
import { formatDateTime } from '@/utils/format';

const hostPort = (host: string, port: number) =>
  `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host || '地址未配置'}:${port}`;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/* ---------------------------------------------------------------------------
 * 详情的组成部分：头部（协议标记、名称、类型与来源、状态）、摘要条、分组列表。
 * ------------------------------------------------------------------------- */

type Info = { label: string; value: ReactNode; copy?: string; mono?: boolean };

function Header({ row, status }: { row: NodeRow; status: ReactNode }) {
  const label = typeLabel(row.type);
  return (
    <div className="flex shrink-0 items-start gap-3 px-5 pt-5 pr-12 pb-4">
      <Monogram label={label} initials={label.slice(0, 2)} hue={hueOf(row.type)} size={40} />
      <div className="min-w-0 flex-1">
        <DialogTitle className="truncate text-16 leading-6 font-medium text-fg">{row.name || '未命名入站'}</DialogTitle>
        <DialogDescription className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-12 text-fg-3">
          <Tag tint="violet">外部入站</Tag>
          <span className="min-w-0 truncate">{row.group || '未分组'}</span>
          <span aria-hidden="true" className="text-fg-4">
            ·
          </span>
          {status}
        </DialogDescription>
      </div>
    </div>
  );
}

/** 摘要条：四格等分，格间 1px 分隔；窄屏两列。 */
function Summary({ items }: { items: Info[] }) {
  return (
    <dl className="grid shrink-0 grid-cols-2 gap-px overflow-hidden rounded-control bg-line-subtle shadow-[0_0_0_1px_var(--line-subtle)] sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-1 bg-inset px-3 py-2.5">
          <dt className="mono-label text-fg-3">{item.label}</dt>
          <dd
            className={cn('min-w-0 truncate text-13 font-medium text-fg', item.mono && 'font-mono text-12')}
            title={typeof item.value === 'string' ? item.value : undefined}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 分组列表：标题 + 左标签右值；空值行不显示，整组为空时不渲染。 */
function Section({ title, rows }: { title: string; rows: Info[] }) {
  const shown = rows.filter((item) => item.value !== '' && item.value !== null && item.value !== undefined);
  if (!shown.length) return null;
  return (
    <section className="flex shrink-0 flex-col gap-1.5">
      <h3 className="text-12 font-medium text-fg-2">{title}</h3>
      <dl className="flex flex-col divide-y divide-line-subtle overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        {shown.map((item) => (
          <div key={item.label} className="grid grid-cols-[7.5rem_minmax(0,1fr)]">
            <dt className="flex min-h-9 items-center bg-inset/50 px-3 text-12 text-fg-3">{item.label}</dt>
            <dd className="group/value flex min-h-9 min-w-0 items-center gap-2 px-3 text-13 text-fg">
              <span
                className={cn('min-w-0 flex-1 truncate', item.mono && 'font-mono text-12')}
                title={typeof item.value === 'string' && !item.copy ? item.value : undefined}
              >
                {item.value}
              </span>
              {item.copy && (
                <button
                  type="button"
                  aria-label={`复制${item.label}`}
                  title={`复制${item.label}`}
                  onClick={() => void copyText(item.copy ?? '', item.label)}
                  className="grid size-6 shrink-0 place-items-center rounded-control text-fg-3 opacity-0 transition-opacity outline-none group-hover/value:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:shadow-[0_0_0_2px_var(--focus)] max-md:opacity-100"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Copy} className="size-3.5" strokeWidth={1.75} />
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Footer({ note, children }: { note: string; children: ReactNode }) {
  return (
    <DialogFooter className="justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
      <p className="flex min-w-0 items-center gap-1.5 text-12 text-fg-3">
        <HugeiconsIcon aria-hidden="true" icon={Lock} className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="min-w-0 text-pretty">{note}</span>
      </p>
      <div className="flex shrink-0 items-center justify-end gap-2">{children}</div>
    </DialogFooter>
  );
}

/* ---------------------------------------------------------------------------
 * 外部入站：导入或订阅同步保存的节点快照，只展示保存的参数。
 * ------------------------------------------------------------------------- */

const flowLabel = (flow: string) => (flow in flowLabels ? flowLabels[flow as Flow] : flow);

function ExternalDetail({ row, onClose }: { row: NodeRow; onClose: () => void }) {
  const { node } = row;
  const config: ClashNode = node.config;
  const synced = Boolean(node.subscription_id);
  const network = text(config.network) || 'tcp';
  const ws = object(config['ws-opts']);
  const xhttp = object(config['xhttp-opts']);
  const reality = object(config['reality-opts']);
  const security = securityOf(config);
  const secret = text(config.uuid) || text(config.password);
  const sni = text(config.servername) || text(config.sni);
  const alpn = Array.isArray(config.alpn) ? config.alpn.join(', ') : '';
  const fingerprint = text(config['client-fingerprint']);
  const address = hostPort(row.server, row.port);
  const layers = [network !== 'tcp' && network.toUpperCase(), security].filter(Boolean).join(' · ');
  return (
    <>
      <Header row={row} status={<span>{synced ? '订阅同步快照' : '导入快照'}</span>} />
      <FormDialogBody className="gap-5">
        <Summary
          items={[
            { label: '协议', value: typeLabel(row.type) },
            { label: '地址', value: address, mono: true },
            { label: '传输 / 安全', value: layers || '—' },
            { label: '更新时间', value: formatDateTime(node.updated_at) },
          ]}
        />
        <Section
          title="基本"
          rows={[
            { label: '分组', value: node.source },
            { label: '来源', value: synced ? '订阅同步（随订阅刷新）' : '手动导入' },
            { label: '导入时间', value: formatDateTime(node.created_at) },
            {
              label: '原始链接',
              value: node.original_link ? '已保留' : '未保留',
              copy: node.original_link ?? undefined,
            },
            {
              label: '地址重复',
              value: row.duplicate ? <span className="text-amber">与其他外部入站地址相同</span> : '',
            },
          ]}
        />
        <Section
          title="连接"
          rows={[
            { label: '服务器', value: address, copy: row.server || undefined, mono: true },
            { label: '用户名', value: text(config.username) },
            { label: '加密方式', value: text(config.cipher), mono: true },
            { label: '凭据', value: secret ? '••••••••' : '', copy: secret || undefined },
            { label: '流控', value: text(config.flow) ? flowLabel(text(config.flow)) : '' },
          ]}
        />
        {network !== 'tcp' && (
          <Section
            title="传输"
            rows={[
              { label: '方式', value: network.toUpperCase() },
              { label: '路径', value: text(ws.path) || text(xhttp.path), mono: true },
              { label: 'Host', value: text(object(ws.headers).Host) || text(xhttp.host), mono: true },
              { label: 'gRPC 服务名', value: text(object(config['grpc-opts'])['grpc-service-name']), mono: true },
              { label: 'XHTTP 模式', value: text(xhttp.mode) },
            ]}
          />
        )}
        {security && (
          <Section
            title={security}
            rows={[
              { label: 'SNI', value: sni, mono: true },
              { label: 'ALPN', value: alpn },
              { label: '指纹', value: fingerprint },
              {
                label: '证书校验',
                value: config['skip-cert-verify'] === true ? <span className="text-amber">已跳过</span> : '',
              },
              {
                label: '公钥',
                value: text(reality['public-key']),
                copy: text(reality['public-key']) || undefined,
                mono: true,
              },
              { label: 'Short ID', value: text(reality['short-id']), mono: true },
            ]}
          />
        )}
      </FormDialogBody>
      <Footer note={synced ? '订阅同步的节点快照，随订阅刷新更新。' : '导入时保存的节点快照，不代表远端实时状态。'}>
        <MenuRoot>
          <MenuTrigger render={<Button variant="outline" className="gap-1.5" />}>
            <HugeiconsIcon aria-hidden="true" icon={Copy} className="size-3.5" />
            复制配置
          </MenuTrigger>
          <MenuContent align="end" side="top" className="min-w-36">
            <MenuGroup>
              <MenuItem onClick={() => void copyText(proxyYaml(config), 'Clash 配置')}>Clash 配置</MenuItem>
              <MenuItem onClick={() => void copyText(JSON.stringify(config, null, 2), '节点配置')}>JSON 配置</MenuItem>
              <MenuItem
                disabled={!node.original_link}
                onClick={() => void copyText(node.original_link ?? '', '导入时原始链接')}
              >
                原始链接
              </MenuItem>
            </MenuGroup>
          </MenuContent>
        </MenuRoot>
        <Button variant="ghost" onClick={onClose}>
          关闭
        </Button>
      </Footer>
    </>
  );
}

/** 外部入站只读详情弹窗。 */
export function InboundDialog({ row, open, onClose }: { row: NodeRow; open: boolean; onClose: () => void }) {
  return (
    <DialogRoot open={open} onOpenChange={(next) => !next && onClose()}>
      <FormDialogContent className="sm:max-w-[680px]">
        <ExternalDetail row={row} onClose={onClose} />
      </FormDialogContent>
    </DialogRoot>
  );
}
