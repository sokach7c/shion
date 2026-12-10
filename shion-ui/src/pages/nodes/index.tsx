import { GlobalIcon as Global, PlusIcon as Plus, TrashIcon as Trash2 } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMemo, useRef, useState } from 'react';
import { Monogram } from '@/components/display/monogram';
import { Notice } from '@/components/feedback/notice';
import { useDataView } from '@/components/table/hooks/use-data-view';
import { useRowSelection } from '@/components/table/hooks/use-row-selection';
import { useTableHotkeys } from '@/components/table/hooks/use-table-hotkeys';
import { DataViewToolbar, ManagementTable } from '@/components/table/management-table';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { PageContainer } from '@/layout/components/page-container';
import { ImportDialog } from '@/pages/nodes/import-dialog';
import { InboundDialog } from '@/pages/nodes/node-panel';
import { type NodeActions, type NodeRow, NodeRowActions, nodeColumns } from '@/pages/nodes/nodes-table';
import { duplicateIds, type ExternalNode, typeLabel } from '@/services/nodes/model';
import { nodeActions, useExternalNodes } from '@/services/nodes/queries';
import { confirmDialog } from '@/stores/confirmation';
import { hueOf } from '@/utils/avatar';
import { errorMessage } from '@/utils/errors';

function InboundTable({
  rows,
  loading,
  error,
  onRetry,
  activeSheet,
  onOpen,
  actions,
  hotkeys,
}: {
  rows: NodeRow[];
  loading: boolean;
  error: string;
  onRetry: () => void;
  activeSheet: string | null;
  onOpen: (row: NodeRow) => void;
  actions: NodeActions;
  hotkeys: boolean;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const view = useDataView({
    rows,
    columns: nodeColumns(rows),
    storageKey: 'shion.nodes.columns.v3.external',
    defaultGroup: 'group',
    searchText: (row) => `${row.name} ${row.group} ${row.server} ${row.port} ${typeLabel(row.type)}`,
    defaultSort: { key: 'updated_at', dir: 'desc' },
  });
  const selection = useRowSelection(view.flat.map((row) => row.id));
  const selected = view.flat.filter((row) => selection.isSelected(row.id));
  const includesSynced = selected.some((row) => row.node.subscription_id);
  useTableHotkeys({
    selection,
    rows: view.flat,
    rowId: (row) => row.id,
    activeId,
    setActiveId,
    onOpen,
    searchRef,
    enabled: hotkeys,
  });
  return (
    <>
      {error && rows.length > 0 && (
        <Notice
          tone="error"
          className="mx-6 my-3"
          action={
            <Button size="xs" variant="outline" onClick={onRetry}>
              重试
            </Button>
          }
        >
          外部入站刷新失败：{error}
        </Notice>
      )}
      <DataViewToolbar
        view={view}
        searchRef={searchRef}
        searchLabel="搜索外部入站"
        searchPlaceholder="搜索名称、分组、地址或协议…"
      >
        {selection.active && (
          <Button
            variant="outline"
            size="xs"
            disabled={includesSynced}
            title={includesSynced ? '订阅同步的入站不可删除' : undefined}
            onClick={() => actions.onDelete(selected.map((row) => row.node))}
          >
            <HugeiconsIcon aria-hidden="true" icon={Trash2} />
            删除所选（{selection.count}）
          </Button>
        )}
      </DataViewToolbar>
      <ManagementTable
        view={view}
        label="外部入站"
        selection={selection}
        rowId={(row) => row.id}
        rowLabel={(row) => row.name}
        rowMark={(row) => (
          <Monogram
            label={typeLabel(row.type)}
            initials={typeLabel(row.type).slice(0, 2)}
            hue={hueOf(row.type)}
            size={20}
          />
        )}
        state={
          loading && !rows.length
            ? { kind: 'loading' }
            : error && !rows.length
              ? { kind: 'error', message: error, onRetry }
              : { kind: 'ready' }
        }
        empty={{
          icon: Global,
          title: '还没有外部入站',
          description: '从订阅或分享链接导入外部入站后，会显示在这里。',
        }}
        sourceCount={rows.length}
        onClearNarrowing={view.clearNarrowing}
        activeId={activeSheet ?? activeId}
        onActivate={setActiveId}
        onOpen={onOpen}
        actions={(row) => <NodeRowActions row={row} actions={actions} />}
        summary={
          <>
            <span className="text-fg">{view.rows.length}</span> 个外部入站
          </>
        }
      />
    </>
  );
}

export default function NodesPage() {
  useDocumentTitle('外部入站');
  const { query: external, nodes } = useExternalNodes(30_000);
  const [importing, setImporting] = useState(false);
  // 关闭后保留内容直到下次打开，弹窗淡出时不闪空；session 让每次打开都从保存的配置重新开始。
  const [sheet, setSheet] = useState<{ row: NodeRow; open: boolean; session: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const externalRows = useMemo<NodeRow[]>(() => {
    const duplicates = duplicateIds(nodes);
    return nodes.map<NodeRow>((node) => ({
      id: node.id,
      node,
      duplicate: duplicates.has(node.id),
      name: String(node.config.name ?? ''),
      group: node.source,
      type: String(node.config.type ?? ''),
      server: String(node.config.server ?? ''),
      port: Number(node.config.port ?? 0),
    }));
  }, [nodes]);
  const openRow = (row: NodeRow) => setSheet((current) => ({ row, open: true, session: (current?.session ?? 0) + 1 }));
  const closeSheet = () => setSheet((current) => current && { ...current, open: false });
  async function remove(list: ExternalNode[]) {
    if (
      !(await confirmDialog({
        title: list.length === 1 ? `删除「${list[0].config.name}」？` : `删除 ${list.length} 个外部入站？`,
        description: '将永久移除节点快照，不会修改外部服务器或原订阅。',
        confirmText: '删除',
        variant: 'destructive',
      }))
    )
      return;
    await nodeActions.remove(list.map((node) => node.id));
    if (sheet && list.some((node) => node.id === sheet.row.id)) closeSheet();
    toast.success('外部入站已删除');
  }
  const actions: NodeActions = {
    onOpen: openRow,
    onDelete: (list) => void remove(list).catch((error) => toast.error(errorMessage(error, '删除失败'))),
  };
  return (
    <>
      <PageContainer
        crumbs={[{ label: '代理管理' }, { label: '外部入站' }]}
        title="外部入站"
        description={
          external.isPending || !externalRows.length
            ? '从订阅或分享链接导入、查看和管理外部入站快照。'
            : `${externalRows.length} 个外部入站，${new Set(nodes.map((node) => node.source)).size} 个分组；仅展示保存的节点快照。`
        }
        scrollRef={scrollRef}
        actions={() => (
          <Button variant="primary" onClick={() => setImporting(true)}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
            <span className="max-sm:sr-only">导入外部入站</span>
          </Button>
        )}
      >
        <InboundTable
          rows={externalRows}
          loading={external.isPending}
          error={external.error?.message ?? ''}
          onRetry={() => void external.refetch()}
          activeSheet={sheet?.open ? sheet.row.id : null}
          onOpen={openRow}
          actions={actions}
          hotkeys={!sheet?.open && !importing}
        />
      </PageContainer>
      {sheet && <InboundDialog key={sheet.session} row={sheet.row} open={sheet.open} onClose={closeSheet} />}
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImported={(count, source) =>
            toast.success(`已导入 ${count} 个外部入站`, { description: `分组：${source}` })
          }
        />
      )}
    </>
  );
}
