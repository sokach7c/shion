import {
  ArrowRight01Icon as ArrowRight,
  BanIcon as Ban,
  EllipsisIcon as Ellipsis,
  GlobeIcon as Globe,
  ListTreeIcon as ListTree,
  PlusIcon as Plus,
  Radar01Icon as Radar,
  Route01Icon as Route,
  Settings02Icon as Settings2,
  TrashIcon as Trash2,
  UserMultipleIcon as Users,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useState } from 'react';
import { Pill } from '@/components/display/pill';
import { EmptyState } from '@/components/feedback/notice';
import { ChipToggle, SelectMenu } from '@/components/form/controls';
import { TextInput } from '@/components/form/fields';
import { EditorSheet, FormCard, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { GeoTokenField } from '@/features/geo/geo-picker';
import { cn } from '@/lib/utils';
import {
  findResource,
  OutboundPicker,
  targetName,
  UserPicker,
  useXrayResources,
} from '@/pages/clients/detail/xray/resource-fields';
import { useSettingsDraft } from '@/pages/clients/detail/xray/shared';
import type { Client as Server } from '@/services/clients/model';
import {
  conditionValues,
  createRule,
  emptyRuleMessage,
  protocolLabels,
  RULE_NETWORKS,
  RULE_PROTOCOLS,
  validateRule,
} from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { syncFor, xrayActions } from '@/services/xray/store';
import type { RoutingRule, XrayOutbound, XraySettings } from '@/services/xray/types';
import { confirmDialog } from '@/stores/confirmation';

const blockingPresets = [
  { name: '阻止 ping0', domains: ['domain:ping0.cc'] },
  {
    name: '禁止测速',
    domains: [
      'geosite:category-speedtest',
      'domain:speed.cloudflare.com',
      'domain:speed.miwifi.com',
      'domain:bandwidthplace.com',
      'domain:speedsmart.net',
      'domain:nperf.com',
      'domain:measurementlab.net',
      'domain:librespeed.org',
    ],
  },
] as const;

export function RuleEditor({
  serverId,
  initial,
  outbounds,
  inboundTags,
  onClose,
  onSave,
}: {
  serverId: string;
  initial: RoutingRule | null;
  outbounds: XrayOutbound[];
  inboundTags: string[];
  onClose: () => void;
  onSave: (rule: RoutingRule, created: boolean, base: number) => Promise<void>;
}) {
  const resources = useXrayResources(serverId);
  const [base] = useState(() => syncFor(serverId).desired);
  const created = initial === null;
  const outboundTags = outbounds.map((item) => item.tag);
  const [draft, setDraft] = useState<RoutingRule>(
    () => initial ?? createRule(outbounds.find((item) => item.enabled)?.tag ?? outboundTags[0] ?? ''),
  );
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const set = (patch: Partial<RoutingRule>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const toggle = <T extends string>(list: T[], value: T, pressed: boolean) =>
    pressed ? [...list, value] : list.filter((item) => item !== value);
  const conditions = summary(draft);
  const exit = draft.outboundTarget ? targetName(resources.data, draft.outboundTarget) : draft.outboundTag;
  const exitHint = draft.outboundTarget
    ? findResource(resources.data, draft.outboundTarget)?.proxyReason ||
      '保存时生成或复用只读的受管出站；解除最后一个引用后自动移除。'
    : outbounds.find((item) => item.tag === draft.outboundTag && !item.enabled)
      ? '该出站已停用，发布前请启用。'
      : undefined;

  return (
    <EditorSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={created ? '新建路由规则' : `编辑规则${initial.name ? ` ${initial.name}` : ''}`}
      description="同一规则内的不同条件需同时满足，同一条件的多个值满足其一即可；多条规则按顺序匹配，命中即停止。"
      icon={Route}
      error={error?.message}
      submitLabel={created ? '创建规则' : '保存规则'}
      onSubmit={async () => {
        const invalid = validateRule(draft, outboundTags);
        if (invalid) return setError(invalid);
        await onSave({ ...draft, name: draft.name.trim() }, created, base);
      }}
    >
      <section className="shrink-0 rounded-card bg-raised p-3 shadow-[inset_0_0_0_1px_var(--line)]">
        <p className="mb-2 text-12 font-medium text-fg-2">匹配预览</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {conditions.length ? (
            conditions.slice(0, 8).map((item) => (
              <Pill key={item} mono>
                {item}
              </Pill>
            ))
          ) : (
            <span className={cn('text-12', error?.field === 'conditions' ? 'text-rose' : 'text-fg-3')}>
              {emptyRuleMessage}
            </span>
          )}
          {conditions.length > 8 && <span className="text-12 text-fg-3">+{conditions.length - 8}</span>}
          <HugeiconsIcon icon={ArrowRight} className="mx-1 size-3.5 text-fg-3" aria-hidden />
          <Pill tone={exit ? (draft.outboundTarget ? 'violet' : 'sky') : 'rose'} mono>
            {exit || '未选择出口'}
          </Pill>
        </div>
      </section>

      <SettingsCard
        title="规则"
        icon={Settings2}
        aside={<Switch aria-label="启用规则" checked={draft.enabled} onChange={(value) => set({ enabled: value })} />}
      >
        <Row label="名称" hint="写入 ruleTag，便于在日志中识别。">
          <TextInput
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
            placeholder="例如 国内直连"
            aria-label="规则名称"
          />
        </Row>
        <Row label="出口" hint={exitHint} error={error?.field === 'outboundTag' ? error.message : null} stacked>
          <OutboundPicker
            data={resources.data}
            outbounds={outbounds}
            target={draft.outboundTarget}
            tag={draft.outboundTag}
            invalid={error?.field === 'outboundTag'}
            onChange={(outboundTarget, outboundTag) => set({ outboundTarget, outboundTag })}
          />
        </Row>
      </SettingsCard>

      <SettingsCard title="匹配来源" icon={Users} description="按谁在连接、从哪个入站进入来匹配；留空不参与匹配。">
        {error?.field === 'conditions' && <p className="px-4 py-2.5 text-12 text-rose">{error.message}</p>}
        <Row
          label="用户"
          hint="匹配所选系统用户的套餐认证标识；不创建身份、不改变计费，停用或无有效授权的用户不会因此获得连接。"
          stacked
        >
          {resources.isError && (
            <p role="alert" className="text-12 text-rose">
              用户读取失败，已选择的用户会保留。
            </p>
          )}
          <UserPicker
            users={resources.data?.users ?? []}
            value={draft.userIds ?? []}
            loading={resources.isPending}
            onChange={(userIds) => set({ userIds })}
          />
        </Row>
        <Row label="入站" hint={inboundTags.length ? '仅匹配来自所选入站的流量。' : '暂无入站。'} stacked>
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="sr-only">入站</legend>
            {inboundTags.map((tag) => (
              <ChipToggle
                key={tag}
                pressed={draft.inboundTags.includes(tag)}
                onPressedChange={(pressed) => set({ inboundTags: toggle(draft.inboundTags, tag, pressed) })}
              >
                <span className="font-mono">{tag}</span>
              </ChipToggle>
            ))}
          </fieldset>
        </Row>
        <Row label="来源 IP" stacked>
          <GeoTokenField
            kind="geoip"
            quick={0}
            label="来源 IP"
            value={draft.sourceIps}
            onChange={(value) => set({ sourceIps: value })}
            placeholder="192.168.0.0/16"
          />
        </Row>
      </SettingsCard>

      <SettingsCard
        title="匹配目标"
        icon={ListTree}
        description="按访问的域名、IP、端口与协议匹配；域名与协议依赖入站嗅探。"
      >
        <Row label="域名" hint="支持 geosite:、domain:、full:、keyword:、regexp:。" stacked>
          <GeoTokenField
            kind="geosite"
            label="域名"
            value={draft.domains}
            onChange={(value) => set({ domains: value })}
            placeholder="geosite:cn"
          />
        </Row>
        <Row label="目标 IP" hint="CIDR 或 geoip:。" stacked>
          <GeoTokenField
            kind="geoip"
            label="目标 IP"
            value={draft.ips}
            onChange={(value) => set({ ips: value })}
            placeholder="10.0.0.0/8"
          />
        </Row>
        <Row label="目标端口" error={error?.field === 'ports' ? error.message : null}>
          <TextInput
            mono
            value={draft.ports}
            onChange={(event) => set({ ports: event.target.value })}
            placeholder="80,443,1000-2000"
            aria-label="目标端口"
          />
        </Row>
        <Row label="网络">
          <fieldset className="flex gap-1.5">
            <legend className="sr-only">网络</legend>
            {RULE_NETWORKS.map((item) => (
              <ChipToggle
                key={item}
                pressed={draft.networks.includes(item)}
                onPressedChange={(pressed) => set({ networks: toggle(draft.networks, item, pressed) })}
              >
                {item.toUpperCase()}
              </ChipToggle>
            ))}
          </fieldset>
        </Row>
        <Row label="协议" hint="依赖入站嗅探识别。" stacked>
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="sr-only">协议</legend>
            {RULE_PROTOCOLS.map((item) => (
              <ChipToggle
                key={item}
                pressed={draft.protocols.includes(item)}
                onPressedChange={(pressed) => set({ protocols: toggle(draft.protocols, item, pressed) })}
              >
                {item}
              </ChipToggle>
            ))}
          </fieldset>
        </Row>
      </SettingsCard>
    </EditorSheet>
  );
}

function summary(rule: RoutingRule) {
  return [
    ...conditionValues(rule.domains),
    ...conditionValues(rule.ips),
    conditionValues(rule.ports.split(',')).length > 0 && `port:${rule.ports}`,
    ...conditionValues(rule.sourceIps).map((ip) => `src:${ip}`),
    ...rule.networks,
    ...rule.protocols,
    ...conditionValues(rule.inboundTags).map((tag) => `in:${tag}`),
    ...(rule.userIds?.length ? [`${rule.userIds.length} 个用户`] : []),
  ].filter(Boolean) as string[];
}

/** 流水线中的一个阶段：左侧序号与连线，右侧标题、说明与内容。 */
function Stage({
  step,
  title,
  count,
  description,
  actions,
  last,
  children,
}: {
  step: number;
  title: string;
  count?: number;
  description: string;
  actions?: ReactNode;
  last?: boolean;
  children: ReactNode;
}) {
  const id = `routing-stage-${step}`;
  return (
    <section aria-labelledby={id} className="relative grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-4">
      <div className="relative flex justify-center">
        <span className="z-[1] flex size-7 items-center justify-center rounded-full bg-raised font-mono text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
          {step}
        </span>
        {!last && <span aria-hidden className="absolute top-7 bottom-0 w-px bg-line" />}
      </div>
      <div className={cn('flex min-w-0 flex-col gap-3', !last && 'pb-8')}>
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <h2 id={id} className="flex items-baseline gap-2 text-14 font-medium">
              {title}
              {count !== undefined && <span className="font-normal text-fg-3 tabular-nums">{count}</span>}
            </h2>
            <p className="text-12 text-pretty text-fg-3">{description}</p>
          </div>
          {actions}
        </div>
        {children}
      </div>
    </section>
  );
}

/** 内置规则卡：阻断或直连，标明落到哪个出站。 */
function BuiltinCard({
  tone,
  title,
  target,
  missing,
  children,
}: {
  tone: 'rose' | 'teal';
  title: string;
  target?: string;
  missing: string;
  children: ReactNode;
}) {
  const Icon = tone === 'rose' ? Ban : Globe;
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <div className="flex items-center gap-2 border-b border-line-subtle px-4 py-2.5">
        <HugeiconsIcon
          icon={Icon}
          className={cn('size-3.5', tone === 'rose' ? 'text-rose' : 'text-teal')}
          aria-hidden
        />
        <span className="text-13 font-medium">{title}</span>
        <HugeiconsIcon icon={ArrowRight} className="size-3 text-fg-3" aria-hidden />
        {target ? (
          <Pill tone={tone} mono>
            {target}
          </Pill>
        ) : (
          <span className="text-12 text-rose">{missing}</span>
        )}
      </div>
      <div className="flex flex-col [&>*+*]:border-t [&>*+*]:border-line-subtle">{children}</div>
    </div>
  );
}

const outboundTone = (tag: string, config: { outbounds: { tag: string; protocol: string; enabled: boolean }[] }) => {
  const outbound = config.outbounds.find((item) => item.tag === tag);
  if (!outbound) return 'rose' as const;
  return outbound.protocol === 'blackhole'
    ? ('rose' as const)
    : outbound.protocol === 'freedom'
      ? ('teal' as const)
      : ('sky' as const);
};

function RoutingPipeline({ server, settings }: { server: Server; settings: XraySettings }) {
  const config = useXrayConfig(server.id);
  const resources = useXrayResources(server.id);
  const actions = xrayActions(server.id);
  const { draft, baseline, base, update: setDraft, clear } = useSettingsDraft(server.id, settings);
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null);
  const set = (patch: Partial<XraySettings>) => setDraft((current) => ({ ...current, ...patch }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const enabledOutbounds = config.outbounds.filter((item) => item.enabled);
  const outboundTags = enabledOutbounds.map((item) => item.tag);
  const allOutboundTags = config.outbounds.map((item) => item.tag);
  const blockTag = enabledOutbounds.find((item) => item.protocol === 'blackhole')?.tag;
  const directTag = enabledOutbounds.find((item) => item.protocol === 'freedom')?.tag;
  const inbounds = config.inbounds.filter((item) => item.enable);
  const fallback = (outboundTags.includes(draft.defaultOutbound) && draft.defaultOutbound) || outboundTags[0] || '';

  async function remove(rule: RoutingRule) {
    const ok = await confirmDialog({
      title: `删除规则${rule.name ? ` ${rule.name}` : ''}？`,
      description: '规则删除保存后仍需显式发布。',
      confirmText: '删除规则',
      variant: 'destructive',
    });
    if (!ok) return;
    if (!(await actions.removeRule(rule))) return;
    toast.success('已删除路由规则');
  }

  async function save() {
    if (!(await xrayActions(server.id, base).saveSettings(draft))) return;
    clear();
    toast.success('路由设置已保存', { description: '已生成新修订，发布后生效。' });
  }

  return (
    <div className="flex flex-col">
      <Stage
        step={1}
        title="入站流量"
        count={inbounds.length}
        description="来自这些入站的连接进入路由；开启嗅探的入站才能按域名与协议匹配。"
      >
        {inbounds.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {inbounds.map((inbound) => (
              <li
                key={inbound.id}
                className="flex h-7 items-center gap-2 rounded-control bg-raised px-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line)]"
              >
                <span className="font-mono">{inbound.tag}</span>
                <span className="text-fg-3">{protocolLabels[inbound.protocol]}</span>
                {inbound.sniffing.enabled ? (
                  <span title="已开启嗅探" className="flex items-center text-teal">
                    <HugeiconsIcon icon={Radar} className="size-3" aria-hidden />
                    <span className="sr-only">已开启嗅探</span>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-13 text-fg-3">没有启用的入站，路由不会处理任何流量。</p>
        )}
      </Stage>

      <Stage
        step={2}
        title="内置规则"
        description="固定排在自定义规则之前。阻断与直连需要分别启用 Blackhole 与 Freedom 出站。"
      >
        <div className="grid gap-3 xl:grid-cols-2">
          <BuiltinCard tone="rose" title="阻断" target={blockTag} missing="缺少启用的 Blackhole 出站">
            <SwitchRow
              label="BitTorrent"
              hint="依赖入站嗅探识别。"
              checked={draft.blockTorrent}
              onCheckedChange={(value) => set({ blockTorrent: value })}
            />
            <Row label="IP" stacked>
              <GeoTokenField
                kind="geoip"
                label="阻断 IP"
                value={draft.blockedIps}
                onChange={(value) => set({ blockedIps: value })}
                placeholder="geoip:private"
              />
            </Row>
            <Row label="域名" stacked>
              <fieldset className="flex flex-wrap gap-1.5" aria-label="阻断域名预设">
                {blockingPresets.map((preset) => {
                  const included = preset.domains.every((domain) => draft.blockedDomains.includes(domain));
                  return (
                    <Button
                      key={preset.name}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={included}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          blockedDomains: [...new Set([...current.blockedDomains, ...preset.domains])],
                        }))
                      }
                    >
                      {preset.name}
                      {included ? ' · 已添加' : ''}
                    </Button>
                  );
                })}
              </fieldset>
              <GeoTokenField
                kind="geosite"
                label="阻断域名"
                value={draft.blockedDomains}
                onChange={(value) => set({ blockedDomains: value })}
                placeholder="geosite:category-ads-all"
              />
              <p className="text-12 text-fg-3">预设只补充缺少的条目；可在列表中移除，保存并发布后生效。</p>
            </Row>
          </BuiltinCard>
          <BuiltinCard tone="teal" title="直连" target={directTag} missing="缺少启用的 Freedom 出站">
            <Row label="IP" stacked>
              <GeoTokenField
                kind="geoip"
                label="直连 IP"
                value={draft.directIps}
                onChange={(value) => set({ directIps: value })}
                placeholder="geoip:cn"
              />
            </Row>
            <Row label="域名" stacked>
              <GeoTokenField
                kind="geosite"
                label="直连域名"
                value={draft.directDomains}
                onChange={(value) => set({ directDomains: value })}
                placeholder="geosite:cn"
              />
            </Row>
          </BuiltinCard>
        </div>
      </Stage>

      <Stage
        step={3}
        title="自定义规则"
        count={config.rules.length}
        description="自上而下匹配，命中即停止。拖动左侧手柄调整优先级。"
        actions={
          <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5" onClick={() => setEditing('new')}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} className="size-3.5" />
            新建规则
          </Button>
        }
      >
        {config.rules.length === 0 ? (
          <EmptyState
            icon={ListTree}
            title="没有自定义规则"
            description="例如把 geosite:openai 指向特定出站，或让 geosite:netflix 走代理。"
          />
        ) : (
          <SortableList
            label="自定义规则"
            items={config.rules}
            getLabel={(rule) => rule.name || '未命名规则'}
            onReorder={(next) => actions.reorderRules(next)}
            className="flex flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)] [&>li+li]:border-t [&>li+li]:border-line-subtle"
          >
            {(rule, index) => {
              const conditions = summary(rule);
              const missing = !rule.outboundTarget && !allOutboundTags.includes(rule.outboundTag);
              return (
                <div
                  className={cn(
                    'relative flex items-center gap-3 bg-raised py-2.5 pr-3 pl-2 hover:bg-hover',
                    !rule.enabled && 'bg-inset/60',
                  )}
                >
                  <DragHandle />
                  <span className="w-4 shrink-0 text-center font-mono text-11 text-fg-3 tabular-nums">{index + 1}</span>
                  <div className={cn('min-w-0 flex-1', !rule.enabled && 'opacity-60')}>
                    <button
                      type="button"
                      onClick={() => setEditing(rule)}
                      className="text-13 font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
                    >
                      {rule.name || '未命名规则'}
                    </button>
                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
                      {conditions.slice(0, 5).map((item) => (
                        <Pill key={item} mono>
                          {item}
                        </Pill>
                      ))}
                      {conditions.length > 5 && <span className="text-12 text-fg-3">+{conditions.length - 5}</span>}
                      {conditions.length === 0 && <span className="text-12 text-fg-3">{emptyRuleMessage}</span>}
                    </div>
                  </div>
                  <span className={cn('flex shrink-0 items-center gap-1.5', !rule.enabled && 'opacity-60')}>
                    <HugeiconsIcon icon={ArrowRight} className="size-3.5 text-fg-3" aria-hidden />
                    <Pill tone={missing ? 'rose' : outboundTone(rule.outboundTag, config)} mono>
                      {rule.outboundTarget ? targetName(resources.data, rule.outboundTarget) : rule.outboundTag}
                      {missing && ' · 不存在'}
                    </Pill>
                  </span>
                  <div className="relative z-10 flex shrink-0 items-center gap-1">
                    <Switch
                      aria-label={`${rule.enabled ? '停用' : '启用'}规则 ${rule.name}`}
                      checked={rule.enabled}
                      onChange={(value) => actions.saveRule({ ...rule, enabled: value })}
                      className="mx-1"
                    />
                    <MenuRoot>
                      <MenuTrigger
                        render={<Button variant="ghost" size="icon-xs" aria-label="规则操作" className="text-fg-3" />}
                      >
                        <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
                      </MenuTrigger>
                      <MenuContent align="end" className="min-w-36">
                        <MenuGroup>
                          <MenuItem onClick={() => setEditing(rule)}>
                            <HugeiconsIcon aria-hidden="true" icon={Settings2} />
                            编辑
                          </MenuItem>
                        </MenuGroup>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuItem variant="destructive" onClick={() => void remove(rule)}>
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
      </Stage>

      <Stage step={4} title="默认出口" description="以上都没有命中的流量。" last>
        <FormCard>
          <Row
            label="默认出站"
            hint={draft.defaultOutbound ? '手动指定。' : `按出站顺序，当前为 ${outboundTags[0] ?? '无'}。`}
          >
            <SelectMenu
              value={draft.defaultOutbound || '__order__'}
              onChange={(value) => set({ defaultOutbound: value === '__order__' ? '' : value })}
              options={[
                { value: '__order__', label: '按出站顺序' },
                ...outboundTags.map((tag) => ({ value: tag, label: tag })),
              ]}
              ariaLabel="默认出站"
              className="h-8 w-full"
            />
          </Row>
          <Row label="域名策略" hint="IPIfNonMatch：域名未命中时解析为 IP 再匹配。">
            <SelectMenu
              value={draft.routingStrategy}
              onChange={(value) => set({ routingStrategy: value as XraySettings['routingStrategy'] })}
              options={(['AsIs', 'IPIfNonMatch', 'IPOnDemand'] as const).map((value) => ({ value, label: value }))}
              ariaLabel="域名策略"
              className="h-8 w-full"
            />
          </Row>
        </FormCard>
        {fallback && (
          <p className="flex items-center gap-1.5 text-12 text-fg-3">
            未命中流量 <HugeiconsIcon icon={ArrowRight} className="size-3" aria-hidden />
            <Pill tone={outboundTone(fallback, config)} mono>
              {fallback}
            </Pill>
          </p>
        )}
      </Stage>

      <div
        className={cn(
          'sticky bottom-4 z-10 mt-6 flex items-center justify-between gap-3 rounded-card bg-raised px-4 py-2.5 shadow-popover transition-[opacity,translate] duration-200 motion-reduce:transition-none',
          dirty ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0',
        )}
        aria-hidden={!dirty}
      >
        <p className="text-12 text-fg-2">内置规则或默认出口有未保存的修改</p>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" tabIndex={dirty ? 0 : -1} onClick={clear}>
            撤销
          </Button>
          <Button size="sm" tabIndex={dirty ? 0 : -1} variant="primary" onClick={save}>
            保存
          </Button>
        </div>
      </div>

      {editing && (
        <RuleEditor
          serverId={server.id}
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          outbounds={config.outbounds}
          inboundTags={config.inbounds.map((item) => item.tag)}
          onClose={() => setEditing(null)}
          onSave={async (rule, created, base) => {
            if (!(await xrayActions(server.id, base).saveRule(rule))) return;
            setEditing(null);
            toast.success(created ? '已创建路由规则' : '已保存路由规则');
          }}
        />
      )}
    </div>
  );
}

/** 路由：按匹配顺序排成流水线——入站 → 内置规则 → 自定义规则（可拖拽）→ 默认出口。 */
export function RoutingView({ server }: { server: Server }) {
  const config = useXrayConfig(server.id);
  return <RoutingPipeline key={server.id} server={server} settings={config.settings} />;
}
