import {
  CheckIcon as Check,
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  LinkIcon,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  Search01Icon as Search,
  SlidersHorizontalIcon as SlidersHorizontal,
  TrashIcon as Trash2,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { ClashNode, DialerGroup } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { addTileClass } from '@/components/feedback/notice';
import { Badge } from '@/components/ui/badge';
import { Button, IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { SectionHeader, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import {
  GroupSettingsDialog,
  GroupSummary,
  menuContentClass,
  menuItemClass,
  NameEditor,
} from '@/pages/clash/editor/groups/group-common';
import { renamePolicyReferences } from '@/pages/clash/editor/state/draft-actions';
import {
  buildName,
  findListener,
  groupTypeLabel,
  type NameDraft,
  parseNameDraft,
  withListener,
} from '@/pages/clash/editor/state/groups';
import { enabledModules, moduleDisplayName, newId } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta, usePreview } from '@/pages/clash/editor/state/use-editor-actions';
import { isInfoNode } from '@/services/subscription';
import { confirmDialog } from '@/stores/confirmation';

const EMPTY_DIALERS: DialerGroup[] = [];

const PRESET_RELAY_NAMES = ['🇺🇸 美国中转', '🇭🇰 香港中转', '🇯🇵 日本中转', '🇸🇬 新加坡中转', '🇰🇷 韩国中转', '🇹🇼 台湾中转'];

const listClass = ' max-h-56 flex flex-col gap-1 overflow-y-auto';

/** 代理组名在所有分组中唯一 */
function useTakenNames() {
  const config = useEditorStore((s) => s.config);
  const nodes = useEditorStore((s) => s.nodes);
  const meta = useClashMeta().data;
  return (exceptId?: string) => {
    const names = new Set<string>([
      'DIRECT',
      'REJECT',
      ...nodes.map((node) => node.name),
      ...(meta?.modules ?? []).map((module) => moduleDisplayName(module, config.proxyGroupNameOverrides)),
    ]);
    for (const g of config.dialerProxyGroups ?? []) if (g.id !== exceptId) names.add(g.name.trim());
    for (const g of config.customProxyGroups ?? []) names.add(g.name.trim());
    for (const name of Object.values(config.proxyGroupNameOverrides ?? {})) names.add(name.trim());
    return names;
  };
}

function NodePick({
  node,
  selected,
  disabled,
  tone,
  hint,
  onToggle,
}: {
  node: { name: string; type: string };
  selected: boolean;
  disabled?: boolean;
  tone: 'relay' | 'target';
  hint?: string;
  onToggle: () => void;
}) {
  const relay = tone === 'relay';
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'flex w-full items-center gap-2 rounded-xs px-2 py-1 text-left text-12 transition-colors',
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer',
        selected
          ? relay
            ? 'bg-accent/20 text-accent-text'
            : 'bg-teal/20 text-teal'
          : disabled
            ? ''
            : 'text-fg hover:bg-hover',
      )}
    >
      <span
        className={cn(
          'flex h-3 w-3 shrink-0 items-center justify-center rounded-xs',
          selected
            ? relay
              ? 'bg-accent shadow-[inset_0_0_0_1px_var(--accent)]'
              : 'bg-teal shadow-[inset_0_0_0_1px_var(--data-teal)]'
            : 'shadow-[inset_0_0_0_1px_var(--line)]',
        )}
      >
        {selected && <HugeiconsIcon aria-hidden="true" icon={Check} className="h-2 w-2 text-on-accent" />}
      </span>
      <Badge variant="outline">{node.type}</Badge>
      <span className="truncate">{node.name === 'DIRECT' ? 'DIRECT（直连）' : node.name}</span>
      {hint && <span className="ml-auto shrink-0 text-12 text-fg-3">{hint}</span>}
    </button>
  );
}

function PickList({
  title,
  placeholder,
  empty,
  items,
  render,
}: {
  title: string;
  placeholder: string;
  empty: string;
  items: { name: string }[];
  render: (item: { name: string; type: string }) => React.ReactNode;
}) {
  const [search, setSearch] = useState('');
  const keyword = search.trim().toLowerCase();
  const visible = keyword
    ? items.filter((n) => (n.name === 'DIRECT' ? 'DIRECT（直连）' : n.name).toLowerCase().includes(keyword))
    : items;
  return (
    <div>
      <div className="mb-1 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-12 text-fg-3">{title}</p>
        <div className="relative w-full sm:max-w-[220px]">
          <HugeiconsIcon
            aria-hidden="true"
            icon={Search}
            className="absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-fg-3"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
            disabled={items.length === 0}
            className="pl-7"
          />
        </div>
      </div>
      <div className={listClass}>
        {visible.map((item) => render(item as { name: string; type: string }))}
        {items.length === 0 ? (
          <p className="py-2 text-center text-12 text-fg-3">{empty}</p>
        ) : keyword && visible.length === 0 ? (
          <p className="py-2 text-center text-12 text-fg-3">未找到匹配节点</p>
        ) : null}
      </div>
    </div>
  );
}

