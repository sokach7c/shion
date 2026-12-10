import {
  CheckIcon as Check,
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  HelpCircleIcon as CircleHelp,
  Layers01Icon as Layers,
  RotateCcwIcon as RotateCcw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMemo, useState } from 'react';
import type { ClashMeta, CustomProxyGroup, ProxyModule } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { HelpPopover } from '@/components/feedback/help-popover';
import { EmptyState } from '@/components/feedback/notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MenuContent, MenuGroup, MenuItem, MenuLabel, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { SectionHeader, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import { GroupCard } from '@/pages/clash/editor/groups/group-card';
import { type GroupSettingsValue, NameEditor } from '@/pages/clash/editor/groups/group-common';
import { GroupOrderPanel } from '@/pages/clash/editor/groups/group-order-panel';
import { RoutingRules } from '@/pages/clash/editor/rules/rules-management';
import { removeCustomGroup, renamePolicyReferences } from '@/pages/clash/editor/state/draft-actions';
import { buildName, type NameDraft, parseNameDraft, withListener } from '@/pages/clash/editor/state/groups';
import { enabledModules, moduleDisplayName, newId } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta, usePreview } from '@/pages/clash/editor/state/use-editor-actions';
import { isInfoNode } from '@/services/subscription';
import { confirmDialog } from '@/stores/confirmation';

const CATEGORIES: { id: string; name: string }[] = [
  { id: 'core', name: '核心组' },
  { id: 'service', name: '常用服务' },
  { id: 'social', name: '社交通讯' },
  { id: 'media', name: '流媒体' },
  { id: 'game', name: '游戏平台' },
  { id: 'tech', name: '技术服务' },
  { id: 'finance', name: '金融服务' },
  { id: 'other', name: '其他' },
  { id: 'custom', name: '自定义分组' },
];

const labelRowClass = 'flex min-h-7 items-center gap-2';
const labelClass = 'text-12 text-fg-3';

function ModuleHint({ moduleId }: { moduleId: string }) {
  const gemini = moduleId === 'gemini';
  return (
    <HelpPopover
      label={gemini ? 'Gemini 分流说明' : '谷歌学术分流说明'}
      className="pointer-events-auto"
      side="bottom"
      align="start"
      contentClassName="w-[340px] bg-overlay p-3"
    >
      <div className="flex flex-col gap-2 text-12">
        <div className="flex items-center gap-2">
          <HugeiconsIcon aria-hidden="true" icon={CircleHelp} className="h-4 w-4 text-amber" />
          <div className="font-medium text-fg">{gemini ? 'Gemini 分流说明' : '谷歌学术分流说明'}</div>
        </div>
        <div className="leading-relaxed text-fg-3">
          {gemini
            ? '由于 Gemini 验证机制调整，Gemini 与 Google 需要分流到同一出口节点，否则可能出现登录/验证失败问题。'
            : '谷歌学术对 IP 质量要求高于其它 Google 服务，建议使用IP质量更高的节点。'}
        </div>
        <ul className="ml-4 flex list-disc flex-col gap-1 text-fg-3">
          <li>{gemini ? '默认：Gemini 位于 AI 服务分流之中' : '默认：谷歌学术位于教育资源分流之中'}</li>
          <li>{gemini ? '也提供：单独的 Gemini 分流组供手动选择' : '也提供：单独的谷歌学术分流组供手动选择'}</li>
        </ul>
      </div>
    </HelpPopover>
  );
}

/** 所有分组的名称，用于重名检查 */
function takenNames(exclude: string, meta: ClashMeta | undefined) {
  const { config, nodes } = useEditorStore.getState();
  const names = new Set<string>(['DIRECT', 'REJECT', ...nodes.map((node) => node.name)]);
  for (const m of meta?.modules ?? []) names.add(moduleDisplayName(m, config.proxyGroupNameOverrides));
  for (const g of config.customProxyGroups ?? []) names.add(g.name.trim());
  for (const g of config.dialerProxyGroups ?? []) names.add(g.name.trim());
  names.delete(exclude);
  return names;
}

function useNodeCounts() {
  const preview = usePreview().data;
  const nodes = useEditorStore((s) => s.nodes);
  return useMemo(() => {
    const nodeNames = new Set(nodes.filter((n) => !isInfoNode(n.name)).map((n) => n.name));
    return new Map(
      (preview?.groups ?? []).map((g) => [g.name, g.proxies.filter((p) => nodeNames.has(p)).length + g.use.length]),
    );
  }, [preview?.groups, nodes]);
}

