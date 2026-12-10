import {
  GripVerticalIcon as GripVertical,
  ListOrderedIcon as ListOrdered,
  ListTreeIcon as ListTree,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { editorRulesApi, type RuleEntry } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Badge } from '@/components/ui/badge';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { Switch } from '@/components/ui/switch';
import { SectionHeader, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import { ManualRules } from '@/pages/clash/editor/rules/manual-rules';
import { RulesLibrary } from '@/pages/clash/editor/rules/rules-library';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';

export function RoutingRules() {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center gap-2">
        <p className="text-12 text-fg-3">自定义分流规则</p>
      </div>
      <div className="overflow-hidden rounded-control bg-raised ring-1 ring-inset ring-line-subtle">
        <div className="p-2">
          <RulesLibrary />
        </div>
        <div className="border-t shadow-[inset_0_0_0_1px_var(--line)]" />
        <div className="p-2">
          <ManualRules />
        </div>
      </div>
    </div>
  );
}

const EMPTY_ORDER: string[] = [];

/** 生成后的规则列表（后端按当前草稿计算） */
export function useRuleEntries() {
  const revision = useEditorStore((s) => s.revision);
  const [debounced, setDebounced] = useState(revision);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(revision), 400);
    return () => window.clearTimeout(timer);
  }, [revision]);
  return useQuery({
    queryKey: queryKeys.clash.editorRules(debounced),
    queryFn: ({ signal }) => editorRulesApi(useEditorStore.getState().config, signal),
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
  });
}

function displayDetail(entry: RuleEntry) {
  let detail = entry.text;
  if (entry.noResolve && detail.endsWith(',no-resolve')) detail = detail.slice(0, -',no-resolve'.length);
  const target = `,${entry.target.trim()}`;
  if (entry.target.trim() && detail.endsWith(target)) detail = detail.slice(0, -target.length);
  return detail || entry.text;
}

function EntryRow({ entry, order, lockedHint }: { entry: RuleEntry; order: number; lockedHint?: string }) {
  const target = entry.target.trim() || '目标分流组不可用';
  const showSource = entry.sourceLabel.trim() !== entry.target.trim() && entry.sourceLabel.trim() !== '系统规则';
  return (
    <div className="flex min-w-0 items-start gap-1.5 bg-inset/40 py-1.5 pr-3 pl-1.5 in-data-dragging:bg-raised">
      {lockedHint ? (
        <span title={lockedHint} className="flex h-6 w-5 shrink-0 items-center justify-center text-fg-4 opacity-40">
          <HugeiconsIcon icon={GripVertical} className="size-3.5" aria-hidden />
          <span className="sr-only">{lockedHint}</span>
        </span>
      ) : (
        <DragHandle className="h-6" />
      )}
      <div className="w-5 shrink-0 pt-1 text-right text-12 text-fg-3 tabular-nums">{order}</div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pl-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="max-w-full min-w-0 text-12 leading-5 font-medium break-words text-fg">{entry.summary}</span>
          {showSource && (
            <Badge
              variant="outline"
              className="max-w-full shrink-0 bg-inset/40 whitespace-nowrap text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]"
            >
              {entry.sourceLabel}
            </Badge>
          )}
          <Badge
            variant="outline"
            className="max-w-full shrink-0 bg-accent/10 whitespace-nowrap text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_30%,transparent)]"
          >
            {target}
          </Badge>
          {entry.noResolve && (
            <Badge
              variant="outline"
              className="shrink-0 bg-amber/10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)]"
            >
              no-resolve
            </Badge>
          )}
        </div>
        <div className="font-mono text-12 break-all text-fg-3" title={entry.text}>
          {displayDetail(entry)}
        </div>
      </div>
    </div>
  );
}