function DialerCard({ group, effective }: { group: DialerGroup; effective: ClashNode[] }) {
  const groups = useEditorStore((s) => s.config.dialerProxyGroups) ?? EMPTY_DIALERS;
  const listeners = useEditorStore((s) => s.config.groupListeners);
  const update = useEditorStore((s) => s.update);
  const taken = useTakenNames();
  const [expanded, setExpanded] = useState(false);
  const [renaming, setRenaming] = useState<NameDraft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const enabled = group.enabled !== false;
  const effectiveNames = new Set(effective.map((n) => n.name));
  const config = useEditorStore((s) => s.config);
  const meta = useClashMeta().data;
  const target = { kind: 'dialer' as const, id: group.id };
  const binding = findListener(listeners, target);

  const patch = (next: Partial<DialerGroup>) =>
    update(({ config }) => ({
      config: {
        ...config,
        dialerProxyGroups: (config.dialerProxyGroups ?? []).map((g) => (g.id === group.id ? { ...g, ...next } : g)),
      },
    }));

  // 其它启用中的组已占用的落地节点不能再作为中转
  const usedTargets = new Set(
    groups.filter((g) => g.id === group.id || g.enabled !== false).flatMap((g) => g.targetNodes),
  );
  const enabledModulesSet = new Set(
    enabledModules(config, meta).filter((id) => !config.hiddenProxyGroups?.includes(id)),
  );
  const relayGroups = [
    ...(meta?.modules ?? [])
      .filter((module) => enabledModulesSet.has(module.id))
      .map((module) => ({ name: moduleDisplayName(module, config.proxyGroupNameOverrides), type: '内置组' })),
    ...(config.customProxyGroups ?? [])
      .filter((item) => item.enabled !== false)
      .map((item) => ({ name: item.name, type: '自定义组' })),
  ];
  const relayOptions = [
    { name: 'DIRECT', type: 'direct' },
    ...effective.filter((n) => !usedTargets.has(n.name)),
    ...relayGroups,
  ];
  const targetOptions = effective.filter((n) => !group.relayNodes.includes(n.name));

  const toggle = (name: string, relay: boolean) => {
    const key = relay ? 'relayNodes' : 'targetNodes';
    const list = group[key];
    patch({ [key]: list.includes(name) ? list.filter((n) => n !== name) : [...list, name] });
  };

  const enable = (next: boolean) => {
    if (!next) return patch({ enabled: false });
    const others = groups.filter((g) => g.id !== group.id && g.enabled !== false);
    const otherTargets = new Set(others.flatMap((g) => g.targetNodes).filter((n) => effectiveNames.has(n)));
    const otherRelays = new Set(others.flatMap((g) => g.relayNodes).filter((n) => effectiveNames.has(n)));
    const targetNodes = group.targetNodes.filter(
      (n) => !effectiveNames.has(n) || (!otherTargets.has(n) && !otherRelays.has(n)),
    );
    const relayNodes = group.relayNodes.filter((n) => n === 'DIRECT' || !effectiveNames.has(n) || !otherTargets.has(n));
    patch({ enabled: true, relayNodes, targetNodes });
    const removed = [group.relayNodes.length - relayNodes.length, group.targetNodes.length - targetNodes.length];
    if (removed[0] || removed[1])
      toast.warning('中转组已启用并自动修正冲突', {
        description: [
          removed[0] ? `已移除 ${removed[0]} 个冲突中转节点` : null,
          removed[1] ? `已移除 ${removed[1]} 个冲突落地节点` : null,
        ]
          .filter(Boolean)
          .join('；'),
      });
  };

  const commitRename = () => {
    if (!renaming) return;
    const name = buildName(renaming);
    if (!name) return;
    if (taken(group.id).has(name)) return toast.warning('代理组名称已存在，请换一个名称。');
    update((draft) => {
      const renamed = renamePolicyReferences(draft, group.name, name);
      return {
        ...renamed,
        config: {
          ...renamed.config,
          dialerProxyGroups: renamed.config.dialerProxyGroups?.map((item) =>
            item.id === group.id ? { ...item, name } : item,
          ),
        },
      };
    });
    setRenaming(null);
  };

  const remove = async () => {
    if (binding) {
      const ok = await confirmDialog({
        title: `确认删除「${group.name}」？`,
        description: (
          <span className="block pt-2">
            <span className="block rounded-card bg-amber/10 px-3 py-2 leading-6 text-amber/90 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_20%,transparent)]">
              <span className="font-medium text-amber">警告：</span>该中转组已绑定监听端口 {binding.port}
              ，删除中转组会一并移除该监听端口。
            </span>
          </span>
        ),
        confirmText: '删除',
        variant: 'warning',
      });
      if (!ok) return;
    }
    update(({ config }) => ({
      config: {
        ...config,
        dialerProxyGroups: (config.dialerProxyGroups ?? []).filter((g) => g.id !== group.id),
        groupListeners: withListener(config.groupListeners, target, null),
        proxyGroupOrder: (config.proxyGroupOrder ?? []).filter((k) => k !== `dialer:${group.id}`),
      },
    }));
  };

  const relayCount = group.relayNodes.filter((n) => relayOptions.some((option) => option.name === n)).length;
  const targetCount = group.targetNodes.filter((n) => effectiveNames.has(n)).length;

  return (
    <div className="rise-in rounded-control bg-raised ring-1 ring-inset ring-line-subtle transition-shadow duration-200 hover:ring-line">
      <div className="relative flex items-center gap-2 px-3 py-2">
        {!renaming && (
          <button
            type="button"
            className="absolute inset-0 z-0 cursor-pointer rounded-control transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none"
            aria-label={expanded ? `收起 ${group.name}` : `展开 ${group.name}`}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          />
        )}
        {expanded ? (
          <HugeiconsIcon
            icon={ChevronDown}
            className="pointer-events-none relative z-10 h-4 w-4 text-fg-3"
            aria-hidden
          />
        ) : (
          <HugeiconsIcon
            icon={ChevronRight}
            className="pointer-events-none relative z-10 h-4 w-4 text-fg-3"
            aria-hidden
          />
        )}
        {renaming ? (
          <>
            <NameEditor
              value={renaming}
              onChange={setRenaming}
              placeholder="中转组名称"
              autoFocus
              className="relative z-10"
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenaming(null);
              }}
            />
            <div className="relative z-10 flex items-center gap-1">
              <IconButton size="bare" label="保存" className="h-7 w-7 [&_svg]:size-3.5" onClick={commitRename}>
                <HugeiconsIcon aria-hidden="true" icon={Check} />
              </IconButton>
              <IconButton
                size="bare"
                label="取消"
                className="h-7 w-7 [&_svg]:size-3.5"
                onClick={() => setRenaming(null)}
              >
                <HugeiconsIcon aria-hidden="true" icon={X} />
              </IconButton>
            </div>
          </>
        ) : (
          <>
            <div className="pointer-events-none relative z-10 flex min-w-0 items-center gap-1">
              <span className="truncate text-13 font-medium text-fg" title={group.name}>
                {group.name}
              </span>
              <IconButton
                size="bare"
                label="改名"
                className="pointer-events-auto h-7 w-7 [&_svg]:size-3.5"
                onClick={() => setRenaming(parseNameDraft(group.name, '🔗'))}
              >
                <HugeiconsIcon aria-hidden="true" icon={Pencil} />
              </IconButton>
            </div>
            <GroupSummary
              className="pointer-events-none relative z-10 ml-auto flex"
              disabled={!enabled}
              items={[
                { label: `${relayCount} 中转`, tone: 'accent' },
                { label: `${targetCount} 落地`, tone: 'success', separator: 'arrow' },
              ]}
            />
            <Switch
              aria-label={`启用 ${group.name} 中转组`}
              checked={enabled}
              className="relative z-10"
              onChange={enable}
            />
            <Button
              variant="ghost"
              size="sm"
              className="relative z-10 shrink-0 text-fg-3 hover:text-accent-text [&_svg]:size-3.5"
              title={`高级设置（类型：${groupTypeLabel(group.type, group.strategy)}）`}
              aria-label={`打开 ${group.name} 高级设置`}
              onClick={() => setSettingsOpen(true)}
            >
              <HugeiconsIcon aria-hidden="true" icon={SlidersHorizontal} />
              {(group.type !== 'select' || binding) && (
                <span aria-hidden className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent" />
              )}
            </Button>
            <IconButton
              size="bare"
              label={`删除 ${group.name} 中转组`}
              onClick={() => void remove()}
              className="relative z-10 h-7 w-7 p-1 text-fg-3 hover:text-rose [&_svg]:size-3.5"
            >
              <HugeiconsIcon aria-hidden="true" icon={Trash2} />
            </IconButton>
          </>
        )}
      </div>
      {expanded && (
        <div className="flex rise-in flex-col gap-3 border-t px-3 pt-3 pb-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] motion-reduce:animate-none">
          <PickList
            title="中转节点（流量入口）"
            placeholder="搜索中转节点..."
            empty="无可用节点"
            items={relayOptions}
            render={(node) => (
              <NodePick
                key={node.name}
                node={node}
                tone="relay"
                selected={group.relayNodes.includes(node.name)}
                onToggle={() => toggle(node.name, true)}
              />
            )}
          />
          <PickList
            title="落地节点（流量出口）"
            placeholder="搜索落地节点..."
            empty="请先选择中转节点"
            items={targetOptions}
            render={(node) => {
              const usedByOther = groups.some(
                (g) => g.id !== group.id && g.enabled !== false && g.targetNodes.includes(node.name),
              );
              return (
                <NodePick
                  key={node.name}
                  node={node}
                  tone="target"
                  selected={group.targetNodes.includes(node.name)}
                  disabled={usedByOther}
                  hint={usedByOther ? '已被其他组使用' : undefined}
                  onToggle={() => toggle(node.name, false)}
                />
              );
            }}
          />
        </div>
      )}
      <GroupSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        name={group.name}
        target={target}
        initial={{ groupType: group.type, strategy: group.strategy, testUrl: group.testUrl }}
        onSave={(value) =>
          update(({ config }) => ({
            config: {
              ...config,
              dialerProxyGroups: (config.dialerProxyGroups ?? []).map((g) =>
                g.id === group.id
                  ? { ...g, type: value.groupType, strategy: value.strategy, testUrl: value.testUrl }
                  : g,
              ),
              groupListeners: withListener(config.groupListeners, target, value.listener),
            },
          }))
        }
      />
    </div>
  );
}

