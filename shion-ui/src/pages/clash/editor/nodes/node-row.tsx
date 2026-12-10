import {
  CheckIcon as Check,
  PencilIcon as Pencil,
  RotateCcwIcon as RotateCcw,
  TrashIcon as Trash2,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { ClashNode } from '@/apis/clash';
import { ProtocolBadge } from '@/components/display/protocol-badge';
import { IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DragHandle } from '@/components/ui/sortable-list';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { defaultNodeName, removeNodes, renameNodes } from '@/pages/clash/editor/state/draft-actions';
import { formatNodeName, nameParts, nodeOriginName } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { collectListenerPorts, useBaseListenerPorts } from '@/pages/clash/editor/state/use-editor-actions';

// 拖拽时行浮起，需要不透明底色
const rowClass =
  'group flex items-center gap-2 rounded-xs bg-inset/40 px-2 py-1.5 text-12 in-data-dragging:bg-raised in-data-dragging:ring-1 in-data-dragging:ring-line';

export function NodeRow({
  node,
  index,
  listenerVisible,
}: {
  node: ClashNode;
  /** 在全部节点中的位置（0 起）；筛选时仍显示真实序号 */
  index: number;
  listenerVisible: boolean;
}) {
  const config = useEditorStore((s) => s.config);
  const nodes = useEditorStore((s) => s.nodes);
  const update = useEditorStore((s) => s.update);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [portError, setPortError] = useState<string | null>(null);
  const basePorts = useBaseListenerPorts(listenerVisible);
  const draft = { config, nodes };
  const parts = nameParts(node, draft);
  const primaryTag = parts.canEditBase ? parts.tag : '';
  const origin = nodeOriginName(node);
  const renamed = node.name !== defaultNodeName(draft, node);
  const port = config.listenerPorts?.[node.name];

  const warnCannotRename = () =>
    toast.warning('无法重命名该节点', {
      description: '当前节点命名模板无法解析 {name}；请在导入源高级编辑中调整模板并重新导入后再重命名',
    });

  const commitRename = () => {
    const base = value.trim();
    setEditing(false);
    if (!base) return;
    if (parts.tag && !parts.canEditBase) return warnCannotRename();
    const next = parts.tag ? formatNodeName(base, parts.tag, parts.template) : base;
    update((d) => renameNodes(d, [{ from: node.name, to: next }]));
  };

  const commitPort = () => {
    if (portDraft === null) return;
    const raw = portDraft.trim();
    const ports = { ...(config.listenerPorts ?? {}) };
    if (!raw) {
      delete ports[node.name];
    } else {
      const next = Number(raw);
      if (!Number.isInteger(next) || next < 1 || next > 65535) return setPortError('监听端口需为 1-65535 的整数');
      if (!basePorts.data) return setPortError(basePorts.error?.message ?? '正在检查端口冲突，请稍后重试');
      const conflict = collectListenerPorts(config, basePorts.data, { node: node.name }).get(next);
      if (conflict) return setPortError(`端口已被 ${conflict} 占用`);
      ports[node.name] = next;
    }
    setPortDraft(null);
    setPortError(null);
    update(({ config: c }) => ({ config: { ...c, listenerPorts: ports } }));
  };

  const tagBadge = primaryTag && (
    <span
      className="rounded-xs bg-accent/20 px-1.5 py-0.5 text-12 text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_20%,transparent)]"
      title={`导入源 tag：${primaryTag}（不可在节点管理修改）`}
    >
      {primaryTag}
    </span>
  );

  const lead = (
    <>
      <DragHandle className="-ml-1 h-6" />
      <span className="w-5 shrink-0 text-center font-mono text-11 text-fg-3 tabular-nums">{index + 1}</span>
    </>
  );

  if (editing)
    return (
      <div className={rowClass}>
        {lead}
        <ProtocolBadge type={node.type} />
        {tagBadge}
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename();
            else if (e.key === 'Escape') setEditing(false);
          }}
          aria-label="节点名称"
          className="flex-1 bg-inset/40"
          autoFocus
        />
        <IconButton
          size="bare"
          label="保存节点名称"
          onClick={commitRename}
          className="h-6 w-6 p-1 text-teal hover:text-teal [&_svg]:size-3"
        >
          <HugeiconsIcon aria-hidden="true" icon={Check} />
        </IconButton>
        <IconButton
          size="bare"
          label="取消重命名"
          onClick={() => setEditing(false)}
          className="h-6 w-6 p-1 text-fg-3 hover:text-fg-3 [&_svg]:size-3"
        >
          <HugeiconsIcon aria-hidden="true" icon={X} />
        </IconButton>
      </div>
    );

  return (
    <div className={rowClass}>
      {lead}
      <ProtocolBadge type={node.type} />
      <span className="flex min-w-0 flex-1 items-center gap-1">
        {tagBadge}
        <span className="truncate text-fg" title={node.name}>
          {parts.canEditBase ? parts.baseName : node.name}
        </span>
        {renamed && (
          <IconButton
            size="bare"
            label={`恢复原名: ${origin}`}
            onClick={() => update((d) => renameNodes(d, [{ from: node.name, to: defaultNodeName(d, node) }]))}
            className="h-5 w-5 p-0.5 text-fg-3 transition-colors hover:text-amber [&_svg]:size-2.5"
          >
            <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
          </IconButton>
        )}
      </span>
      {listenerVisible && (
        <>
          <span className="text-12 whitespace-nowrap text-fg-3 max-sm:hidden">监听端口:</span>
          <Input
            value={portDraft ?? (port !== undefined ? String(port) : '')}
            onChange={(e) => {
              setPortDraft(e.target.value);
              setPortError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitPort();
              if (e.key === 'Escape') {
                setPortDraft(null);
                setPortError(null);
              }
            }}
            onBlur={commitPort}
            inputMode="numeric"
            placeholder="-"
            aria-label={`${node.name} 监听端口`}
            aria-invalid={Boolean(portError)}
            title={portError ?? '为该节点生成 listeners（mixed）本地监听端口'}
            className={cn(
              'h-6 w-16 bg-inset/40 px-1 text-center text-12 shadow-[inset_0_0_0_1px_var(--line)] md:w-[4.5rem]',
              portError &&
                'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_30%,transparent)] focus:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_50%,transparent)]',
            )}
          />
        </>
      )}
      <IconButton
        size="bare"
        label="重命名节点"
        onClick={() => {
          if (parts.tag && !parts.canEditBase) return warnCannotRename();
          setValue(parts.baseName);
          setEditing(true);
        }}
        className="h-6 w-6 p-1 text-fg-3 transition-colors hover:text-accent-text [&_svg]:size-3"
      >
        <HugeiconsIcon aria-hidden="true" icon={Pencil} />
      </IconButton>
      <IconButton
        size="bare"
        label="删除节点"
        onClick={() => update((d) => removeNodes(d, [node.name]))}
        className="h-6 w-6 p-1 text-fg-3 transition-colors hover:text-rose [&_svg]:size-3"
      >
        <HugeiconsIcon aria-hidden="true" icon={Trash2} />
      </IconButton>
    </div>
  );
}