export function RulesManagementSection({ isExpanded, onToggle }: { isExpanded: boolean; onToggle: () => void }) {
  const rules = useRuleEntries();
  const ruleOrder = useEditorStore((s) => s.config.ruleOrder) ?? EMPTY_ORDER;
  const patchConfig = useEditorStore((s) => s.patchConfig);
  // 拖放后先按本地顺序显示，等后端按新草稿重新生成规则后再以返回结果为准，避免列表回弹
  const [pendingOrder, setPendingOrder] = useState<{ at: number; keys: string[] } | null>(null);
  const fetched = (rules.data?.entries ?? []).filter((e) => e.enabled);
  const pending = pendingOrder?.at === rules.dataUpdatedAt ? pendingOrder : null;
  const byKey = new Map(fetched.map((e) => [e.key, e]));
  const entries = pending
    ? pending.keys.flatMap((key) => {
        const entry = byKey.get(key);
        return entry ? [entry] : [];
      })
    : fetched;
  const match = rules.data?.match;
  const allMode = ruleOrder.some((key) => !key.startsWith('custom:'));
  const editableKeys = entries.filter((e) => e.editable).map((e) => e.key);
  const allKeys = entries.map((e) => e.key);
  const movable = allMode ? allKeys : editableKeys;

  const movableSet = new Set(movable);
  // 拖拽只在可调规则之间换位，结果按可调规则的新相对顺序写回
  const reorder = (next: { id: string }[]) => {
    const keys = next.map((item) => item.id).filter((key) => key !== match?.key);
    setPendingOrder({ at: rules.dataUpdatedAt, keys });
    patchConfig({ ruleOrder: keys.filter((key) => movableSet.has(key)) });
  };
  const canSort = movable.length > 1;
  const lockedHint = (entry: RuleEntry) =>
    entry === match
      ? 'MATCH 固定在最后'
      : !movableSet.has(entry.key)
        ? '开启「调整所有规则顺序」后可拖动'
        : !canSort
          ? '至少需要两条可调规则才能排序'
          : undefined;

  const toggleAll = async (checked: boolean) => {
    if (!checked) return patchConfig({ ruleOrder: editableKeys });
    const ok = await confirmDialog({
      title: '开启“调整所有规则顺序”？',
      description: (
        <span className="block pt-2">
          <span className="block rounded-control bg-amber/10 px-3 py-2.5 text-12 leading-5 text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_22%,transparent)]">
            <span className="font-medium text-amber">警告：</span>
            开启后，你可以移动任意规则到任意位置，这会改变分流优先级与命中结果。
          </span>
          <span className="mt-3 block leading-6 text-fg-3">如果你不知道调整规则顺序的影响，请不要动它。</span>
        </span>
      ),
      cancelText: '保持默认',
      confirmText: '继续开启',
      variant: 'warning',
    });
    if (ok) patchConfig({ ruleOrder: allKeys });
  };

  const list = match ? [...entries, match] : entries;
  return (
    <div>
      <SectionHeader
        icon={ListOrdered}
        title="规则管理"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={
          <Tag tint="teal">
            可调 {movable.length} / 全部 {list.length}
          </Tag>
        }
      />
      {isExpanded && (
        <div className={sectionBody('flex flex-col gap-2')}>
          <div className="rounded-control bg-raised px-3 py-2 ring-1 ring-inset ring-line-subtle">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-[1_1_13rem] text-12 leading-5 text-fg-3">
                {allMode
                  ? '已开启全规则排序：拖动手柄可移动任意规则，但 MATCH 固定最后。'
                  : editableKeys.length > 0
                    ? '默认只能拖动调整自定义规则顺序；开启右侧开关可调整全部规则。'
                    : '当前没有自定义规则；开启右侧开关后可拖动调整全部规则顺序。'}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <span className="text-12 whitespace-nowrap text-fg-3">调整所有规则顺序</span>
                <Switch
                  aria-label="调整所有规则顺序"
                  checked={allMode}
                  onChange={(v) => void toggleAll(v)}
                  disabled={entries.length <= 1}
                />
              </div>
            </div>
          </div>
          {rules.error && <p className="text-12 text-rose">{rules.error.message}</p>}
          <div className="max-h-[460px] overflow-x-hidden overflow-y-auto rounded-control bg-overlay pr-1 shadow-[inset_0_0_0_1px_var(--line)]">
            {list.length === 0 &&
              (rules.isPending ? (
                <LoadingBlock label="正在生成规则…" className="min-h-24" />
              ) : (
                <EmptyState framed={false} size="sm" icon={ListTree} description="暂无规则" />
              ))}
            {list.length > 0 && (
              <SortableList
                label="规则顺序"
                items={list.map((entry) => ({ id: entry.key, entry }))}
                getLabel={(item) => item.entry.summary}
                canDrag={(item) => !lockedHint(item.entry)}
                disabled={!canSort}
                onReorder={reorder}
                className="divide-y divide-line"
              >
                {({ entry }, index) => <EntryRow entry={entry} order={index + 1} lockedHint={lockedHint(entry)} />}
              </SortableList>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
