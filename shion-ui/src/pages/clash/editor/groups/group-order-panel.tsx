import { ChevronDownIcon as ChevronDown, ChevronRightIcon as ChevronRight } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { buildDisplayGroups, stripEmoji } from '@/pages/clash/editor/state/groups';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta, usePreview } from '@/pages/clash/editor/state/use-editor-actions';
import { typeLabels } from '@/pages/clash/editor/visual-graph';

/** 生成配置中 proxy-groups 的顺序：拖拽调整，写入 proxyGroupOrder（预览只读展示） */
export function GroupOrderPanel() {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const patchConfig = useEditorStore((s) => s.patchConfig);
  const preview = usePreview();
  const [open, setOpen] = useState(false);
  // 拖放后先按本地顺序显示，等预览按新草稿重新生成后再以返回结果为准，避免列表回弹
  const [pending, setPending] = useState<{ at: number; ids: string[] } | null>(null);

  const fetched = buildDisplayGroups(
    (preview.data?.groups ?? []).filter((g) => !g.hidden).map((g) => g.name),
    config,
    meta,
  );
  const current = pending?.at === preview.dataUpdatedAt ? pending : null;
  const groups = current
    ? current.ids.flatMap((id) => {
        const group = fetched.find((g) => g.id === id);
        return group ? [group] : [];
      })
    : fetched;
  const customized = (config.proxyGroupOrder?.length ?? 0) > 0;

  return (
    <div className="overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="flex items-center gap-2 bg-inset/40 px-2 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xs text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          {open ? (
            <HugeiconsIcon aria-hidden="true" icon={ChevronDown} className="h-3.5 w-3.5 text-fg-3" />
          ) : (
            <HugeiconsIcon aria-hidden="true" icon={ChevronRight} className="h-3.5 w-3.5 text-fg-3" />
          )}
          <span className="text-12 font-medium text-fg">分组顺序</span>
          <span className="truncate text-12 text-fg-3">拖动调整生成配置中代理组的排列</span>
        </button>
        {customized && (
          <button
            type="button"
            onClick={() => {
              setPending(null);
              patchConfig({ proxyGroupOrder: [] });
            }}
            className="shrink-0 rounded-xs text-12 text-fg-3 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            恢复默认
          </button>
        )}
        <Badge variant="secondary">{groups.length}</Badge>
      </div>
      {open && (
        <div className="max-h-[420px] overflow-y-auto p-2">
          {groups.length === 0 ? (
            <div className="py-3 text-center text-12 text-fg-3">
              {preview.isPending ? '正在生成代理组…' : preview.error ? preview.error.message : '暂无代理组'}
            </div>
          ) : (
            <SortableList
              label="代理组顺序"
              items={groups}
              getLabel={(group) => stripEmoji(group.name)}
              disabled={groups.length <= 1}
              onReorder={(next) => {
                const ids = next.map((g) => g.id);
                setPending({ at: preview.dataUpdatedAt, ids });
                patchConfig({ proxyGroupOrder: ids });
              }}
              className="flex flex-col gap-1"
            >
              {(group, index) => (
                <div className="flex items-center gap-2 rounded-pill bg-inset/40 py-1 pr-2 pl-1 text-12 ring-1 ring-inset ring-line-subtle in-data-dragging:bg-raised in-data-dragging:ring-line">
                  <DragHandle className="h-6" />
                  <span className="w-5 shrink-0 text-center font-mono text-11 text-fg-3 tabular-nums">{index + 1}</span>
                  <span className="text-13">{group.emoji}</span>
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{stripEmoji(group.name)}</span>
                  <span className="shrink-0 text-fg-3">{typeLabels[group.groupType] ?? group.groupType}</span>
                </div>
              )}
            </SortableList>
          )}
        </div>
      )}
    </div>
  );
}
