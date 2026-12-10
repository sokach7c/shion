import {
  Activity01Icon as Activity,
  CpuIcon as Cpu,
  GlobeIcon as Globe,
  TerminalIcon as Terminal,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { listToolsApi, type ToolDefinition } from '@/apis/tools';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { ToolWorkspace } from '@/pages/clients/detail/operations/tool-workspace';
import type { Client } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

const categoryIcons: Record<ToolDefinition['category'], IconSvgElement> = {
  network: Globe,
  system: Cpu,
  diagnostics: Activity,
};

const categoryOrder: ToolDefinition['category'][] = ['network', 'diagnostics', 'system'];

export function ClientToolsDialog({ open, onClose, server }: { open: boolean; onClose: () => void; server: Client }) {
  const [selectedId, setSelectedId] = useState<string>('');
  const catalog = useQuery({
    queryKey: queryKeys.tools,
    queryFn: ({ signal }) => listToolsApi(signal),
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const items = catalog.data?.items ?? [];
  const activeTool = items.find((item) => item.id === selectedId) ?? items[0] ?? null;

  // Group tools by category in a stable order.
  const grouped = categoryOrder
    .map((cat) => {
      const list = items.filter((item) => item.category === cat);
      return list.length > 0 ? { category: cat, label: list[0].category_label, items: list } : null;
    })
    .filter((group): group is NonNullable<typeof group> => group !== null);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="实用工具"
      description={`向 ${server.name} 受控下发经过 SHA-256 校验的运维 Shell 脚本，支持实时查看执行输出与历史记录。`}
      width={880}
      bodyClassName="flex min-h-[460px] max-h-[68vh] flex-col overflow-hidden border-t border-line-subtle px-0 sm:flex-row"
    >
      {catalog.isPending ? (
        <div className="flex flex-1 items-center justify-center p-8 text-13 text-fg-3">正在加载工具目录…</div>
      ) : catalog.isError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
          <Notice tone="error" title="无法加载实用工具目录">
            {errorMessage(catalog.error, '加载失败')}
          </Notice>
          <Button size="xs" variant="outline" onClick={() => void catalog.refetch()}>
            重试
          </Button>
        </div>
      ) : !activeTool ? (
        <div className="flex flex-1 items-center justify-center p-8">
          <EmptyState title="暂无可用工具" description="主控未注册任何实用工具脚本。" />
        </div>
      ) : (
        <>
          <nav
            aria-label="实用工具列表"
            className="flex shrink-0 flex-row gap-3 overflow-x-auto border-b border-line-subtle bg-inset/40 p-3 sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {grouped.map((group) => {
              const Icon = categoryIcons[group.category] ?? Terminal;
              return (
                <div key={group.category} className="flex shrink-0 flex-col gap-1 sm:shrink">
                  <div className="flex items-center gap-1.5 px-2 py-1 text-11 font-medium text-fg-3">
                    <HugeiconsIcon icon={Icon} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>{group.label}</span>
                  </div>
                  <div className="flex flex-row gap-1 sm:flex-col">
                    {group.items.map((tool) => {
                      const active = tool.id === activeTool.id;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => setSelectedId(tool.id)}
                          aria-current={active ? 'true' : undefined}
                          className={cn(
                            'flex flex-col items-start rounded-control px-2.5 py-2 text-left transition-colors outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]',
                            active
                              ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)]'
                              : 'text-fg-2 hover:bg-hover hover:text-fg',
                          )}
                        >
                          <span className="text-13 font-medium whitespace-nowrap sm:whitespace-normal">
                            {tool.name}
                          </span>
                          <span className="mt-0.5 hidden text-11 text-fg-3 sm:line-clamp-1">{tool.description}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-5">
            <ToolWorkspace key={`${server.id}:${activeTool.id}`} server={server} tool={activeTool} />
          </div>
        </>
      )}
    </Dialog>
  );
}
