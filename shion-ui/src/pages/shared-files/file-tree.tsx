import {
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  FolderAddIcon as FolderAdd,
  PlusIcon as Plus,
  Search01Icon as Search,
  Upload01Icon as Upload,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type DragEvent, useState } from 'react';
import type { SharedFileSummary } from '@/apis/shared-files';
import { IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import { buildDirectoryTree, collectFolderPaths, type VisibilityFilter } from '@/pages/shared-files/tree';
import { formatBytes } from '@/utils/format';

import { TreeBranch } from './tree-branch';

const VISIBILITY_TABS: { value: VisibilityFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'public', label: '公开' },
  { value: 'hidden', label: '隐藏' },
];

type FileTreeProps = {
  files: SharedFileSummary[];
  virtualFolders: string[];
  selectedId: string | null;
  selectedFolder: string;
  dirtyFileId: string | null;
  expanded: Set<string>;
  togglingId: string | null;
  togglingFolder: string | null;
  uploading: boolean;
  onSelectFile: (file: SharedFileSummary) => void;
  onSelectFolder: (folderPath: string) => void;
  onToggleExpand: (folderPath: string) => void;
  onExpandAll: (paths: string[]) => void;
  onCollapseAll: () => void;
  onNewFile: (folderPrefix: string) => void;
  onNewFolder: (folderPrefix: string) => void;
  onUploadToFolder: (folderPrefix: string) => void;
  onDropFiles: (fileList: FileList, folderPrefix: string) => void;
  onToggleFileEnabled: (file: SharedFileSummary, enabled: boolean) => void;
  onToggleFolderEnabled: (folderPath: string, enabled: boolean) => void;
  onEditFile: (file: SharedFileSummary) => void;
  onDeleteFile: (file: SharedFileSummary) => void;
  onRemoveVirtualFolder: (folderPath: string) => void;
};

