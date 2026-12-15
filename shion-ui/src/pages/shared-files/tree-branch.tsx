import {
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  CopyIcon as Copy,
  EllipsisIcon as Ellipsis,
  EyeIcon as Eye,
  ViewOffIcon as EyeOff,
  FileCodeIcon as FileCode,
  File01Icon as FileText,
  FolderAddIcon as FolderAdd,
  Folder01Icon as FolderClosed,
  Folder02Icon as FolderOpen,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { SharedFileFormat, SharedFileSummary } from '@/apis/shared-files';
import { IconButton } from '@/components/ui/button';
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuTrigger,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import { dirnameOf, type TreeFileNode, type TreeFolderNode, type TreeNode } from '@/pages/shared-files/tree';
import { copyText } from '@/utils/clipboard';

const FORMAT_TAG: Record<SharedFileFormat, string> = {
  yaml: 'YAML',
  json: 'JSON',
  plaintext: 'TXT',
};

type BranchProps = {
  node: TreeNode;
  filtering: boolean;
  selectedId: string | null;
  selectedFolder: string;
  dirtyFileId: string | null;
  expanded: Set<string>;
  dropTarget: string | null;
  togglingId: string | null;
  togglingFolder: string | null;
  onSelectFile: (file: SharedFileSummary) => void;
  onSelectFolder: (folderPath: string) => void;
  onToggleExpand: (folderPath: string) => void;
  onNewFile: (folderPrefix: string) => void;
  onNewFolder: (folderPrefix: string) => void;
  onUploadToFolder: (folderPrefix: string) => void;
  onToggleFileEnabled: (file: SharedFileSummary, enabled: boolean) => void;
  onToggleFolderEnabled: (folderPath: string, enabled: boolean) => void;
  onEditFile: (file: SharedFileSummary) => void;
  onDeleteFile: (file: SharedFileSummary) => void;
  onRemoveVirtualFolder: (folderPath: string) => void;
  onSetDropTarget: (folderPath: string | null) => void;
};

function FolderMenuItems({
  kind,
  node,
  busy,
  onNewFile,
  onNewFolder,
  onUploadToFolder,
  onToggleFolderEnabled,
  onRemoveVirtualFolder,
}: {
  kind: 'menu' | 'context';
  node: TreeFolderNode;
  busy: boolean;
  onNewFile: (folderPrefix: string) => void;
  onNewFolder: (folderPrefix: string) => void;
  onUploadToFolder: (folderPrefix: string) => void;
  onToggleFolderEnabled: (folderPath: string, enabled: boolean) => void;
  onRemoveVirtualFolder: (folderPath: string) => void;
}) {
  const Item = kind === 'context' ? ContextMenuItem : MenuItem;
  const Separator = kind === 'context' ? ContextMenuSeparator : MenuSeparator;
  return (
    <>
      <Item onClick={() => onNewFile(node.path)}>
        <HugeiconsIcon icon={Plus} aria-hidden="true" />
        在此目录新建文件
      </Item>
      <Item onClick={() => onNewFolder(node.path)}>
        <HugeiconsIcon icon={FolderAdd} aria-hidden="true" />
        新建子目录
      </Item>
      <Item onClick={() => onUploadToFolder(node.path)}>
        <HugeiconsIcon icon={Upload} aria-hidden="true" />
        上传文件到此目录
      </Item>
      {node.totalCount > 0 && (
        <>
          <Separator />
          <Item disabled={busy || node.hiddenCount === 0} onClick={() => onToggleFolderEnabled(node.path, true)}>
            <HugeiconsIcon icon={Eye} aria-hidden="true" />
            公开目录下全部文件
          </Item>
          <Item disabled={busy || node.enabledCount === 0} onClick={() => onToggleFolderEnabled(node.path, false)}>
            <HugeiconsIcon icon={EyeOff} aria-hidden="true" />
            隐藏目录下全部文件
          </Item>
        </>
      )}
      {node.virtual && (
        <>
          <Separator />
          <Item variant="destructive" onClick={() => onRemoveVirtualFolder(node.path)}>
            <HugeiconsIcon icon={Trash} aria-hidden="true" />
            移除空目录
          </Item>
        </>
      )}
    </>
  );
}

function FileMenuItems({
  kind,
  file,
  busy,
  onNewFile,
  onNewFolder,
  onEditFile,
  onToggleFileEnabled,
  onDeleteFile,
}: {
  kind: 'menu' | 'context';
  file: SharedFileSummary;
  busy: boolean;
  onNewFile: (folderPrefix: string) => void;
  onNewFolder: (folderPrefix: string) => void;
  onEditFile: (file: SharedFileSummary) => void;
  onToggleFileEnabled: (file: SharedFileSummary, enabled: boolean) => void;
  onDeleteFile: (file: SharedFileSummary) => void;
}) {
  const Item = kind === 'context' ? ContextMenuItem : MenuItem;
  const Separator = kind === 'context' ? ContextMenuSeparator : MenuSeparator;
  return (
    <>
      <Item onClick={() => onEditFile(file)}>
        <HugeiconsIcon icon={Pencil} aria-hidden="true" />
        编辑文件信息
      </Item>
      <Item onClick={() => void copyText(file.url, '访问链接')}>
        <HugeiconsIcon icon={Copy} aria-hidden="true" />
        复制访问链接
      </Item>
      <Item disabled={busy} onClick={() => onToggleFileEnabled(file, !file.enabled)}>
        <HugeiconsIcon icon={file.enabled ? EyeOff : Eye} aria-hidden="true" />
        {file.enabled ? '隐藏文件（返回 404）' : '设为公开访问'}
      </Item>
      <Separator />
      <Item onClick={() => onNewFile(dirnameOf(file.path))}>
        <HugeiconsIcon icon={Plus} aria-hidden="true" />
        在同目录新建文件
      </Item>
      <Item onClick={() => onNewFolder(dirnameOf(file.path))}>
        <HugeiconsIcon icon={FolderAdd} aria-hidden="true" />
        在同目录新建目录
      </Item>
      <Separator />
      <Item variant="destructive" onClick={() => onDeleteFile(file)}>
        <HugeiconsIcon icon={Trash} aria-hidden="true" />
        删除文件
      </Item>
    </>
  );
}

export function TreeBranch(props: BranchProps) {
  if (props.node.kind === 'folder') {
    return <FolderRow {...props} node={props.node} />;
  }
  return <FileRow {...props} node={props.node} />;
}

function FolderRow({
  node,
  filtering,
  selectedId,
  selectedFolder,
  dirtyFileId,
  expanded,
  dropTarget,
  togglingId,
  togglingFolder,
  onSelectFile,
  onSelectFolder,
  onToggleExpand,
  onNewFile,
  onNewFolder,
  onUploadToFolder,
  onToggleFileEnabled,
  onToggleFolderEnabled,
  onEditFile,
  onDeleteFile,
  onRemoveVirtualFolder,
  onSetDropTarget,
}: Omit<BranchProps, 'node'> & { node: TreeFolderNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const isOpen = filtering || expanded.has(node.path);
  const isActiveFolder = selectedFolder === node.path && selectedId === null;
  const isDroppingHere = dropTarget === node.path;
  const allHidden = node.totalCount > 0 && node.enabledCount === 0;
  const busy = togglingFolder === node.path;

  return (
    <li>
      <ContextMenuRoot onOpenChange={setContextOpen}>
        <ContextMenuTrigger
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
            onSetDropTarget(node.path);
          }}
          style={{ paddingLeft: `${node.depth * 14 + 6}px` }}
          className={cn(
            'group flex h-7.5 items-center gap-1 rounded-control pr-1 text-12 transition-colors',
            isDroppingHere
              ? 'bg-accent-soft text-accent-text ring-1 ring-accent'
              : isActiveFolder || menuOpen || contextOpen
                ? 'bg-hover text-fg'
                : 'text-fg-2 hover:bg-hover/70 hover:text-fg',
          )}
        >
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => {
              onSelectFolder(node.path);
              onToggleExpand(node.path);
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
          >
            <HugeiconsIcon
              icon={isOpen ? ChevronDown : ChevronRight}
              aria-hidden="true"
              className="size-3.5 shrink-0 text-fg-3"
              strokeWidth={1.75}
            />
            <HugeiconsIcon
              icon={isOpen ? FolderOpen : FolderClosed}
              aria-hidden="true"
              className={cn('size-3.5 shrink-0', allHidden ? 'text-fg-4' : 'text-amber')}
              strokeWidth={1.75}
            />
            <span className={cn('truncate font-medium', allHidden && 'text-fg-3')}>{node.name}</span>
          </button>

          {node.totalCount > 0 ? (
            <span
              className={cn(
                'shrink-0 text-11 tnum',
                menuOpen ? 'hidden' : 'group-focus-within:hidden group-hover:hidden',
                allHidden ? 'text-fg-4' : 'text-fg-3',
              )}
            >
              {allHidden ? '隐藏' : `${node.enabledCount}/${node.totalCount}`}
            </span>
          ) : (
            <span
              className={cn(
                'shrink-0 text-11 text-fg-4',
                menuOpen ? 'hidden' : 'group-focus-within:hidden group-hover:hidden',
              )}
            >
              空
            </span>
          )}

          <div
            className={cn(
              'shrink-0 items-center gap-0.5',
              menuOpen ? 'flex' : 'hidden group-focus-within:flex group-hover:flex',
            )}
          >
            <IconButton
              size="xs"
              label={`在 ${node.path} 下新建文件`}
              title="新建文件"
              onClick={(e) => {
                e.stopPropagation();
                onNewFile(node.path);
              }}
            >
              <HugeiconsIcon icon={Plus} aria-hidden="true" className="size-3" strokeWidth={2} />
            </IconButton>
            <MenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
              <MenuTrigger
                render={
                  <IconButton
                    size="xs"
                    label={`${node.name} 目录操作`}
                    title="目录操作（也可右键打开）"
                    onClick={(e) => e.stopPropagation()}
                  />
                }
              >
                <HugeiconsIcon icon={Ellipsis} aria-hidden="true" className="size-3.5" />
              </MenuTrigger>
              <MenuContent align="end" className="min-w-44">
                <FolderMenuItems
                  kind="menu"
                  node={node}
                  busy={busy}
                  onNewFile={onNewFile}
                  onNewFolder={onNewFolder}
                  onUploadToFolder={onUploadToFolder}
                  onToggleFolderEnabled={onToggleFolderEnabled}
                  onRemoveVirtualFolder={onRemoveVirtualFolder}
                />
              </MenuContent>
            </MenuRoot>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <FolderMenuItems
            kind="context"
            node={node}
            busy={busy}
            onNewFile={onNewFile}
            onNewFolder={onNewFolder}
            onUploadToFolder={onUploadToFolder}
            onToggleFolderEnabled={onToggleFolderEnabled}
            onRemoveVirtualFolder={onRemoveVirtualFolder}
          />
        </ContextMenuContent>
      </ContextMenuRoot>

      {isOpen && node.children.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {node.children.map((child) => (
            <TreeBranch
              key={`${child.kind}:${child.path}`}
              node={child}
              filtering={filtering}
              selectedId={selectedId}
              selectedFolder={selectedFolder}
              dirtyFileId={dirtyFileId}
              expanded={expanded}
              dropTarget={dropTarget}
              togglingId={togglingId}
              togglingFolder={togglingFolder}
              onSelectFile={onSelectFile}
              onSelectFolder={onSelectFolder}
              onToggleExpand={onToggleExpand}
              onNewFile={onNewFile}
              onNewFolder={onNewFolder}
              onUploadToFolder={onUploadToFolder}
              onToggleFileEnabled={onToggleFileEnabled}
              onToggleFolderEnabled={onToggleFolderEnabled}
              onEditFile={onEditFile}
              onDeleteFile={onDeleteFile}
              onRemoveVirtualFolder={onRemoveVirtualFolder}
              onSetDropTarget={onSetDropTarget}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function FileRow({
  node,
  selectedId,
  dirtyFileId,
  togglingId,
  onSelectFile,
  onNewFile,
  onNewFolder,
  onToggleFileEnabled,
  onEditFile,
  onDeleteFile,
}: Omit<BranchProps, 'node'> & { node: TreeFileNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const { file } = node;
  const active = selectedId === file.id;
  const dirty = dirtyFileId === file.id;
  const busy = togglingId === file.id;
  const Icon = file.format === 'plaintext' ? FileText : FileCode;

  return (
    <ContextMenuRoot onOpenChange={setContextOpen}>
      <ContextMenuTrigger
        render={<li />}
        style={{ paddingLeft: `${node.depth * 14 + 22}px` }}
        className={cn(
          'group relative flex h-8 items-center gap-1.5 rounded-control pr-1 text-12 transition-colors',
          active
            ? 'bg-accent-soft/80 text-fg'
            : menuOpen || contextOpen
              ? 'bg-hover text-fg'
              : 'text-fg-2 hover:bg-hover/70 hover:text-fg',
        )}
      >
        {active && (
          <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-accent" />
        )}
        <button
          type="button"
          aria-current={active ? 'page' : undefined}
          onClick={() => onSelectFile(file)}
          title={file.description ? `${file.path} · ${file.description}` : file.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
        >
          <HugeiconsIcon
            icon={Icon}
            aria-hidden="true"
            className={cn('size-3.5 shrink-0', file.enabled ? 'text-fg-3' : 'text-fg-4 opacity-70')}
            strokeWidth={1.75}
          />
          <span
            className={cn('truncate font-mono text-12', !file.enabled && 'text-fg-3 line-through decoration-fg-4/50')}
          >
            {node.name}
          </span>
          {dirty && (
            <span aria-hidden="true" title="有未保存修改" className="size-1.5 shrink-0 rounded-full bg-amber" />
          )}
        </button>

        {/* 默认展示状态标识；悬停、聚焦或菜单展开时隐藏 */}
        <div
          className={cn(
            'shrink-0 items-center gap-1',
            menuOpen ? 'hidden' : 'flex group-focus-within:hidden group-hover:hidden',
          )}
        >
          <span className="font-mono text-[10px] text-fg-4">{FORMAT_TAG[file.format]}</span>
          {file.enabled ? (
            <span aria-hidden="true" title="公开可访问" className="size-1.5 rounded-full bg-teal" />
          ) : (
            <HugeiconsIcon icon={EyeOff} aria-hidden="true" className="size-3 text-fg-4" strokeWidth={1.75} />
          )}
        </div>

        <div
          className={cn(
            'shrink-0 items-center gap-0.5',
            menuOpen ? 'flex' : 'hidden group-focus-within:flex group-hover:flex',
          )}
        >
          <IconButton
            size="xs"
            disabled={busy}
            label={file.enabled ? '隐藏文件' : '公开文件'}
            title={file.enabled ? '点击隐藏（外部返回 404）' : '点击公开访问'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFileEnabled(file, !file.enabled);
            }}
          >
            <HugeiconsIcon
              icon={file.enabled ? Eye : EyeOff}
              aria-hidden="true"
              className="size-3.5"
              strokeWidth={1.75}
            />
          </IconButton>
          <MenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
            <MenuTrigger
              render={
                <IconButton
                  size="xs"
                  label={`${node.name} 文件操作`}
                  title="文件操作（也可右键打开）"
                  onClick={(e) => e.stopPropagation()}
                />
              }
            >
              <HugeiconsIcon icon={Ellipsis} aria-hidden="true" className="size-3.5" />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-44">
              <FileMenuItems
                kind="menu"
                file={file}
                busy={busy}
                onNewFile={onNewFile}
                onNewFolder={onNewFolder}
                onEditFile={onEditFile}
                onToggleFileEnabled={onToggleFileEnabled}
                onDeleteFile={onDeleteFile}
              />
            </MenuContent>
          </MenuRoot>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <FileMenuItems
          kind="context"
          file={file}
          busy={busy}
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          onEditFile={onEditFile}
          onToggleFileEnabled={onToggleFileEnabled}
          onDeleteFile={onDeleteFile}
        />
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
