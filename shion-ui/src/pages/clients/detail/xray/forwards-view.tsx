import {
  ArrowDataTransferHorizontalIcon as ArrowDataTransferHorizontal,
  ArrowRight02Icon as ArrowRight,
  BracesIcon as Braces,
  EllipsisIcon as Ellipsis,
  GlobeIcon as Globe,
  PlusIcon as Plus,
  SearchRemoveIcon as SearchRemove,
  Settings02Icon as Settings2,
  TrashIcon as Trash2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { XrayResources } from '@/apis/xray';
import { Pill } from '@/components/display/pill';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { NumberInput, TextInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard } from '@/components/panels/settings';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { SegmentFilter } from '@/components/ui/segmented';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  findResource,
  OptionPicker,
  type PickerGroup,
  resourceKey,
  targetRef,
  useXrayResources,
} from '@/pages/clients/detail/xray/resource-fields';
import { copySavedEntry, PageBar } from '@/pages/clients/detail/xray/shared';
import type { Client as Server } from '@/services/clients/model';
import { listenerConflict } from '@/services/xray/diff';
import { randomInteger } from '@/services/xray/keys';
import { createForward, FORWARD_NETWORKS, forwardNetworkLabels, validateForward } from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { syncFor, xrayActions } from '@/services/xray/store';
import type {
  ForwardNetwork,
  ForwardTargetType,
  PortForward,
  ResourceTarget,
  XrayInbound,
} from '@/services/xray/types';
import { confirmDialog } from '@/stores/confirmation';

type ForwardFilter = 'all' | 'enabled' | 'disabled';

const rowGrid =
  'grid grid-cols-[1.25rem_minmax(0,1fr)_4rem] items-center gap-x-3 md:grid-cols-[1.25rem_minmax(0,1.2fr)_7rem_5.5rem_minmax(0,1.4fr)_4rem]';

function formatListen(listen: string, port: number | null) {
  const host = listen.trim();
  const suffix = port ?? '—';
  if (!host) return `:${suffix}`;
  return host.includes(':') ? `[${host}]:${suffix}` : `${host}:${suffix}`;
}

function formatHostPort(address: string, port: number | null) {
  const host = address.trim();
  if (!host) return '未设置目标';
  const normalized = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return port ? `${normalized}:${port}` : normalized;
}

function groupInboundTargets(data: XrayResources | undefined, currentClientId: string): PickerGroup[] {
  const inbounds = (data?.targets ?? []).filter(
    (item) => item.kind === 'inbound' && item.clientId && item.clientId !== currentClientId,
  );
  if (!inbounds.length) return [];
  const grouped = new Map<string, PickerGroup>();
  for (const item of inbounds) {
    const parts = item.label.split(' / ');
    const clientLabel = parts.length > 1 ? parts[0] : '其他客户端';
    const inboundLabel = parts.length > 1 ? parts.slice(1).join(' / ') : item.label;
    const entry = grouped.get(clientLabel) ?? { label: clientLabel, options: [] };
    entry.options.push({
      value: resourceKey(item),
      label: inboundLabel,
      search: `${item.label} ${item.address} ${item.port}`,
      meta: item.address ? formatHostPort(item.address, item.port) : undefined,
      mark: <span aria-hidden="true" className="mt-1 block size-1.5 rounded-full bg-violet" />,
    });
    grouped.set(clientLabel, entry);
  }
  return [...grouped.values()];
}

