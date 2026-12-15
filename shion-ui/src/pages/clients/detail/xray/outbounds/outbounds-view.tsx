import {
  BanIcon as Ban,
  BracesIcon as Braces,
  EllipsisIcon as Ellipsis,
  GlobeIcon as Globe,
  MilestoneIcon as Milestone,
  PlusIcon as Plus,
  SearchRemoveIcon as SearchRemove,
  SendIcon as Send,
  Settings02Icon as Settings2,
  ShuffleIcon as Shuffle,
  StarIcon as Star,
  TrashIcon as Trash2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { Pill } from '@/components/display/pill';
import { EmptyState } from '@/components/feedback/notice';
import { SelectMenu } from '@/components/form/controls';
import { NumberInput, TextInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { SegmentFilter } from '@/components/ui/segmented';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { OutboundConnectionFields } from '@/pages/clients/detail/xray/outbounds/outbound-connection-fields';
import { OutboundLinkInput } from '@/pages/clients/detail/xray/outbounds/outbound-link-input';
import { WarpPanel } from '@/pages/clients/detail/xray/outbounds/warp-panel';
import {
  ManagedOutbounds,
  OutboundPicker,
  useManagedOutbounds,
  useXrayResources,
} from '@/pages/clients/detail/xray/resource-fields';
import { copySavedEntry, PageBar } from '@/pages/clients/detail/xray/shared';
import type { Client as Server } from '@/services/clients/model';
import {
  createOutbound,
  hasTransport,
  networkLabels,
  OUTBOUND_PROTOCOLS,
  protocolHints,
  protocolLabels,
  securityLabels,
  supportsFlow,
  validateOutbound,
  withAutomaticNames,
} from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { syncFor, xrayActions } from '@/services/xray/store';
import type { DomainStrategy, OutboundProtocol, XrayOutbound } from '@/services/xray/types';
import { confirmDialog } from '@/stores/confirmation';

const outboundIcon = (protocol: OutboundProtocol) =>
  protocol === 'freedom' ? Globe : protocol === 'blackhole' ? Ban : Send;

export function OutboundEditor({
  serverId,
  initial,
  others,
  onClose,
  onSave,
}: {
  serverId: string;
  initial: XrayOutbound | null;
  others: XrayOutbound[];
  onClose: () => void;
  onSave: (outbound: XrayOutbound, created: boolean, base: number) => Promise<void>;
}) {
  const resources = useXrayResources(serverId);
  const [base] = useState(() => syncFor(serverId).desired);
  const created = initial === null;
  const [draft, setDraft] = useState<XrayOutbound>(() => initial ?? createOutbound('vless', others));
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const set = (patch: Partial<XrayOutbound>) => {
    setDraft((current) =>
      created ? withAutomaticNames(current, { ...current, ...patch }, others, 'out') : { ...current, ...patch },
    );
    setError(null);
  };
  const { protocol } = draft;
  const flow = supportsFlow(protocol, draft.transport.network, draft.security);
  const fieldError = (field: string) => (error?.field === field ? error.message : null);
  const Icon = outboundIcon(protocol);

  async function submit() {
    const next = flow ? draft : { ...draft, flow: '' as const };
    const invalid = validateOutbound(
      next,
      others.filter((o) => o.id !== next.id),
    );
    if (invalid) return setError(invalid);
    await onSave(next, created, base);
  }

  return (
    <EditorSheet
      draft={draft}
      open
      onOpenChange={(open) => !open && onClose()}
      title={created ? '新建出站' : `编辑出站 ${initial.tag}`}
      description={draft.target ? '协议与连接参数来自目标资源，保存时重新校验授权。' : protocolHints[protocol]}
      icon={Icon}
      error={error?.message}
      submitLabel={created ? '创建出站' : '保存出站'}
      onSubmit={submit}
    >
      {created && (
        <OutboundLinkInput
          existing={others}
          onApply={(outbound) => {
            setDraft({ ...outbound, id: draft.id });
            setError(null);
          }}
        />
      )}
      <SettingsCard
        title="基本"
        icon={Settings2}
        aside={<Switch aria-label="启用出站" checked={draft.enabled} onChange={(value) => set({ enabled: value })} />}
      >
        {!draft.warp && (
          <Row label="引用代理资源" hint="选择远端入站或外部入站；目标凭据在保存和发布时重新校验。" stacked>
            {draft.target && (
              <Button size="xs" variant="ghost" onClick={() => set({ target: null })}>
                解除引用，使用手动配置
              </Button>
            )}
            <OutboundPicker
              data={resources.data}
              outbounds={[]}
              target={draft.target}
              tag=""
              onChange={(target) => set({ target })}
            />
          </Row>
        )}
        {!draft.target && (
          <Row label="协议">
            <SelectMenu
              value={protocol}
              disabled={!created || Boolean(draft.target)}
              onChange={(value) => {
                const next = createOutbound(value, others);
                setDraft(
                  withAutomaticNames(
                    draft,
                    { ...next, tag: draft.tag, remark: draft.remark, address: draft.address, port: draft.port },
                    others,
                    'out',
                  ),
                );
                setError(null);
              }}
              options={OUTBOUND_PROTOCOLS.filter((value) => value !== 'wireguard' || protocol === 'wireguard').map(
                (value) => ({ value, label: protocolLabels[value] }),
              )}
              ariaLabel="协议"
              className="h-8 w-full"
            />
          </Row>
        )}
        <Row label="标签" hint="路由规则与默认出站通过标签引用。" error={fieldError('tag')}>
          <TextInput
            mono
            disabled={protocol === 'wireguard'}
            value={draft.tag}
            onChange={(event) => set({ tag: event.target.value.trim() })}
            aria-label="标签"
            aria-invalid={Boolean(fieldError('tag')) || undefined}
          />
        </Row>
        <Row label="备注">
          <TextInput
            value={draft.remark}
            onChange={(event) => set({ remark: event.target.value })}
            placeholder="可选"
            aria-label="备注"
          />
        </Row>
        {!draft.target && protocol === 'freedom' && (
          <Row label="解析策略" hint="直连时如何解析域名；高级设置中的统一策略优先。">
            <SelectMenu
              value={draft.domainStrategy}
              onChange={(value) => set({ domainStrategy: value as DomainStrategy })}
              options={(['AsIs', 'UseIP', 'UseIPv4', 'UseIPv6', 'UseIPv4v6', 'UseIPv6v4'] as const).map((value) => ({
                value,
                label: value,
              }))}
              ariaLabel="解析策略"
              className="h-8 w-full"
            />
          </Row>
        )}
        <Row label="发送地址" hint="多 IP 服务器上指定出口 IP，留空使用默认路由。">
          <TextInput
            mono
            value={draft.sendThrough}
            onChange={(event) => set({ sendThrough: event.target.value.trim() })}
            placeholder="0.0.0.0"
            aria-label="发送地址"
          />
        </Row>
      </SettingsCard>

      <OutboundConnectionFields draft={draft} onChange={set} fieldError={fieldError} />

      {!draft.target && (protocol === 'vless' || protocol === 'vmess' || draft.mux.enabled) && (
        <SettingsCard
          title="多路复用"
          icon={Shuffle}
          description="Mux 复用 TCP 连接，降低握手延迟；Vision 流控下请勿开启。"
        >
          <SwitchRow
            label="启用 Mux"
            checked={draft.mux.enabled}
            disabled={Boolean(draft.flow) && !draft.mux.enabled}
            onCheckedChange={(value) => set({ mux: { ...draft.mux, enabled: value } })}
          />
          {fieldError('mux') && (
            <p role="alert" className="px-4 py-2 text-12 text-rose">
              {fieldError('mux')}
            </p>
          )}
          {draft.mux.enabled && (
            <Row label="并发数" hint="单条连接承载的最大子连接数，1–1024。">
              <NumberInput
                value={draft.mux.concurrency}
                onChange={(value) => set({ mux: { ...draft.mux, concurrency: value } })}
                aria-label="并发数"
              />
            </Row>
          )}
        </SettingsCard>
      )}
    </EditorSheet>
  );
}

type OutboundFilter = 'all' | 'proxy' | 'builtin';

const kindOf = (outbound: XrayOutbound) =>
  outbound.protocol === 'freedom' ? 'direct' : outbound.protocol === 'blackhole' ? 'block' : 'proxy';
const kindMark = {
  direct: 'bg-teal/10 text-teal ring-teal/25',
  block: 'bg-rose/10 text-rose ring-rose/25',
  proxy: 'bg-sky/10 text-sky ring-sky/25',
} as const;

function describe(outbound: XrayOutbound) {
  if (outbound.protocol === 'wireguard') return 'Cloudflare WARP · 账户管理生成';
  if (outbound.protocol === 'freedom' || outbound.protocol === 'blackhole')
    return outbound.remark || protocolHints[outbound.protocol];
  return [
    `${outbound.address || '未设置地址'}:${outbound.port}`,
    hasTransport(outbound.protocol) && networkLabels[outbound.transport.network],
    outbound.security !== 'none' && securityLabels[outbound.security],
    outbound.mux.enabled && 'Mux',
    outbound.remark,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 出站：顶部决定默认出口，下方为可拖拽的出站顺序（未指定默认出口时，第一个启用的出站兜底）。 */
export function OutboundsView({ server }: { server: Server }) {
  const config = useXrayConfig(server.id);
  const managed = useManagedOutbounds(server.id);
  const managedTags = new Set(managed.map((o) => o.tag));
  const actions = xrayActions(server.id);
  const [editing, setEditing] = useState<XrayOutbound | 'new' | null>(null);
  const [filter, setFilter] = useState<OutboundFilter>('all');
  const { settings } = config;
  const enabled = config.outbounds.filter((item) => item.enabled);
  const manual = enabled.some((item) => item.tag === settings.defaultOutbound) ? settings.defaultOutbound : '';
  const defaultTag = manual || enabled[0]?.tag;
  const usage = (tag: string) => config.rules.filter((rule) => rule.outboundTag === tag).length;
  const proxies = config.outbounds.filter((item) => kindOf(item) === 'proxy').length;
  const visible = config.outbounds.filter(
    (outbound) =>
      filter === 'all' || (filter === 'proxy' ? kindOf(outbound) === 'proxy' : kindOf(outbound) !== 'proxy'),
  );
  const narrowed = filter !== 'all';
  const setDefault = (tag: string) => actions.saveSettings({ ...settings, defaultOutbound: tag });

  async function remove(outbound: XrayOutbound) {
    const used = usage(outbound.tag);
    const ok = await confirmDialog({
      title: `删除出站 ${outbound.tag}？`,
      description: used
        ? `有 ${used} 条路由引用该出站，请先解除并保存关联，才能删除。`
        : '路由或默认出口仍在使用时不能删除；保存后需发布才会撤除远端配置。',
      confirmText: '删除出站',
      variant: 'destructive',
    });
    if (!ok) return;
    if (!(await actions.removeOutbound(outbound))) return;
  }

  return (
    <section aria-label="出站" className="flex flex-col gap-4">
      <WarpPanel clientId={server.id} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card bg-raised px-4 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text ring-1 ring-accent/25 ring-inset">
          <HugeiconsIcon icon={Milestone} className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-13 font-medium">默认出口</p>
          <p className="text-12 text-pretty text-fg-3">
            没有命中任何路由规则的流量从这里离开。按顺序时取列表中第一个启用的出站。
          </p>
        </div>
        <SelectMenu
          value={manual || '__order__'}
          onChange={(value) => setDefault(value === '__order__' ? '' : value)}
          options={[
            { value: '__order__', label: `按顺序${enabled[0] ? `（${enabled[0].tag}）` : ''}` },
            ...enabled.map((item) => ({ value: item.tag, label: `${item.tag} · ${protocolLabels[item.protocol]}` })),
          ]}
          ariaLabel="默认出口"
          className="h-8 w-64 max-sm:w-full"
        />
      </div>

      <PageBar
        actions={
          <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5" onClick={() => setEditing('new')}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} className="size-3.5" />
            新建出站
          </Button>
        }
      >
        <SegmentFilter
          label="筛选出站"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '全部', count: config.outbounds.length },
            { value: 'proxy', label: '代理', count: proxies },
            { value: 'builtin', label: '直连与阻断', count: config.outbounds.length - proxies },
          ]}
        />
        <span className="text-12 text-fg-3">{narrowed ? '筛选时不能拖拽排序' : '拖动左侧手柄调整顺序'}</span>
      </PageBar>

      {config.outbounds.length === 0 ? (
        <EmptyState size="sm" icon={Send} title="还没有出站" description="没有出站，Xray 将无法转发流量。" />
      ) : visible.length === 0 ? (
        <EmptyState size="sm" icon={SearchRemove} description="没有符合筛选的出站。" />
      ) : (
        <SortableList
          label="出站顺序"
          items={visible}
          disabled={narrowed}
          getLabel={(item) => item.tag}
          onReorder={(next) => actions.reorderOutbounds(next)}
          className="flex flex-col gap-2"
        >
          {(outbound) => {
            const readOnly = managedTags.has(outbound.tag);
            const Icon = outboundIcon(outbound.protocol);
            const isDefault = outbound.tag === defaultTag && outbound.enabled;
            const used = usage(outbound.tag);
            const position = config.outbounds.indexOf(outbound) + 1;
            return (
              <div
                className={cn(
                  'relative flex items-center gap-3 rounded-card bg-raised py-2.5 pr-3 pl-2 transition-shadow',
                  isDefault
                    ? 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_60%,transparent),0_0_0_3px_var(--accent-soft)]'
                    : 'shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
                  !outbound.enabled && 'bg-inset/60',
                )}
              >
                <DragHandle />
                <span className="w-4 shrink-0 text-center font-mono text-11 text-fg-3 tabular-nums">{position}</span>
                <span
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-control ring-1 ring-inset',
                    kindMark[kindOf(outbound)],
                  )}
                >
                  <HugeiconsIcon icon={Icon} className="size-3.5" aria-hidden />
                </span>
                <div className={cn('min-w-0 flex-1', !outbound.enabled && 'opacity-60')}>
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setEditing(outbound)}
                      className="min-w-0 truncate font-mono text-13 font-medium outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)]"
                    >
                      {outbound.tag}
                    </button>
                    <Pill>{protocolLabels[outbound.protocol]}</Pill>
                    {isDefault && <Pill tone="accent">默认出口</Pill>}
                    {readOnly && <Pill>引用控制 · 只读</Pill>}
                  </div>
                  <p className="mt-0.5 truncate text-12 text-fg-3">{describe(outbound)}</p>
                </div>
                <span
                  className={cn(
                    'hidden w-20 shrink-0 text-right text-12 tabular-nums sm:inline',
                    used ? 'text-fg-2' : 'text-fg-4',
                  )}
                >
                  {used ? `${used} 条规则` : '未被引用'}
                </span>
                <div className="relative z-10 flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-pressed={manual === outbound.tag}
                    aria-label={
                      manual === outbound.tag ? `取消指定 ${outbound.tag} 为默认出口` : `设 ${outbound.tag} 为默认出口`
                    }
                    title={manual === outbound.tag ? '取消指定，改为按顺序' : '设为默认出口'}
                    disabled={!outbound.enabled || readOnly}
                    onClick={() => setDefault(manual === outbound.tag ? '' : outbound.tag)}
                    className={cn(manual === outbound.tag ? 'text-accent-text' : 'text-fg-3')}
                  >
                    <HugeiconsIcon
                      aria-hidden="true"
                      icon={Star}
                      className={cn(manual === outbound.tag && 'fill-current')}
                    />
                  </Button>
                  <Switch
                    aria-label={`${outbound.enabled ? '停用' : '启用'}出站 ${outbound.tag}`}
                    disabled={readOnly}
                    checked={outbound.enabled}
                    onChange={(value) => actions.saveOutbound({ ...outbound, enabled: value })}
                    className="mx-1"
                  />
                  <MenuRoot>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`${outbound.tag} 操作`}
                          className="text-fg-3"
                        />
                      }
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
                    </MenuTrigger>
                    <MenuContent align="end" className="min-w-40">
                      <MenuGroup>
                        <MenuItem disabled={readOnly} onClick={() => setEditing(outbound)}>
                          <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                          编辑
                        </MenuItem>
                        <MenuItem onClick={() => copySavedEntry(server.id, 'outbounds', outbound.tag)}>
                          <HugeiconsIcon aria-hidden="true" icon={Braces} />
                          复制 JSON
                        </MenuItem>
                      </MenuGroup>
                      <MenuSeparator />
                      <MenuGroup>
                        <MenuItem disabled={readOnly} variant="destructive" onClick={() => void remove(outbound)}>
                          <HugeiconsIcon aria-hidden="true" icon={Trash2} />
                          删除
                        </MenuItem>
                      </MenuGroup>
                    </MenuContent>
                  </MenuRoot>
                </div>
              </div>
            );
          }}
        </SortableList>
      )}

      <ManagedOutbounds clientId={server.id} />

      {editing && (
        <OutboundEditor
          serverId={server.id}
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          others={config.outbounds.filter((item) => editing === 'new' || item.id !== editing.id)}
          onClose={() => setEditing(null)}
          onSave={async (outbound, _created, base) => {
            if (!(await xrayActions(server.id, base).saveOutbound(outbound))) return;
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}