function ModuleCard({ module, nodeCount }: { module: ProxyModule; nodeCount: number }) {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const update = useEditorStore((s) => s.update);
  const name = moduleDisplayName(module, config.proxyGroupNameOverrides);
  const isCore = module.category === 'core';
  const enabled = enabledModules(config, meta).includes(module.id);
  const advanced = config.proxyGroupAdvanced?.[module.id];
  const target = { kind: 'module' as const, id: module.id };

  const toggle = async (next: boolean) => {
    if (!next && isCore) {
      const ok = await confirmDialog({
        title: `确认关闭「${name}」？`,
        description: (
          <span className="block pt-2">
            <span className="block rounded-control bg-amber/10 px-3 py-2.5 text-12 leading-5 text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_22%,transparent)]">
              <span className="font-medium text-amber">警告：</span>「{name}
              」属于核心分流组。关闭后，生成的订阅可能无法正常使用，或出现分流异常。
            </span>
            <span className="mt-3 block leading-6 text-fg-3">除非你打算之后手动修改配置文件，否则不建议取消勾选。</span>
          </span>
        ),
        cancelText: '保持开启',
        confirmText: '继续取消',
        variant: 'warning',
      });
      if (!ok) return;
    }
    update(({ config: c }) => {
      const list = enabledModules(c, meta).filter((id) => id !== module.id);
      return { config: { ...c, enabledGroups: next ? [...list, module.id] : list } };
    });
  };

  const hide = async () => {
    const ok = await confirmDialog(
      isCore
        ? {
            title: `确认删除「${name}」？`,
            description: (
              <span className="block pt-2">
                <span className="block rounded-control bg-amber/10 px-3 py-2.5 text-12 leading-5 text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_22%,transparent)]">
                  <span className="font-medium text-amber">警告：</span>「{name}
                  」属于核心分流组。删除后会从列表隐藏，并从生成配置中移除，可能导致生成的订阅不可用或分流异常。
                </span>
                <span className="mt-3 block leading-6 text-fg-3">之后可以通过“已隐藏”菜单恢复该分组。</span>
              </span>
            ),
            cancelText: '保留',
            confirmText: '删除',
            variant: 'warning',
          }
        : {
            title: `确认删除「${name}」？`,
            description: '删除后会从列表隐藏，并从生成配置中移除；之后可以通过“已隐藏”菜单恢复。',
            confirmText: '删除',
          },
    );
    if (ok)
      update(({ config: c }) => ({
        config: { ...c, hiddenProxyGroups: [...new Set([...(c.hiddenProxyGroups ?? []), module.id])] },
      }));
  };

  const rename = (draft: NameDraft) => {
    const full = buildName({ ...draft, emoji: draft.emoji || module.emoji });
    if (full && takenNames(name, meta).has(full)) {
      toast.warning('代理组名称已存在，请换一个名称。');
      return false;
    }
    update((draft) => {
      const { config: c, nodes } = renamePolicyReferences(draft, name, full || module.name);
      const overrides = { ...(c.proxyGroupNameOverrides ?? {}) };
      if (!full || full === module.name) delete overrides[module.id];
      else overrides[module.id] = full;
      return { nodes, config: { ...c, proxyGroupNameOverrides: overrides } };
    });
    return true;
  };

  const saveSettings = (value: GroupSettingsValue) =>
    update(({ config: c }) => {
      const all = { ...(c.proxyGroupAdvanced ?? {}) };
      const merged = {
        ...all[module.id],
        groupType: value.groupType === module.groupType ? undefined : value.groupType,
        strategy: value.strategy,
        testUrl: value.testUrl,
      };
      const cleaned = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined));
      if (Object.keys(cleaned).length) all[module.id] = cleaned;
      else delete all[module.id];
      return {
        config: {
          ...c,
          proxyGroupAdvanced: all,
          groupListeners: withListener(c.groupListeners, target, value.listener),
        },
      };
    });

  return (
    <GroupCard
      target={target}
      module={module}
      name={name}
      description={module.description}
      canRename={!isCore}
      enabled={enabled}
      onToggleEnabled={(v) => void toggle(v)}
      groupType={advanced?.groupType ?? module.groupType}
      defaultType={module.groupType}
      strategy={advanced?.strategy}
      testUrl={advanced?.testUrl}
      nodeCount={nodeCount}
      initialDraft={() => ({ name: parseNameDraft(name, module.emoji) })}
      onRename={rename}
      onSaveSettings={saveSettings}
      onDelete={() => void hide()}
      hint={module.id === 'gemini' || module.id === 'google-scholar' ? <ModuleHint moduleId={module.id} /> : undefined}
    />
  );
}