function ForwardTargetPicker({
  data,
  loading,
  error,
  currentClientId,
  value,
  invalid,
  onChange,
}: {
  data?: XrayResources;
  loading?: boolean;
  error?: boolean;
  currentClientId: string;
  value: ResourceTarget | null;
  invalid?: boolean;
  onChange: (target: ResourceTarget | null) => void;
}) {
  const selectedKey = value ? resourceKey(value) : '__none__';
  const groups = groupInboundTargets(data, currentClientId);
  const hasSelected =
    selectedKey === '__none__' || groups.some((group) => group.options.some((option) => option.value === selectedKey));
  const finalGroups = hasSelected
    ? groups
    : [
        {
          label: '当前选择',
          options: [
            {
              value: selectedKey,
              label: value ? `入站 ${value.resourceId}` : '未选择',
              search: value?.resourceId ?? '',
              mark: (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-1 block size-1.5 rounded-full',
                    loading ? 'bg-fg-4' : error ? 'bg-amber' : 'bg-rose',
                  )}
                />
              ),
              reason: loading
                ? '正在加载目标入站目录…'
                : error
                  ? '入站目录加载失败，请稍后重试'
                  : '目标未发布、已停用或缺少连接地址，请核对后重新选择',
            },
          ],
        },
        ...groups,
      ];
  return (
    <OptionPicker
      value={selectedKey}
      groups={finalGroups}
      placeholder="选择其他客户端的入站"
      ariaLabel="目标入站"
      searchPlaceholder="搜索客户端名称、入站标签或地址"
      invalid={invalid}
      renderValue={(option) => (
        <span className="flex min-w-0 items-center gap-2">
          {option.mark && <span className="-mt-1">{option.mark}</span>}
          <span className="min-w-0 truncate">{option.label}</span>
          {option.meta && <span className="shrink-0 font-mono text-11 text-fg-3">{option.meta}</span>}
        </span>
      )}
      onChange={(next) => {
        const match = (data?.targets ?? []).find((item) => resourceKey(item) === next);
        onChange(match ? targetRef(match) : null);
      }}
    />
  );
}