export function SharedFileTree({
  files,
  virtualFolders,
  selectedId,
  selectedFolder,
  dirtyFileId,
  expanded,
  togglingId,
  togglingFolder,
  uploading,
  onSelectFile,
  onSelectFolder,
  onToggleExpand,
  onExpandAll,
  onCollapseAll,
  onNewFile,
  onNewFolder,
  onUploadToFolder,
  onDropFiles,
  onToggleFileEnabled,
  onToggleFolderEnabled,
  onEditFile,
  onDeleteFile,
  onRemoveVirtualFolder,
}: FileTreeProps) {
  const [query, setQuery] = useState('');
  const [visibility, setVisibility] = useState<VisibilityFilter>('all');
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const filtering = Boolean(query.trim()) || visibility !== 'all';
  const nodes = buildDirectoryTree(files, virtualFolders, { query, visibility });
  const allFolders = collectFolderPaths(nodes);
  const allExpanded = allFolders.length > 0 && allFolders.every((path) => expanded.has(path));

  const publicCount = files.filter((item) => item.enabled).length;
  const hiddenCount = files.length - publicCount;
  const totalBytes = files.reduce((sum, item) => sum + item.size_bytes, 0);

  const countByVisibility: Record<VisibilityFilter, number> = {
    all: files.length,
    public: publicCount,
    hidden: hiddenCount,
  };

  function handleRootDragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (dropTarget !== '') setDropTarget('');
  }

  function handleRootDragLeave(event: DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropTarget(null);
    }
  }

  function handleRootDrop(event: DragEvent) {
    event.preventDefault();
    const target = dropTarget ?? '';
    setDropTarget(null);
    if (event.dataTransfer.files.length > 0) {
      onDropFiles(event.dataTransfer.files, target);
    }
  }

  return (
    <aside
      aria-label="共享配置目录树"
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
      className={cn(
        'relative flex min-h-0 flex-col border-b border-line-subtle bg-raised/40 lg:border-r lg:border-b-0',
        dropTarget === '' && 'ring-2 ring-accent/50 ring-inset',
      )}
    >
      {/* 目录树顶部工具条 */}
      <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-3 py-2">
        <span className="text-12 font-medium tracking-wide text-fg-2">目录树</span>
        <div className="flex items-center gap-0.5">
          <IconButton size="xs" label="在根目录新建文件" title="新建文件" onClick={() => onNewFile(selectedFolder)}>
            <HugeiconsIcon icon={Plus} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton size="xs" label="新建目录" title="新建目录" onClick={() => onNewFolder(selectedFolder)}>
            <HugeiconsIcon icon={FolderAdd} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          {allFolders.length > 0 && (
            <button
              type="button"
              onClick={() => (allExpanded ? onCollapseAll() : onExpandAll(allFolders))}
              className="rounded-control px-1.5 py-0.5 text-11 text-fg-3 transition-colors hover:bg-hover hover:text-fg"
            >
              {allExpanded ? '折叠' : '展开'}
            </button>
          )}
        </div>
      </div>

      {/* 搜索与公开/隐藏筛选 */}
      <div className="flex flex-col gap-2 border-b border-line-subtle px-2.5 py-2">
        <div className="relative flex items-center">
          <HugeiconsIcon
            icon={Search}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 size-3.5 text-fg-3"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索路径、名称或备注…"
            aria-label="搜索共享配置文件"
            className="h-7 pr-7 pl-8 text-12"
          />
          {query && (
            <IconButton size="xs" label="清空搜索" className="absolute right-1" onClick={() => setQuery('')}>
              <HugeiconsIcon icon={X} aria-hidden="true" className="size-3" />
            </IconButton>
          )}
        </div>
        <div className="flex items-center gap-1">
          {VISIBILITY_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setVisibility(tab.value)}
              className={cn(
                'inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-control text-11 font-medium transition-colors',
                visibility === tab.value
                  ? 'bg-accent-soft text-accent-text'
                  : 'bg-inset/70 text-fg-3 hover:bg-hover hover:text-fg-2',
              )}
            >
              <span>{tab.label}</span>
              <span className="tnum opacity-75">{countByVisibility[tab.value]}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 树主体：空白处右键操作根目录，目录与文件行有各自的右键菜单 */}
      <ContextMenuRoot>
        <ContextMenuTrigger
          aria-label="目录树空白处，右键新建文件、目录或上传"
          className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2"
        >
          {nodes.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
              <p className="text-12 text-fg-3">{filtering ? '没有匹配的配置文件' : '还没有共享配置文件'}</p>
              {filtering ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setVisibility('all');
                  }}
                  className="text-12 font-medium text-accent-text hover:underline"
                >
                  清除筛选条件
                </button>
              ) : (
                <p className="text-11 leading-4 text-fg-4">右键此处新建文件、目录，或拖拽本地文本文件到此处上传</p>
              )}
            </div>
          ) : (
            <ul aria-label="配置文件目录树" className="flex flex-col gap-0.5">
              {nodes.map((node) => (
                <TreeBranch
                  key={`${node.kind}:${node.path}`}
                  node={node}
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
                  onSetDropTarget={setDropTarget}
                />
              ))}
            </ul>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={() => onNewFile('')}>
            <HugeiconsIcon icon={Plus} aria-hidden="true" />
            在根目录新建文件
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onNewFolder('')}>
            <HugeiconsIcon icon={FolderAdd} aria-hidden="true" />
            新建目录
          </ContextMenuItem>
          <ContextMenuItem disabled={uploading} onClick={() => onUploadToFolder('')}>
            <HugeiconsIcon icon={Upload} aria-hidden="true" />
            {uploading ? '上传中…' : '上传文件到根目录'}
          </ContextMenuItem>
          {allFolders.length > 0 && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => (allExpanded ? onCollapseAll() : onExpandAll(allFolders))}>
                <HugeiconsIcon icon={allExpanded ? ChevronRight : ChevronDown} aria-hidden="true" />
                {allExpanded ? '折叠全部目录' : '展开全部目录'}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenuRoot>

      {/* 拖拽提示浮层 */}
      {dropTarget !== null && (
        <div className="text-accent-fg pointer-events-none absolute inset-x-2 bottom-9 z-10 rounded-control bg-accent px-3 py-1.5 text-center text-12 font-medium shadow-popover">
          松开上传至：{dropTarget ? `${dropTarget}/` : '根目录'}
        </div>
      )}

      {/* 底部汇总 */}
      <div className="flex items-center justify-between gap-2 border-t border-line-subtle bg-inset/40 px-3 py-1.5 text-11 text-fg-3 tnum">
        <span>
          {uploading ? '上传中…' : `${files.length} 个文件 · ${publicCount} 公开`}
          {!uploading && hiddenCount > 0 ? ` / ${hiddenCount} 隐藏` : ''}
        </span>
        <span>{formatBytes(totalBytes)}</span>
      </div>
    </aside>
  );
}