function CustomGroupCard({ group, nodeCount }: { group: CustomProxyGroup; nodeCount: number }) {
  const meta = useClashMeta().data;
  const update = useEditorStore((s) => s.update);
  const target = { kind: 'custom' as const, id: group.id };
  const patch = (next: Partial<CustomProxyGroup>) =>
    update(({ config }) => ({
      config: {
        ...config,
        customProxyGroups: (config.customProxyGroups ?? []).map((g) => (g.id === group.id ? { ...g, ...next } : g)),
      },
    }));
  const remove = async () => {
    const ok = await confirmDialog({
      title: `确认删除「${group.name}」？`,
      description: '同时删除指向该分组的自定义规则、规则集和监听端口；移入此组的内置规则恢复到原分组。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (!ok) return;
    update((draft) => removeCustomGroup(draft, group.id));
  };
  return (
    <GroupCard
      target={target}
      name={group.name}
      description={group.description?.trim() || '自定义代理组'}
      canRename
      withDescription
      enabled={group.enabled !== false}
      onToggleEnabled={(enabled) => patch({ enabled })}
      groupType={group.advanced?.groupType ?? group.groupType}
      defaultType="select"
      strategy={group.advanced?.strategy ?? group.strategy}
      testUrl={group.advanced?.testUrl}
      nodeCount={nodeCount}
      initialDraft={() => ({ name: parseNameDraft(group.name, group.emoji), description: group.description ?? '' })}
      onRename={(draft, description) => {
        const full = buildName(draft);
        if (!full) return false;
        if (takenNames(group.name, meta).has(full)) {
          toast.warning('代理组名称已存在，请换一个名称。');
          return false;
        }
        update((current) => {
          const renamed = renamePolicyReferences(current, group.name, full);
          return {
            ...renamed,
            config: {
              ...renamed.config,
              customProxyGroups: renamed.config.customProxyGroups?.map((item) =>
                item.id === group.id
                  ? { ...item, name: full, emoji: draft.emoji, description: description?.trim() || undefined }
                  : item,
              ),
            },
          };
        });
        return true;
      }}
      onSaveSettings={(value) =>
        update(({ config }) => ({
          config: {
            ...config,
            customProxyGroups: (config.customProxyGroups ?? []).map((g) =>
              g.id === group.id
                ? {
                    ...g,
                    groupType: value.groupType,
                    strategy: value.strategy,
                    advanced: { ...g.advanced, groupType: undefined, strategy: undefined, testUrl: value.testUrl },
                  }
                : g,
            ),
            groupListeners: withListener(config.groupListeners, target, value.listener),
          },
        }))
      }
      onDelete={() => void remove()}
    />
  );
}

function CustomGroupsPanel({ counts }: { counts: Map<string, number> }) {
  const meta = useClashMeta().data;
  const groups = useEditorStore((s) => s.config.customProxyGroups);
  const update = useEditorStore((s) => s.update);
  const [draft, setDraft] = useState<NameDraft>({ emoji: '🎯', name: '' });
  const [description, setDescription] = useState('');
  const add = () => {
    const full = buildName(draft);
    if (!full) return;
    if (takenNames('', meta).has(full)) return toast.warning('代理组名称已存在，请换一个名称。');
    update(({ config }) => ({
      config: {
        ...config,
        customProxyGroups: [
          ...(config.customProxyGroups ?? []),
          {
            id: newId('grp_'),
            name: full,
            emoji: draft.emoji,
            enabled: true,
            description: description.trim() || undefined,
            groupType: 'select',
            includeInGroupMembers: true,
          },
        ],
      },
    }));
    setDraft({ emoji: draft.emoji, name: '' });
    setDescription('');
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
        <div className="grid min-w-0 grid-cols-[minmax(5.75rem,1fr)_minmax(0,1.47fr)] gap-1.5">
          <NameEditor
            value={draft}
            onChange={setDraft}
            placeholder="自定义分组名称"
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="描述文本（默认: 自定义代理组）"
            aria-label="自定义分组描述"
            className="min-w-0"
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="[&_svg]:size-3.5"
          title="新增"
          aria-label="新增自定义分组"
          disabled={!draft.name.trim()}
          onClick={add}
        >
          <HugeiconsIcon aria-hidden="true" icon={Check} />
        </Button>
      </div>
      {!groups?.length ? (
        <EmptyState size="sm" icon={Layers} description="暂无自定义分组" />
      ) : (
        <div className="flex flex-col gap-1">
          {groups.map((group) => (
            <CustomGroupCard key={group.id} group={group} nodeCount={counts.get(group.name) ?? 0} />
          ))}
        </div>
      )}
    </div>
  );
}

function Categories() {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const update = useEditorStore((s) => s.update);
  const patchConfig = useEditorStore((s) => s.patchConfig);
  const counts = useNodeCounts();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['core']));
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  const enabled = new Set(enabledModules(config, meta));
  const modules = (meta?.modules ?? []).filter((m) => !hidden.has(m.id));
  const hiddenModules = (meta?.modules ?? []).filter((m) => hidden.has(m.id));
  const toggleCategory = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className={labelRowClass}>
            <p className={labelClass}>规则集 URL</p>
          </div>
          <div
            className="min-w-0 rounded-pill bg-inset/50 px-3 py-2 font-mono text-12 text-fg-3 ring-1 ring-inset ring-line-subtle"
            title={config.ruleProviderBaseUrl}
          >
            <span className="block truncate">{config.ruleProviderBaseUrl}</span>
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <div className={labelRowClass}>
            <p className="text-12 text-amber">高级模式</p>
          </div>
          <div className="flex h-9 w-full items-center justify-center gap-1 rounded-pill bg-inset/50 px-2 ring-1 ring-inset ring-line-subtle">
            <span className="text-12 text-fg-3">{config.proxyGroupAdvancedModeEnabled ? '已开启' : '未开启'}</span>
            <Switch
              checked={config.proxyGroupAdvancedModeEnabled === true}
              onChange={(v) => patchConfig({ proxyGroupAdvancedModeEnabled: v })}
              aria-label="高级模式"
            />
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <div className={labelRowClass}>
          <p className={labelClass}>分流规则组</p>
          {hiddenModules.length > 0 && (
            <MenuRoot>
              <MenuTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto rounded-pill text-fg-3 hover:bg-hover hover:text-fg [&_svg]:size-3"
                    title="恢复隐藏分组"
                  />
                }
              >
                <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
                已隐藏 {hiddenModules.length}
              </MenuTrigger>
              <MenuContent align="end" className="w-56">
                <MenuGroup>
                  <MenuLabel>恢复隐藏分组</MenuLabel>
                  {hiddenModules.map((module) => (
                    <MenuItem
                      key={module.id}
                      className="text-12"
                      onClick={() => {
                        update(({ config: c }) => ({
                          config: {
                            ...c,
                            hiddenProxyGroups: (c.hiddenProxyGroups ?? []).filter((id) => id !== module.id),
                          },
                        }));
                        setExpanded((prev) => new Set(prev).add(module.category));
                      }}
                    >
                      {moduleDisplayName(module, config.proxyGroupNameOverrides)}
                    </MenuItem>
                  ))}
                </MenuGroup>
              </MenuContent>
            </MenuRoot>
          )}
        </div>
        <div className="flex flex-col gap-2">
          {CATEGORIES.map((category) => {
            const list = modules.filter((m) => m.category === category.id);
            const isCustom = category.id === 'custom';
            if (!isCustom && list.length === 0) return null;
            const open = expanded.has(category.id);
            const stats = isCustom
              ? `${config.customProxyGroups?.length ?? 0}`
              : `${list.filter((m) => enabled.has(m.id)).length}/${list.length}`;
            return (
              <div key={category.id} className="overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line)]">
                <button
                  type="button"
                  onClick={() => toggleCategory(category.id)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-2 bg-inset/40 px-2 py-1.5 transition-colors hover:bg-hover"
                >
                  {open ? (
                    <HugeiconsIcon aria-hidden="true" icon={ChevronDown} className="h-3.5 w-3.5 text-fg-3" />
                  ) : (
                    <HugeiconsIcon aria-hidden="true" icon={ChevronRight} className="h-3.5 w-3.5 text-fg-3" />
                  )}
                  <span className="text-12 font-medium text-fg">{category.name}</span>
                  <Badge variant="secondary" className="ml-auto">
                    {stats}
                  </Badge>
                </button>
                {open && (
                  <div className="flex flex-col gap-1 p-2">
                    {isCustom ? (
                      <CustomGroupsPanel counts={counts} />
                    ) : (
                      list.map((module) => (
                        <ModuleCard
                          key={module.id}
                          module={module}
                          nodeCount={counts.get(moduleDisplayName(module, config.proxyGroupNameOverrides)) ?? 0}
                        />
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <GroupOrderPanel />
      <RoutingRules />
    </>
  );
}

export function ProxyGroupsSection({ isExpanded, onToggle }: { isExpanded: boolean; onToggle: () => void }) {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  const visible = (meta?.modules ?? []).filter((m) => !hidden.has(m.id));
  const enabled = new Set(enabledModules(config, meta));
  const customs = config.customProxyGroups ?? [];
  const total = visible.length + customs.length;
  const on = visible.filter((m) => enabled.has(m.id)).length + customs.filter((g) => g.enabled !== false).length;
  return (
    <div>
      <SectionHeader
        icon={Layers}
        title="分流代理组"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={
          <Tag tint="sky">
            已启用 {on} / {total}
          </Tag>
        }
      />
      {isExpanded && (
        <div className={sectionBody('flex flex-col gap-2')}>
          <Categories />
        </div>
      )}
    </div>
  );
}