function ForwardEditor({
  serverId,
  initial,
  others,
  inbounds,
  hasFreedom,
  resources,
  onClose,
  onSave,
}: {
  serverId: string;
  initial: PortForward | null;
  others: PortForward[];
  inbounds: XrayInbound[];
  hasFreedom: boolean;
  resources: ReturnType<typeof useXrayResources>;
  onClose: () => void;
  onSave: (forward: PortForward, created: boolean, base: number) => void;
}) {
  const [base] = useState(() => syncFor(serverId).desired);
  const created = initial === null;
  const [draft, setDraft] = useState<PortForward>(() => initial ?? createForward());
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const set = (patch: Partial<PortForward>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const fieldError = (field: string) => (error?.field === field ? error.message : null);

  function submit() {
    const next: PortForward =
      draft.targetType === 'inbound'
        ? {
            ...draft,
            remark: draft.remark.trim(),
            listen: draft.listen.trim(),
            targetAddress: '',
            targetPort: null,
          }
        : {
            ...draft,
            remark: draft.remark.trim(),
            listen: draft.listen.trim(),
            targetInbound: null,
            targetAddress: draft.targetAddress.trim(),
          };
    const invalid = validateForward(next, others, inbounds, serverId);
    if (invalid) return setError(invalid);
    onSave(next, created, base);
  }

  const selectedInboundResource =
    draft.targetType === 'inbound' ? findResource(resources.data, draft.targetInbound) : undefined;

  return (
    <EditorSheet
      draft={draft}
      open
      onOpenChange={(open) => !open && onClose()}
      title={created ? '新建端口转发' : `编辑端口转发 ${initial.remark || initial.id}`}
      description="通过 Xray dokodemo-door 在当前节点监听端口并透明转发 TCP/UDP 流量（四层直通，不解包）。"
      icon={ArrowDataTransferHorizontal}
      error={error?.message}
      submitLabel={created ? '创建转发' : '保存转发'}
      onSubmit={submit}
    >
      {!hasFreedom && (
        <Notice tone="warn" title="缺少启用的 Freedom 出站">
          端口转发流量会通过本机 Freedom 出站直连目标，请先在「出站」中启用至少一个 Freedom 出站后再发布。
        </Notice>
      )}
      <SettingsCard
        title="监听配置"
        icon={Settings2}
        aside={<Switch aria-label="启用端口转发" checked={draft.enable} onChange={(value) => set({ enable: value })} />}
      >
        <Row label="备注" hint="便于识别转发用途，留空时将显示目标名称。">
          <TextInput
            value={draft.remark}
            onChange={(event) => set({ remark: event.target.value })}
            placeholder={selectedInboundResource ? `中转 · ${selectedInboundResource.label}` : '可选，例如：香港入口'}
            aria-label="备注"
          />
        </Row>
        <Row label="监听端口" hint="当前节点对外提供转发的端口（1–65535）。" error={fieldError('port')}>
          <div className="flex items-center gap-1">
            <NumberInput
              value={draft.port}
              placeholder="请输入端口"
              onChange={(value) => set({ port: value })}
              aria-label="监听端口"
              aria-invalid={Boolean(fieldError('port')) || undefined}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const used = new Set([
                  ...inbounds.map((item) => item.port),
                  ...others.filter((item) => item.id !== draft.id).map((item) => item.port),
                ]);
                const start = randomInteger(20_001, 65_535);
                for (let offset = 0; offset < 45_535; offset += 1) {
                  const port = 20_001 + ((start - 20_001 + offset) % 45_535);
                  if (!used.has(port)) {
                    set({ port });
                    return;
                  }
                }
                setError({ field: 'port', message: '当前配置中没有可用的高位端口。' });
              }}
            >
              随机
            </Button>
          </div>
        </Row>
        <Row label="监听地址" hint="留空监听全部地址；可填写特定网卡 IP 或 localhost。" error={fieldError('listen')}>
          <TextInput
            mono
            value={draft.listen}
            onChange={(event) => set({ listen: event.target.value.trim() })}
            placeholder="0.0.0.0"
            aria-label="监听地址"
            aria-invalid={Boolean(fieldError('listen')) || undefined}
          />
        </Row>
        <Row label="转发协议" hint="Hysteria2 / QUIC 或需要 UDP 转发时请选择 TCP + UDP 或仅 UDP。">
          <SegmentFilter
            label="转发协议"
            value={draft.network}
            onChange={(value) => set({ network: value as ForwardNetwork })}
            options={FORWARD_NETWORKS.map((network) => ({
              value: network,
              label: forwardNetworkLabels[network],
            }))}
          />
        </Row>
      </SettingsCard>

      <SettingsCard title="转发目标" icon={Globe}>
        <Row label="目标类型" stacked>
          <SegmentFilter
            label="目标类型"
            value={draft.targetType}
            onChange={(value) => {
              const targetType = value as ForwardTargetType;
              set({ targetType });
            }}
            options={[
              { value: 'inbound', label: '已有入站（支持双节点订阅）' },
              { value: 'custom', label: '自定义 IP / 域名' },
            ]}
          />
        </Row>
        {draft.targetType === 'inbound' ? (
          <Row
            label="目标入站"
            hint="仅列出其他已启用、已发布且有连接地址的客户端入站。配置后可在套餐中勾选此中转入口，订阅将同时生成直连与中转双节点。"
            error={fieldError('targetInbound')}
            stacked
          >
            <ForwardTargetPicker
              data={resources.data}
              loading={resources.isPending}
              error={resources.isError}
              currentClientId={serverId}
              value={draft.targetInbound}
              invalid={Boolean(fieldError('targetInbound'))}
              onChange={(targetInbound) => set({ targetInbound })}
            />
          </Row>
        ) : (
          <>
            <Row label="目标地址" hint="填写目标服务器的 IP 或域名。" error={fieldError('targetAddress')}>
              <TextInput
                mono
                value={draft.targetAddress}
                onChange={(event) => set({ targetAddress: event.target.value })}
                placeholder="例如：1.2.3.4 或 relay.example.com"
                aria-label="目标地址"
                aria-invalid={Boolean(fieldError('targetAddress')) || undefined}
              />
            </Row>
            <Row label="目标端口" hint="目标服务监听端口（1–65535）。" error={fieldError('targetPort')}>
              <NumberInput
                value={draft.targetPort}
                placeholder="请输入端口"
                onChange={(value) => set({ targetPort: value })}
                aria-label="目标端口"
                aria-invalid={Boolean(fieldError('targetPort')) || undefined}
              />
            </Row>
          </>
        )}
      </SettingsCard>
    </EditorSheet>
  );
}