export function DialerSection({ isExpanded, onToggle }: { isExpanded: boolean; onToggle: () => void }) {
  const groups = useEditorStore((s) => s.config.dialerProxyGroups) ?? EMPTY_DIALERS;
  const nodes = useEditorStore((s) => s.nodes);
  const update = useEditorStore((s) => s.update);
  const taken = useTakenNames();
  const [custom, setCustom] = useState<NameDraft>({ emoji: '🔗', name: '' });
  const excluded = new Set(usePreview().data?.excludedNodes ?? []);
  const effective = nodes.filter((n) => !isInfoNode(n.name) && !excluded.has(n.name));

  const add = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (taken().has(trimmed)) return toast.warning('代理组名称已存在，请换一个名称。');
    update(({ config }) => ({
      config: {
        ...config,
        dialerProxyGroups: [
          ...(config.dialerProxyGroups ?? []),
          { id: newId('dlr_'), name: trimmed, type: 'select', relayNodes: [], targetNodes: [] },
        ],
      },
    }));
    setCustom({ emoji: '🔗', name: '' });
  };

  return (
    <div>
      <SectionHeader
        icon={LinkIcon}
        title="中转代理组"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={<Tag tint={groups.length ? 'sky' : null}>{groups.length ? `${groups.length} 组` : '可选'}</Tag>}
      />
      {isExpanded && (
        <div className={sectionBody('flex flex-col gap-3')}>
          {groups.map((group) => (
            <DialerCard key={group.id} group={group} effective={effective} />
          ))}
          {effective.length === 0 && groups.length === 0 && (
            <p className="py-2 text-center text-12 text-fg-3">请先导入节点后配置中转代理组</p>
          )}
          <MenuRoot>
            <MenuTrigger render={<Button variant="outline" size="sm" className={cn(addTileClass, 'w-full')} />}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} className="h-3.5 w-3.5" />
              添加中转组
            </MenuTrigger>
            <MenuContent align="start" className={cn('w-(--anchor-width)', menuContentClass)}>
              <MenuGroup>
                {PRESET_RELAY_NAMES.map((name) => (
                  <MenuItem key={name} onClick={() => add(name)} className={cn(menuItemClass, 'text-13')}>
                    {name}
                  </MenuItem>
                ))}
                <MenuSeparator className="bg-inset/40" />
                <MenuLabel className="p-2 font-normal text-fg">
                  <div className="flex gap-2">
                    <NameEditor
                      value={custom}
                      onChange={setCustom}
                      placeholder="自定义名称"
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') add(buildName(custom));
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => add(buildName(custom))}
                      disabled={!buildName(custom)}
                      aria-label="添加自定义中转组"
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Plus} className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </MenuLabel>
              </MenuGroup>
            </MenuContent>
          </MenuRoot>
        </div>
      )}
    </div>
  );
}
