import { CopyIcon as Copy, EyeIcon as Eye, TrashIcon as Trash2 } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Dash, PrimaryCell, Tag, TimeCell } from '@/components/display/cells';
import { RowActionButton } from '@/components/table/data-table';
import type { DataColumn } from '@/components/table/hooks/use-data-view';
import { type ExternalNode, securityOf, transportOf, typeLabel } from '@/services/nodes/model';
import { copyText } from '@/utils/clipboard';

export type NodeRow = {
  id: string;
  name: string;
  group: string;
  type: string;
  server: string;
  port: number;
  node: ExternalNode;
  duplicate: boolean;
};

export type NodeActions = {
  onOpen: (row: NodeRow) => void;
  onDelete: (nodes: ExternalNode[]) => void;
};

export type NodeColumn =
  'name' | 'group' | 'type' | 'endpoint' | 'security' | 'link' | 'duplicate' | 'updated_at' | 'created_at';

function securityText(row: NodeRow) {
  return [transportOf(row.node.config), securityOf(row.node.config)].filter(Boolean).join(' · ');
}

/** 名称下的副标题：协议与传输 / 安全，如「VLESS · REALITY」。 */
const protocolLine = (row: NodeRow) => [typeLabel(row.type), securityText(row)].filter(Boolean).join(' · ');

export function nodeColumns(rows: NodeRow[]): DataColumn<NodeRow, NodeColumn>[] {
  const distinct = (values: string[]) =>
    [...new Set(values)].sort((a, b) => a.localeCompare(b, 'zh-CN')).map((value) => ({ value, label: value }));
  return [
    {
      id: 'name',
      label: '名称',
      locked: true,
      sortValue: (row) => row.name,
      cell: (row) => (
        <PrimaryCell
          title={row.name}
          subtitle={protocolLine(row)}
          badge={row.duplicate ? <Tag tint="amber">重复</Tag> : undefined}
        />
      ),
    },
    {
      id: 'group',
      label: '分组',
      width: 168,
      facet: { options: distinct(rows.map((row) => row.group)), value: (row) => row.group },
      sortValue: (row) => row.group,
      cell: (row) => <span className="truncate text-fg-2">{row.group}</span>,
    },
    {
      id: 'type',
      label: '协议',
      width: 128,
      hidden: true,
      facet: { options: distinct(rows.map((row) => typeLabel(row.type))), value: (row) => typeLabel(row.type) },
      sortValue: (row) => typeLabel(row.type),
      cell: (row) => <Tag mono>{typeLabel(row.type)}</Tag>,
    },
    {
      id: 'endpoint',
      label: '地址',
      width: 240,
      sortValue: (row) => `${row.server}:${row.port}`,
      cell: (row) => {
        const host = row.server.includes(':') && !row.server.startsWith('[') ? `[${row.server}]` : row.server;
        return (
          <span className="truncate font-mono text-12 text-fg-2" title={`${host || '地址未配置'}:${row.port}`}>
            {host || '地址未配置'}
            <span className="text-fg-3">:{row.port}</span>
          </span>
        );
      },
    },
    {
      id: 'security',
      label: '传输 / 安全',
      width: 140,
      hidden: true,
      sortValue: securityText,
      cell: (row) => {
        const text = securityText(row);
        return text ? <span className="truncate text-12 text-fg-2">{text}</span> : <Dash />;
      },
    },
    {
      id: 'link',
      label: '原始链接',
      width: 96,
      facet: {
        options: [
          { value: 'kept', label: '已保留' },
          { value: 'none', label: '无' },
        ],
        value: (row) => (row.node.original_link ? 'kept' : 'none'),
      },
      cell: (row) => (row.node.original_link ? <span className="text-12 text-fg-2">已保留</span> : <Dash />),
    },
    {
      id: 'duplicate',
      label: '地址重复',
      width: 96,
      hidden: true,
      facet: {
        options: [
          { value: 'yes', label: '重复' },
          { value: 'no', label: '不重复' },
        ],
        value: (row) => (row.duplicate ? 'yes' : 'no'),
      },
      cell: (row) => (row.duplicate ? <Tag tint="amber">重复</Tag> : <Dash />),
    },
    {
      id: 'updated_at',
      label: '更新时间',
      width: 120,
      defaultDir: 'desc',
      sortValue: (row) => row.node.updated_at,
      cell: (row) => <TimeCell value={row.node.updated_at} />,
    },
    {
      id: 'created_at',
      label: '导入时间',
      width: 120,
      hidden: true,
      defaultDir: 'desc',
      sortValue: (row) => row.node.created_at,
      cell: (row) => <TimeCell value={row.node.created_at} />,
    },
  ];
}

export function NodeRowActions({ row, actions }: { row: NodeRow; actions: NodeActions }) {
  const view = (
    <RowActionButton label={`查看 ${row.name}`} onClick={() => actions.onOpen(row)}>
      <HugeiconsIcon aria-hidden="true" icon={Eye} strokeWidth={1.5} />
    </RowActionButton>
  );
  const synced = Boolean(row.node.subscription_id);
  const link = row.node.original_link;
  return (
    <>
      <RowActionButton
        label={link ? `复制 ${row.name} 的原始链接` : '没有保留原始链接'}
        disabled={!link}
        onClick={() => link && void copyText(link, '原始链接')}
      >
        <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.5} />
      </RowActionButton>
      {view}
      <RowActionButton
        label={synced ? '订阅同步的入站不可删除' : `删除 ${row.name}`}
        tone="danger"
        disabled={synced}
        onClick={() => actions.onDelete([row.node])}
      >
        <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
      </RowActionButton>
    </>
  );
}