/** 端口转发：基于 Xray dokodemo-door 的四层 TCP/UDP 转发管理。 */
export function ForwardsView({ server }: { server: Server }) {
  const config = useXrayConfig(server.id);
  const actions = xrayActions(server.id);
  const resources = useXrayResources(server.id);
  const forwards = config.forwards ?? [];
  const [editing, setEditing] = useState<PortForward | 'new' | null>(null);
  const [filter, setFilter] = useState<ForwardFilter>('all');
  const [query, setQuery] = useState('');

  const enabledCount = forwards.filter((item) => item.enable).length;
  const hasFreedom = config.outbounds.some((item) => item.enabled && item.protocol === 'freedom' && !item.target);
  const needle = query.trim().toLowerCase();

  const resolveTargetLabel = (forward: PortForward) => {
    if (forward.targetType === 'custom') {
      return { primary: formatHostPort(forward.targetAddress, forward.targetPort), secondary: '', missing: false };
    }
    const resource = findResource(resources.data, forward.targetInbound);
    if (resource) {
      return {
        primary: resource.label,
        secondary: resource.address ? formatHostPort(resource.address, resource.port) : '',
        missing: false,
      };
    }
    return {
      primary: forward.targetInbound ? `入站 ${forward.targetInbound.resourceId}` : '未选择入站',
      secondary: resources.isPending ? '加载目标中…' : '目标未发布或已停用',
      missing: !resources.isPending,
    };
  };

  const visible = forwards.filter((item) => {
    if (filter === 'enabled' && !item.enable) return false;
    if (filter === 'disabled' && item.enable) return false;
    if (!needle) return true;
    const target = resolveTargetLabel(item);
    return [
      item.remark,
      item.id,
      String(item.port ?? ''),
      item.listen,
      item.network,
      target.primary,
      target.secondary,
    ].some((text) => text.toLowerCase().includes(needle));
  });
  const narrowed = visible.length !== forwards.length;

  async function remove(forward: PortForward) {
    const label = forward.remark || forward.id;
    const ok = await confirmDialog({
      title: `删除端口转发「${label}」？`,
      description: '若此转发已被套餐选为中转入口，发布前需先在对应套餐中取消勾选。',
      confirmText: '删除转发',
      variant: 'destructive',
    });
    if (!ok) return;
    if (!actions.removeForward(forward, { silent: true })) return;
    toast.success(`已删除端口转发「${label}」`, { description: '已暂存为本地草稿，发布后生效。' });
  }

  return (
    <section aria-label="端口转发" className="flex flex-col gap-3">
      <PageBar
        actions={
          <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5" onClick={() => setEditing('new')}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} className="size-3.5" />
            新建转发
          </Button>
        }
      >
        <TableSearch
          value={query}
          onChange={setQuery}
          placeholder="搜索备注、监听端口或目标…"
          label="搜索端口转发"
          clearLabel="清除搜索"
        />
        <SegmentFilter
          label="筛选端口转发"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '全部', count: forwards.length },
            { value: 'enabled', label: '启用', count: enabledCount },
            { value: 'disabled', label: '停用', count: forwards.length - enabledCount },
          ]}
        />
      </PageBar>

      {forwards.length > 0 && enabledCount > 0 && !hasFreedom && (
        <Notice tone="warn" title="未检测到启用的 Freedom 出站">
          已启用端口转发，但当前客户端没有启用的 Freedom 出站。请先在「出站」启用直连出站，否则发布将失败。
        </Notice>
      )}

      {forwards.length === 0 ? (
        <EmptyState
          icon={ArrowDataTransferHorizontal}
          title="还没有端口转发"
          description="将当前节点的端口流量透明转发到其他客户端入站或自定义地址。指向已有入站后，可在套餐中勾选，自动下发直连 + 中转双节点订阅。"
          action={
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditing('new')}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} />
              新建转发
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          size="sm"
          icon={SearchRemove}
          description="没有符合条件的端口转发。"
          action={
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              清除筛选
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-card shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <div
            className={cn(rowGrid, 'hidden border-b border-line bg-inset/60 px-3 py-1.5 text-11 text-fg-3 md:grid')}
            aria-hidden
          >
            <span />
            <span>转发</span>
            <span>监听</span>
            <span>协议</span>
            <span>目标</span>
            <span>启用</span>
          </div>
          <SortableList
            label="端口转发列表"
            items={visible}
            disabled={narrowed}
            getLabel={(item) => item.remark || item.id}
            onReorder={(next) => actions.reorderForwards(next)}
            className="flex flex-col [&>li+li]:border-t [&>li+li]:border-line-subtle"
          >
            {(forward) => {
              const target = resolveTargetLabel(forward);
              const conflict = forward.enable
                ? listenerConflict(forward, [
                    ...config.inbounds,
                    ...forwards.filter((entry) => entry.id !== forward.id),
                  ])
                : null;
              return (
                <div
                  className={cn(
                    rowGrid,
                    'px-3 py-2.5 transition-colors hover:bg-hover/40',
                    !forward.enable && 'opacity-65',
                  )}
                >
                  <DragHandle />
                  <button
                    type="button"
                    onClick={() => setEditing(forward)}
                    className="flex min-w-0 flex-col gap-0.5 text-left outline-none focus-visible:underline"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-13 font-medium text-fg">{forward.remark || target.primary}</span>
                      <Pill tone={forward.targetType === 'inbound' ? 'violet' : 'sky'}>
                        {forward.targetType === 'inbound' ? '入站中转' : '自定义'}
                      </Pill>
                      {conflict && (
                        <span title={conflict}>
                          <Pill tone="rose">端口冲突</Pill>
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 truncate text-12 text-fg-3 md:hidden">
                      <span className="font-mono">{formatListen(forward.listen, forward.port)}</span>
                      <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="size-3 shrink-0" />
                      <span className={cn('truncate', target.missing && 'text-amber')}>{target.primary}</span>
                    </span>
                  </button>
                  <span className="hidden truncate font-mono text-12 text-fg-2 md:block">
                    {formatListen(forward.listen, forward.port)}
                  </span>
                  <span className="hidden md:flex">
                    <Pill tone="neutral">{forward.network.toUpperCase().replace(',', '/')}</Pill>
                  </span>
                  <span className="hidden min-w-0 items-center gap-1.5 md:flex">
                    <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="size-3.5 shrink-0 text-fg-4" />
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          'block truncate text-12',
                          forward.targetType === 'custom' && 'font-mono',
                          target.missing ? 'text-amber' : 'text-fg-2',
                        )}
                      >
                        {target.primary}
                      </span>
                      {target.secondary && (
                        <span className="block truncate font-mono text-11 text-fg-3">{target.secondary}</span>
                      )}
                    </span>
                  </span>
                  <div className="flex items-center justify-end gap-1.5">
                    <Switch
                      aria-label={`启用端口转发 ${forward.remark || forward.id}`}
                      checked={forward.enable}
                      onChange={(enable) => {
                        const next = { ...forward, enable };
                        const invalid =
                          enable &&
                          validateForward(
                            next,
                            forwards.filter((item) => item.id !== forward.id),
                            config.inbounds,
                            server.id,
                          );
                        if (invalid) return toast.error(invalid.message);
                        actions.saveForward(next);
                      }}
                    />
                    <MenuRoot>
                      <MenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`端口转发 ${forward.remark || forward.id} 操作`}
                            className="text-fg-3"
                          />
                        }
                      >
                        <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
                      </MenuTrigger>
                      <MenuContent align="end" className="min-w-40">
                        <MenuGroup>
                          <MenuItem onClick={() => setEditing(forward)}>
                            <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                            编辑转发
                          </MenuItem>
                          <MenuItem
                            disabled={!forward.enable}
                            onClick={() => copySavedEntry(server.id, 'inbounds', `shion-fwd-${forward.id}`)}
                          >
                            <HugeiconsIcon aria-hidden="true" icon={Braces} />
                            复制 JSON
                          </MenuItem>
                        </MenuGroup>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuItem variant="destructive" onClick={() => void remove(forward)}>
                            <HugeiconsIcon aria-hidden="true" icon={Trash2} />
                            删除转发
                          </MenuItem>
                        </MenuGroup>
                      </MenuContent>
                    </MenuRoot>
                  </div>
                </div>
              );
            }}
          </SortableList>
        </div>
      )}
      {narrowed && visible.length > 0 && (
        <p className="text-12 text-fg-3">筛选或搜索时不能拖拽排序，清除后可调整顺序。</p>
      )}

      {editing && (
        <ForwardEditor
          serverId={server.id}
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          others={forwards.filter((item) => editing === 'new' || item.id !== editing.id)}
          inbounds={config.inbounds}
          hasFreedom={hasFreedom}
          resources={resources}
          onClose={() => setEditing(null)}
          onSave={(forward, created, base) => {
            if (!xrayActions(server.id, base).saveForward(forward, { silent: true })) return;
            setEditing(null);
            toast.success(
              created
                ? `已创建端口转发「${forward.remark || forward.id}」`
                : `已保存端口转发「${forward.remark || forward.id}」`,
              { description: '已暂存为本地草稿，发布后生效。' },
            );
          }}
        />
      )}
    </section>
  );
}
