import {
  CheckIcon as Check,
  ChevronRightIcon as ChevronRight,
  PencilIcon as Pencil,
  SlidersHorizontalIcon as SlidersHorizontal,
  TrashIcon as Trash2,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import type { GroupType, LoadBalanceStrategy, ProxyModule, TargetRef } from '@/apis/clash';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { AdvancedPanel } from '@/pages/clash/editor/groups/advanced-panel';
import type { GroupSettingsValue } from '@/pages/clash/editor/groups/group-common';
import { GroupSettingsDialog, GroupSummary, NameEditor } from '@/pages/clash/editor/groups/group-common';
import { GroupRulesPanel, useGroupRuleCount } from '@/pages/clash/editor/groups/group-rules-panel';
import type { NameDraft } from '@/pages/clash/editor/state/groups';
import { findListener, groupTypeLabel } from '@/pages/clash/editor/state/groups';
import { useEditorStore } from '@/pages/clash/editor/state/store';

export type GroupCardProps = {
  target: TargetRef;
  module?: ProxyModule;
  name: string;
  description: string;
  canRename: boolean;
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  groupType: GroupType;
  defaultType: GroupType;
  strategy?: LoadBalanceStrategy;
  testUrl?: string;
  nodeCount: number;
  initialDraft: () => { name: NameDraft; description?: string };
  onRename: (draft: NameDraft, description?: string) => boolean;
  onSaveSettings: (value: GroupSettingsValue) => void;
  onDelete: () => void;
  hint?: ReactNode;
  withDescription?: boolean;
};

export function GroupCard(props: GroupCardProps) {
  const { target, module, name, description, canRename, enabled, groupType, defaultType, strategy, nodeCount } = props;
  const advancedMode = useEditorStore((s) => s.config.proxyGroupAdvancedModeEnabled === true);
  const listener = useEditorStore((s) => findListener(s.config.groupListeners, target));
  const rulesCount = useGroupRuleCount(target, module);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<{ name: NameDraft; description?: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const hasContent = rulesCount > 0 || advancedMode || Boolean(module?.rules.length);
  const rulesContent = <GroupRulesPanel target={target} module={module} />;
  const commit = () => {
    if (editing && props.onRename(editing.name, editing.description)) setEditing(null);
  };
  const settingsActive = groupType !== defaultType || Boolean(listener);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-control bg-raised ring-1 ring-inset ring-line-subtle transition-shadow duration-200 hover:ring-line',
        expanded && 'ring-line',
      )}
    >
      <div
        className={cn(
          'relative grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 px-2 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]',
          hasContent && !editing && 'cursor-pointer',
        )}
      >
        {hasContent && !editing && (
          <button
            type="button"
            className="absolute inset-0 z-0 cursor-pointer transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset focus-visible:outline-none"
            aria-label={expanded ? `收起 ${name}` : `展开 ${name}`}
            aria-expanded={expanded}
            title={expanded ? '收起' : '展开'}
            onClick={() => setExpanded((v) => !v)}
          />
        )}
        {!editing &&
          (hasContent ? (
            <HugeiconsIcon
              icon={ChevronRight}
              className={cn(
                'pointer-events-none relative z-10 size-4 shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none',
                expanded && 'rotate-90',
              )}
              aria-hidden
            />
          ) : (
            <span className="h-4 w-4 shrink-0" />
          ))}
        <div
          className={cn(
            'min-w-0',
            editing && 'col-span-3',
            hasContent && !editing && 'pointer-events-none relative z-10',
          )}
        >
          {editing ? (
            <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1">
              <div
                className={cn(
                  'min-w-0',
                  props.withDescription ? 'grid grid-cols-[minmax(5.75rem,1fr)_minmax(0,1.42fr)] gap-1' : 'flex-1',
                )}
              >
                <NameEditor
                  value={editing.name}
                  onChange={(next) => setEditing({ ...editing, name: next })}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commit();
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
                {props.withDescription && (
                  <Input
                    value={editing.description ?? ''}
                    placeholder="描述文本（默认: 自定义代理组）"
                    aria-label="描述文本"
                    className="min-w-0"
                    onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commit();
                      if (e.key === 'Escape') setEditing(null);
                    }}
                  />
                )}
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={commit}
                className="[&_svg]:size-3.5"
                title="保存"
                aria-label="保存"
              >
                <HugeiconsIcon aria-hidden="true" icon={Check} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setEditing(null)}
                className="[&_svg]:size-3.5"
                title="取消"
                aria-label="取消"
              >
                <HugeiconsIcon aria-hidden="true" icon={X} />
              </Button>
            </div>
          ) : (
            <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <div className="flex max-w-full min-w-0 items-center gap-2">
                <span className="min-w-0 text-13 font-medium break-words text-fg">{name}</span>
                <div className="flex shrink-0 items-center gap-1">
                  {canRename && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="pointer-events-auto [&_svg]:size-3.5"
                      title="改名"
                      aria-label={`重命名 ${name}`}
                      onClick={() => setEditing(props.initialDraft())}
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Pencil} />
                    </Button>
                  )}
                  {props.hint}
                </div>
              </div>
              <GroupSummary
                className="pg-summary flex max-w-full shrink-0"
                disabled={!enabled}
                items={[
                  { label: description, tone: 'accent' },
                  { label: `${rulesCount} 规则`, tone: 'success' },
                  { label: `${nodeCount} 节点`, tone: 'muted' },
                ]}
              />
            </div>
          )}
        </div>
        {!editing && (
          <div className="pointer-events-none relative z-10 col-start-2 flex shrink-0 items-center justify-end gap-2 sm:col-start-auto">
            <Switch
              aria-label={`启用 ${name} 分流组`}
              checked={enabled}
              onChange={props.onToggleEnabled}
              className="pointer-events-auto"
            />
            <Button
              variant="ghost"
              size="sm"
              className="pointer-events-auto relative shrink-0 text-fg-3 hover:text-accent-text [&_svg]:size-3.5"
              title={`高级设置（类型：${groupTypeLabel(groupType, strategy)}）`}
              aria-label={`打开 ${name} 高级设置`}
              onClick={() => setSettingsOpen(true)}
            >
              <HugeiconsIcon aria-hidden="true" icon={SlidersHorizontal} />
              {settingsActive && (
                <span aria-hidden className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="pointer-events-auto shrink-0 text-fg-3 hover:text-rose [&_svg]:size-3.5"
              title="删除"
              aria-label={`删除 ${name}`}
              onClick={props.onDelete}
            >
              <HugeiconsIcon aria-hidden="true" icon={Trash2} />
            </Button>
          </div>
        )}
      </div>
      {expanded && (
        <div className="rise-in motion-reduce:animate-none">
          {advancedMode ? (
            <AdvancedPanel target={target} groupName={name} rulesCount={rulesCount} rulesContent={rulesContent} />
          ) : (
            <div className="border-t border-line-subtle p-2">{rulesContent}</div>
          )}
        </div>
      )}
      <GroupSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        name={name}
        target={target}
        initial={{ groupType, strategy, testUrl: props.testUrl }}
        onSave={props.onSaveSettings}
      />
    </div>
  );
}
