import { PlusIcon as Plus, RotateCcwIcon as RotateCcw, XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useState } from 'react';
import type { AdvancedConfig, MemberRef, TargetRef } from '@/apis/clash';
import { ChoiceChip, ChoiceGroup } from '@/components/form/option-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { sourceDisplayLabel } from '@/pages/clash/editor/nodes/sources-panel';
import { activeModuleIds, cycleCreatingGroups, memberKey, mergeMemberOrder } from '@/pages/clash/editor/state/groups';
import { moduleDisplayName } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta, usePreview } from '@/pages/clash/editor/state/use-editor-actions';
import { isInfoNode } from '@/services/subscription';

type Member = { key: string; label: string; kind: string; ref: MemberRef };

const titleClass = 'mb-2 block text-12 font-medium text-fg-3';

function DragHandle() {
  return (
    <span className="grid grid-cols-2 gap-0.5 text-fg-3">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <span key={i} className="h-0.5 w-0.5 rounded-full bg-current" />
      ))}
    </span>
  );
}

function regexError(value: string | undefined) {
  if (!value?.trim()) return null;
  try {
    new RegExp(value);
    return null;
  } catch {
    return '正则表达式无效';
  }
}

/** 读写某个分组的高级配置（内置分组存 proxyGroupAdvanced，自定义分组存在分组自身） */
export function useAdvanced(target: TargetRef) {
  const advanced =
    useEditorStore((s) =>
      target.kind === 'module'
        ? s.config.proxyGroupAdvanced?.[target.id]
        : s.config.customProxyGroups?.find((g) => g.id === target.id)?.advanced,
    ) ?? {};
  const update = useEditorStore((s) => s.update);
  const patch = (next: Partial<AdvancedConfig>, history = true) =>
    update(
      ({ config }) => {
        const merged = Object.fromEntries(
          Object.entries({ ...advanced, ...next }).filter(
            ([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0) && v !== '',
          ),
        ) as AdvancedConfig;
        if (target.kind === 'module') {
          const all = { ...(config.proxyGroupAdvanced ?? {}) };
          if (Object.keys(merged).length) all[target.id] = merged;
          else delete all[target.id];
          return { config: { ...config, proxyGroupAdvanced: all } };
        }
        return {
          config: {
            ...config,
            customProxyGroups: (config.customProxyGroups ?? []).map((g) =>
              g.id === target.id ? { ...g, advanced: Object.keys(merged).length ? merged : undefined } : g,
            ),
          },
        };
      },
      { history },
    );
  return { advanced, patch };
}

function MemberHeader({
  title,
  nodeCount,
  groupCount,
  nodeAction,
  groupAction,
  onNodes,
  onGroups,
  extra,
  disabled,
}: {
  title: string;
  nodeCount: number;
  groupCount: number;
  nodeAction: string;
  groupAction: string;
  onNodes: () => void;
  onGroups: () => void;
  extra?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="mb-2 flex min-h-6 flex-wrap items-center gap-1.5">
      <span className="text-12 font-medium text-fg-3">{title}</span>
      <span className="rounded-pill bg-inset/50 px-1.5 py-0.5 text-12 text-fg-3 ring-1 ring-inset ring-line-subtle">
        节点 {nodeCount}
      </span>
      <span className="rounded-pill bg-inset/50 px-1.5 py-0.5 text-12 text-fg-3 ring-1 ring-inset ring-line-subtle">
        代理组 {groupCount}
      </span>
      <div className="ml-auto flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          className="text-fg-3 hover:text-fg"
          disabled={disabled || nodeCount === 0}
          onClick={onNodes}
        >
          {nodeAction}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-fg-3 hover:text-fg"
          disabled={disabled || groupCount === 0}
          onClick={onGroups}
        >
          {groupAction}
        </Button>
        {extra}
      </div>
    </div>
  );
}

export function AdvancedPanel({
  target,
  groupName,
  rulesCount,
  rulesContent,
}: {
  target: TargetRef;
  groupName: string;
  rulesCount: number;
  rulesContent: ReactNode;
}) {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const nodes = useEditorStore((s) => s.nodes);
  const previewQuery = usePreview(target);
  const preview = previewQuery.data;
  const canEditMembers = previewQuery.isCurrent && !preview?.error;
  const { advanced, patch } = useAdvanced(target);
  const [dragging, setDragging] = useState<string | null>(null);

  const sources = (config.sources ?? []).filter((s) => s.content.trim() && !s.useProxyProviders);
  const enabled = new Set(activeModuleIds(config, meta));
  const filteredKeys = new Set((preview?.excludedNodes ?? []).map((name) => `node:${name}`));
  const blockedGroups = cycleCreatingGroups(preview?.groups ?? [], groupName);
  const candidates: Member[] = (
    [
      { key: 'direct', label: 'DIRECT', kind: '内置策略', ref: { kind: 'direct' as const } },
      { key: 'reject', label: 'REJECT', kind: '内置策略', ref: { kind: 'reject' as const } },
      ...nodes
        .filter((n) => !isInfoNode(n.name) && !filteredKeys.has(`node:${n.name}`))
        .map((n) => ({
          key: `node:${n.name}`,
          label: n.name,
          kind: '节点',
          ref: { kind: 'node' as const, name: n.name },
        })),
      ...(meta?.modules ?? [])
        .filter((m) => enabled.has(m.id))
        .map((m) => ({
          key: `module:${m.id}`,
          label: moduleDisplayName(m, config.proxyGroupNameOverrides),
          kind: '代理组',
          ref: { kind: 'module' as const, id: m.id },
        })),
      ...(config.customProxyGroups ?? [])
        .filter((g) => g.enabled !== false)
        .map((g) => ({
          key: `custom:${g.id}`,
          label: g.name,
          kind: '代理组',
          ref: { kind: 'custom' as const, id: g.id },
        })),
    ] as Member[]
  ).filter((m) => m.key !== `${target.kind}:${target.id}`);
  const byLabel = new Map(candidates.map((m) => [m.label, m]));
  const generated = preview?.groups.find((g) => g.name === groupName)?.proxies ?? [];
  const included = generated.map((name) => byLabel.get(name)).filter((m): m is Member => Boolean(m));
  const includedKeys = new Set(included.map((m) => m.key));
  const excluded = candidates.filter((m) => !includedKeys.has(m.key));
  const isNode = (m: Member) => m.ref.kind === 'node';
  const isGroup = (m: Member) => m.ref.kind === 'module' || m.ref.kind === 'custom';

  const setMembers = (exclude: Member[], include: Member[]) => {
    if (!canEditMembers) return;
    include = include.filter((m) => !isGroup(m) || !blockedGroups.has(m.label));
    const excludeKeys = new Set(exclude.map((m) => m.key));
    const includeKeys = new Set(include.map((m) => m.key));
    const extra = (advanced.extraMembers ?? []).filter((m) => !excludeKeys.has(memberKey(m)));
    const removed = (advanced.excludedMembers ?? []).filter((m) => !includeKeys.has(memberKey(m)));
    patch({
      extraMembers: [...extra, ...include.filter((m) => !extra.some((e) => memberKey(e) === m.key)).map((m) => m.ref)],
      excludedMembers: [
        ...removed,
        ...exclude.filter((m) => !removed.some((e) => memberKey(e) === m.key)).map((m) => m.ref),
      ],
      memberOrder: mergeMemberOrder(
        advanced.memberOrder,
        [...included.filter((m) => !excludeKeys.has(m.key)).map((m) => m.ref), ...include.map((m) => m.ref)],
        filteredKeys,
      ),
    });
  };

  const reorder = (from: string, to: string) => {
    if (!canEditMembers) return;
    const keys = included.map((m) => m.key).filter((k) => k !== from);
    const index = keys.indexOf(to);
    if (index < 0) return;
    keys.splice(index, 0, from);
    const map = new Map(included.map((m) => [m.key, m.ref]));
    patch({
      memberOrder: mergeMemberOrder(
        advanced.memberOrder,
        keys.map((k) => map.get(k)).filter((m): m is MemberRef => Boolean(m)),
        filteredKeys,
      ),
    });
  };

  const hasOverrides = Boolean(
    advanced.extraMembers?.length || advanced.excludedMembers?.length || advanced.memberOrder?.length,
  );
  const regions = meta?.regions ?? [];

  return (
    <div className="border-t shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="grid gap-0 md:grid-cols-3">
        <div className="p-3">
          <div className={titleClass}>导入源</div>
          <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto pr-1">
            {sources.length === 0 ? (
              <div className="text-12 text-fg-3">暂无可匹配的导入源</div>
            ) : (
              sources.map((source, index) => (
                <label key={source.id} className="flex min-w-0 items-center gap-2 text-12 text-fg-3">
                  <input
                    type="checkbox"
                    checked={(advanced.sourceIds ?? []).includes(source.id)}
                    onChange={(e) => {
                      const rest = (advanced.sourceIds ?? []).filter((id) => id !== source.id);
                      patch({ sourceIds: e.target.checked ? [...rest, source.id] : rest });
                    }}
                    className="h-3 w-3 accent-accent"
                  />
                  <span className="truncate">
                    {sourceDisplayLabel(source.type, source.tag, index + 1, sources.length)}
                  </span>
                </label>
              ))
            )}
          </div>
          <div className="mt-1 text-12 text-fg-3">不选择表示匹配所有导入源</div>
        </div>
        <div className="relative p-3 before:absolute before:top-3 before:bottom-3 before:left-0 before:w-px before:bg-inset/40 max-md:before:hidden">
          <div className={titleClass}>地区</div>
          <ChoiceGroup label="地区筛选" className="gap-1.5">
            {regions.map((region) => {
              const active = (advanced.regions ?? []).includes(region.id);
              return (
                <ChoiceChip
                  key={region.id}
                  label={`${region.emoji} ${region.label}`}
                  selected={active}
                  onClick={() => {
                    const rest = (advanced.regions ?? []).filter((id) => id !== region.id);
                    patch({ regions: active ? rest : [...rest, region.id] });
                  }}
                  className={cn(
                    'min-h-0 rounded-xs px-2 py-1 text-12',
                    active &&
                      'bg-accent/20 text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_40%,transparent)]',
                  )}
                />
              );
            })}
          </ChoiceGroup>
          <div className="mt-1 text-12 text-fg-3">不选择表示匹配所有地区</div>
        </div>
        <div className="relative flex flex-col gap-3 p-3 before:absolute before:top-3 before:bottom-3 before:left-0 before:w-px before:bg-inset/40 max-md:before:hidden">
          {(['includeRegex', 'excludeRegex'] as const).map((key) => (
            <div key={key} className="grid gap-2">
              <span className="text-12 font-medium text-fg-3">
                {key === 'includeRegex' ? '包含正则（可选）' : '排除正则（可选）'}
              </span>
              <Input
                value={advanced[key] ?? ''}
                onChange={(e) => patch({ [key]: e.target.value }, false)}
                placeholder={key === 'includeRegex' ? '例如: IEPL|专线|家宽' : '例如: 测试|过期'}
                aria-label={key === 'includeRegex' ? '包含正则' : '排除正则'}
              />
              {regexError(advanced[key]) && <span className="text-12 text-rose">{regexError(advanced[key])}</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="mx-3 h-px bg-inset/40" />
      <div className="p-3">
        <MemberHeader
          title="已启用成员"
          disabled={!canEditMembers}
          nodeCount={included.filter(isNode).length}
          groupCount={included.filter(isGroup).length}
          nodeAction="移除全部节点"
          groupAction="移除全部代理组"
          onNodes={() => setMembers(included.filter(isNode), [])}
          onGroups={() => setMembers(included.filter(isGroup), [])}
          extra={
            <Button
              variant="ghost"
              size="sm"
              className="text-fg-3 hover:text-fg [&_svg]:size-3"
              disabled={!hasOverrides}
              onClick={() => patch({ extraMembers: [], excludedMembers: [], memberOrder: [] })}
            >
              <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
              恢复默认
            </Button>
          }
        />
        {included.length === 0 ? (
          <div className="rounded-pill bg-inset/50 px-3 py-3 text-12 text-fg-3 ring-1 ring-inset ring-line-subtle">
            暂无已启用成员
          </div>
        ) : (
          <ul className="flex max-h-52 flex-col gap-1 overflow-y-auto pr-1">
            {included.map((member) => (
              <li
                key={member.key}
                draggable={canEditMembers}
                onDragStart={(e) => {
                  setDragging(member.key);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', member.key);
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => dragging && dragging !== member.key && e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging && dragging !== member.key) reorder(dragging, member.key);
                  setDragging(null);
                }}
                className={cn(
                  'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-pill bg-inset/50 px-2 py-1.5 text-12 ring-1 ring-inset ring-line-subtle',
                  dragging === member.key && 'opacity-50',
                )}
              >
                <span className="flex h-5 w-4 cursor-grab items-center justify-center" title="拖动排序">
                  <DragHandle />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-fg" title={member.label}>
                    {member.label}
                  </div>
                  <div className="text-12 text-fg-3">{member.kind}</div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canEditMembers}
                  className="text-fg-3 hover:text-rose [&_svg]:size-3.5"
                  title="排除"
                  aria-label={`排除 ${member.label}`}
                  onClick={() => setMembers([member], [])}
                >
                  <HugeiconsIcon aria-hidden="true" icon={X} />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3">
          <MemberHeader
            title="未启用成员"
            disabled={!canEditMembers}
            nodeCount={excluded.filter(isNode).length}
            groupCount={excluded.filter((m) => isGroup(m) && !blockedGroups.has(m.label)).length}
            nodeAction="添加全部节点"
            groupAction="添加全部代理组"
            onNodes={() => setMembers([], excluded.filter(isNode))}
            onGroups={() => setMembers([], excluded.filter(isGroup))}
          />
          {excluded.length === 0 ? (
            <div className="text-12 text-fg-3">暂无未启用成员</div>
          ) : (
            <div className="flex max-h-52 flex-wrap gap-1.5 overflow-y-auto pr-1">
              {excluded.map((member) => (
                <Button
                  key={member.key}
                  variant="outline"
                  size="sm"
                  className="max-w-full rounded-xs py-1 text-fg-3 hover:bg-teal/10 hover:text-teal hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_30%,transparent)] [&_svg]:size-3"
                  disabled={!canEditMembers || (isGroup(member) && blockedGroups.has(member.label))}
                  title={
                    isGroup(member) && blockedGroups.has(member.label) ? '添加此代理组会形成循环引用' : member.label
                  }
                  onClick={() => setMembers([], [member])}
                >
                  <HugeiconsIcon aria-hidden="true" icon={Plus} />
                  <span className="truncate">{member.label}</span>
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="mx-3 h-px bg-inset/40" />
      <div className="p-3">
        <div className="mb-2 flex min-h-5 items-center gap-2">
          <div className="text-12 font-medium text-fg-3">分流规则</div>
          <Badge variant="outline" className="ml-auto bg-inset/40 text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]">
            {rulesCount} 条
          </Badge>
        </div>
        {rulesCount > 0 ? (
          rulesContent
        ) : (
          <div className="rounded-pill bg-inset/50 px-3 py-3 text-center text-12 text-fg-3 ring-1 ring-inset ring-line-subtle">
            还没有分流规则
          </div>
        )}
      </div>
    </div>
  );
}
