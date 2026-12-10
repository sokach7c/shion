import { ListIcon as List, RotateCcwIcon as RotateCcw, Search01Icon as Search } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { DeletedNode } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { SwitchField } from '@/components/form/option-fields';
import { Badge } from '@/components/ui/badge';
import { Button, IconButton } from '@/components/ui/button';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SortableList } from '@/components/ui/sortable-list';
import { cn } from '@/lib/utils';
import { SectionHeader, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import { AutoProcessingForm } from '@/pages/clash/editor/nodes/auto-processing-dialog';
import { BulkEditDialog } from '@/pages/clash/editor/nodes/bulk-edit-dialog';
import { NodeRow } from '@/pages/clash/editor/nodes/node-row';
import { restoreDeletedNode } from '@/pages/clash/editor/state/draft-actions';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { confirmDialog } from '@/stores/confirmation';

const LISTENER_WARNING_KEY = 'shion:clash:listener-port-warning-accepted';
const EMPTY_DELETED_NODES: DeletedNode[] = [];

// ---- 批量编辑 ----

// ---- 自动处理 ----

// ---- 节点列表 ----

export function NodeManagementSection({ isExpanded, onToggle }: { isExpanded: boolean; onToggle: () => void }) {
  const nodes = useEditorStore((s) => s.nodes);
  const deleted = useEditorStore((s) => s.config.deletedNodes) ?? EMPTY_DELETED_NODES;
  const filter = useEditorStore((s) => s.config.nodeNameFilter);
  const hasPorts = useEditorStore((s) => Object.keys(s.config.listenerPorts ?? {}).length > 0);
  const update = useEditorStore((s) => s.update);
  const [keyword, setKeyword] = useState('');
  const [listenerOn, setListenerOn] = useState<boolean | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const listenerVisible = listenerOn ?? hasPorts;
  const activeFilters = filter?.enabled
    ? (filter.includeEnabled !== false && filter.includeRegexes?.length ? 1 : 0) +
      (filter.excludeEnabled !== false && filter.excludeRegexes.length ? 1 : 0)
    : 0;

  const query = keyword.trim().toLowerCase();
  const visible = query ? nodes.filter((n) => n.name.toLowerCase().includes(query)) : nodes;
  const visibleDeleted = query
    ? deleted.filter((d) => d.name.toLowerCase().includes(query) || d.originName.toLowerCase().includes(query))
    : deleted;

  const toggleListener = async (next: boolean) => {
    if (!next) return setListenerOn(false);
    let accepted = false;
    try {
      accepted = localStorage.getItem(LISTENER_WARNING_KEY) === '1';
    } catch {
      accepted = false;
    }
    if (!accepted) {
      const ok = await confirmDialog({
        title: '确认开启「监听端口」？',
        description: (
          <span className="block pt-2">
            <span className="block rounded-card bg-amber/10 px-3 py-2 leading-6 text-amber/90 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_20%,transparent)]">
              警告：请确保你的设备处于受信任网络；如果你的监听端口暴露在公网，任何人都可以使用你的节点。
            </span>
            <span className="mt-3 block leading-6 text-fg-3">如果你不清楚安全风险及规避方法，请不要开启。</span>
          </span>
        ),
        confirmText: '我已了解，开启',
        variant: 'warning',
      });
      if (!ok) return;
      try {
        localStorage.setItem(LISTENER_WARNING_KEY, '1');
      } catch {
        // 无法持久化时下次再提醒
      }
    }
    setListenerOn(true);
  };

  return (
    <div>
      <SectionHeader
        icon={List}
        title="节点管理"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={
          <div className="ml-auto flex items-center gap-2">
            {nodes.length > 0 ? <Tag tint="teal">{nodes.length} 个节点</Tag> : <Tag>无节点</Tag>}
            {deleted.length > 0 && <Tag tint="rose">{deleted.length} 已删除</Tag>}
          </div>
        }
      />
      {isExpanded && (
        <div className={sectionBody()}>
          <div className="flex flex-col gap-2 pr-2 pb-2 sm:flex-row sm:items-center">
            <div className="relative w-full sm:min-w-0 sm:flex-1">
              <HugeiconsIcon
                aria-hidden="true"
                icon={Search}
                className="absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-fg-3"
              />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索节点..."
                aria-label="搜索节点"
                disabled={nodes.length === 0 && deleted.length === 0}
                className="pl-7"
              />
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="shrink-0" title="为节点配置 socks5/http 协议的本地监听端口">
                <SwitchField
                  label="监听端口"
                  checked={listenerVisible}
                  onCheckedChange={(v) => void toggleListener(v)}
                  disabled={nodes.length === 0 && !hasPorts}
                  density="compact"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setBulkOpen(true)}
                disabled={nodes.length === 0}
                className="shrink-0"
              >
                批量编辑
              </Button>
              <Button variant="outline" size="sm" onClick={() => setAutoOpen(true)} className="shrink-0">
                自动处理
                {activeFilters > 0 && (
                  <Badge
                    variant="outline"
                    className="min-w-4 bg-accent/10 leading-none text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_40%,transparent)]"
                  >
                    {activeFilters}
                  </Badge>
                )}
              </Button>
            </div>
          </div>

          {nodes.length === 0 && deleted.length === 0 ? (
            <div className="py-4 text-center text-12 text-fg-3">请先在上方导入节点</div>
          ) : query && visible.length === 0 && visibleDeleted.length === 0 ? (
            <div className="py-4 text-center text-12 text-fg-3">未找到匹配节点</div>
          ) : (
            <div className="flex max-h-96 flex-col gap-1 overflow-y-auto pr-1">
              {visible.length > 0 && (
                <SortableList
                  label="节点列表"
                  items={visible.map((node) => ({ id: node.name, node }))}
                  getLabel={(item) => item.node.name}
                  disabled={Boolean(query)}
                  onReorder={(next) => update(() => ({ nodes: next.map((item) => item.node) }))}
                  className="flex flex-col gap-1"
                >
                  {({ node }) => <NodeRow node={node} index={nodes.indexOf(node)} listenerVisible={listenerVisible} />}
                </SortableList>
              )}
              {visibleDeleted.length > 0 && (
                <div
                  className={cn(
                    'mt-2 border-t pt-2 shadow-[inset_0_0_0_1px_var(--line)]',
                    visible.length === 0 && 'mt-0 border-t-0 pt-0',
                  )}
                >
                  <div className="mb-1 text-12 text-fg-3">
                    已删除节点（不会生成到配置；点击“恢复”可立即恢复；若缺少来源信息可能需要重新导入）
                  </div>
                  <div className="flex flex-col gap-1">
                    {visibleDeleted.map(({ originName, name }) => (
                      <div
                        key={`deleted:${originName}:${name}`}
                        className="flex items-center gap-2 rounded-xs bg-rose/10 px-2 py-1.5 text-12 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_20%,transparent)]"
                      >
                        <span className="w-4 text-12 text-rose">DEL</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-fg-3 line-through" title={name}>
                            {name}
                          </div>
                          {originName !== name && (
                            <div className="truncate text-12 text-fg-3" title={`源名: ${originName}`}>
                              源名: {originName}
                            </div>
                          )}
                        </div>
                        <Badge
                          variant="outline"
                          className="bg-rose/10 font-medium text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_50%,transparent)]"
                        >
                          已删除
                        </Badge>
                        <IconButton
                          size="bare"
                          label={`恢复节点 ${originName}`}
                          onClick={() => update((d) => restoreDeletedNode(d, originName, name))}
                          className="h-6 w-6 p-1 text-fg-3 hover:text-fg-3 [&_svg]:size-3"
                        >
                          <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
                        </IconButton>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <BulkEditDialog open={bulkOpen} onOpenChange={setBulkOpen} listenerEnabled={listenerVisible} />
          <DialogRoot open={autoOpen} onOpenChange={setAutoOpen}>
            <DialogContent className="max-h-[85dvh] sm:max-w-xl">
              {autoOpen && <AutoProcessingForm onClose={() => setAutoOpen(false)} />}
            </DialogContent>
          </DialogRoot>
        </div>
      )}
    </div>
  );
}
