import {
  FileAddIcon as FileAdd,
  FolderTreeIcon as FolderTree,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  createSharedFileApi,
  deleteSharedFileApi,
  getSharedFileApi,
  listSharedFilesApi,
  type SharedFileCreate,
  type SharedFileDetail,
  type SharedFileSummary,
  type SharedFileUpdate,
  setSharedDirectoryVisibilityApi,
  updateSharedFileApi,
} from '@/apis/shared-files';
import { Spinner } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useRetained } from '@/hooks/use-dialog-content';
import { Topbar } from '@/layout/components/topbar';
import { CreateFileDialog, CreateFolderDialog, UnsavedSwitchDialog } from '@/pages/shared-files/dialogs';
import { EditFileDialog } from '@/pages/shared-files/edit-file-dialog';
import { SharedFileEditor } from '@/pages/shared-files/file-editor';
import { SharedFileTree } from '@/pages/shared-files/file-tree';
import { ancestorFolders, dirnameOf, normalizePathInput, readLocalTextFile } from '@/pages/shared-files/tree';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

export default function SharedFilesPage() {
  const queryClient = useQueryClient();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState('');
  const [virtualFolders, setVirtualFolders] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [dirty, setDirty] = useState(false);
  const [editorEpoch, setEditorEpoch] = useState(0);

  const [createFileFolder, setCreateFileFolder] = useState<string | null>(null);
  const [createFolderParent, setCreateFolderParent] = useState<string | null>(null);
  const [editingFile, setEditingFile] = useState<SharedFileSummary | null>(null);
  const [deletingFile, setDeletingFile] = useState<SharedFileSummary | null>(null);
  const [pendingSelect, setPendingSelect] = useState<SharedFileSummary | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [togglingFolder, setTogglingFolder] = useState<string | null>(null);
  const retainedDelete = useRetained(deletingFile);

  const listQuery = useQuery({
    queryKey: queryKeys.sharedFiles.list,
    queryFn: ({ signal }) => listSharedFilesApi(signal),
  });

  const files = listQuery.data ?? [];
  const activeSummary = (selectedId ? files.find((item) => item.id === selectedId) : undefined) ?? files[0] ?? null;
  const activeId = activeSummary?.id ?? null;

  const detailQuery = useQuery({
    queryKey: queryKeys.sharedFiles.detail(activeId),
    queryFn: ({ signal }) => getSharedFileApi(activeId as string, signal),
    enabled: Boolean(activeId),
  });

  function expandAncestors(filePath: string) {
    const folders = ancestorFolders(filePath);
    if (!folders.length) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const folder of folders) next.add(folder);
      return next;
    });
  }

  function pruneRealizedFolders(createdPath: string) {
    const realized = new Set(ancestorFolders(createdPath).map((f) => f.toLowerCase()));
    if (!realized.size) return;
    setVirtualFolders((prev) => prev.filter((folder) => !realized.has(folder.toLowerCase())));
  }

  const createMutation = useMutation({
    mutationFn: (payload: SharedFileCreate) => createSharedFileApi(payload),
    onSuccess: (created) => {
      queryClient.setQueryData<SharedFileDetail>(queryKeys.sharedFiles.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
      pruneRealizedFolders(created.path);
      expandAncestors(created.path);
      if (!dirty) {
        setSelectedId(created.id);
        setSelectedFolder(dirnameOf(created.path));
        setDirty(false);
        setEditorEpoch((n) => n + 1);
      }
      setCreateFileFolder(null);
      toast.success('共享配置已创建', {
        description: dirty ? `${created.path}（已保留当前未保存修改）` : created.path,
      });
    },
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SharedFileUpdate }) => updateSharedFileApi(id, patch),
    onSuccess: (updated) => {
      queryClient.setQueryData<SharedFileDetail>(queryKeys.sharedFiles.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
      setDirty(false);
      setEditorEpoch((n) => n + 1);
      toast.success('已保存文件内容', { description: updated.path });
    },
  });

  const updateMetaMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SharedFileUpdate }) => updateSharedFileApi(id, patch),
    onSuccess: (updated) => {
      queryClient.setQueryData<SharedFileDetail>(queryKeys.sharedFiles.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
      pruneRealizedFolders(updated.path);
      expandAncestors(updated.path);
      if (activeId === updated.id) setSelectedFolder(dirnameOf(updated.path));
      setEditingFile(null);
      toast.success('文件信息已更新', { description: updated.path });
    },
  });

  const toggleFileMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => updateSharedFileApi(id, { enabled }),
    onMutate: ({ id }) => setTogglingId(id),
    onSuccess: (updated) => {
      queryClient.setQueryData<SharedFileDetail>(queryKeys.sharedFiles.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
      toast.success(updated.enabled ? '已设为公开访问' : '已隐藏（外部返回 404）', {
        description: updated.path,
      });
    },
    onSettled: () => setTogglingId(null),
  });

  const toggleDirectoryMutation = useMutation({
    mutationFn: ({ prefix, enabled }: { prefix: string; enabled: boolean }) =>
      setSharedDirectoryVisibilityApi(prefix, enabled),
    onMutate: ({ prefix }) => setTogglingFolder(prefix),
    onSuccess: (result, { prefix, enabled }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.all });
      toast.success(
        enabled ? `已公开「${prefix}/」下 ${result.updated} 个文件` : `已隐藏「${prefix}/」下 ${result.updated} 个文件`,
      );
    },
    onSettled: () => setTogglingFolder(null),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteSharedFileApi(id),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.sharedFiles.detail(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
      if (selectedId === id) setSelectedId(null);
      if (activeId === id) setDirty(false);
      toast.success('配置文件已删除');
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async ({ picked, folderPrefix }: { picked: File[]; folderPrefix: string }) => {
      const prefix = normalizePathInput(folderPrefix);
      const created: SharedFileDetail[] = [];
      const errors: string[] = [];
      for (const file of picked) {
        try {
          const loaded = await readLocalTextFile(file);
          const targetPath = prefix ? `${prefix}/${loaded.filename}` : loaded.filename;
          const saved = await createSharedFileApi({
            path: targetPath,
            name: loaded.filename,
            format: loaded.format,
            description: '',
            content: loaded.content,
            enabled: true,
          });
          created.push(saved);
        } catch (error) {
          errors.push(`${file.name}：${errorMessage(error, '上传失败')}`);
        }
      }
      return { created, errors };
    },
    onSuccess: ({ created, errors }) => {
      if (created.length > 0) {
        const last = created[created.length - 1];
        for (const item of created) {
          queryClient.setQueryData<SharedFileDetail>(queryKeys.sharedFiles.detail(item.id), item);
          pruneRealizedFolders(item.path);
          expandAncestors(item.path);
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.sharedFiles.list });
        if (!dirty) {
          setSelectedId(last.id);
          setSelectedFolder(dirnameOf(last.path));
          setDirty(false);
          setEditorEpoch((n) => n + 1);
        }
        toast.success(`已上传 ${created.length} 个配置文件`, {
          description: dirty
            ? `${created.length === 1 ? last.path : `含 ${last.path}`}（已保留当前未保存修改）`
            : created.length === 1
              ? last.path
              : `已定位到 ${last.path}`,
        });
      }
      if (errors.length > 0) {
        toast.error(errors.length === 1 ? errors[0] : `${errors.length} 个文件上传失败`, {
          description: errors.length > 1 ? errors.slice(0, 3).join('；') : undefined,
        });
      }
    },
  });

  function switchToFile(file: SharedFileSummary) {
    if (file.id === activeId) return;
    if (dirty) {
      setPendingSelect(file);
      return;
    }
    setSelectedId(file.id);
    setSelectedFolder(dirnameOf(file.path));
    setDirty(false);
  }

  function handleTriggerUpload(folderPrefix: string) {
    uploadTargetRef.current = folderPrefix;
    uploadInputRef.current?.click();
  }

  function handleDropFiles(fileList: FileList, folderPrefix: string) {
    const picked = Array.from(fileList);
    if (!picked.length || uploadMutation.isPending) return;
    uploadMutation.mutate({ picked, folderPrefix });
  }

  function handleAddVirtualFolder(folderPath: string) {
    const normalized = normalizePathInput(folderPath);
    if (!normalized) return;
    setVirtualFolders((prev) =>
      prev.some((item) => item.toLowerCase() === normalized.toLowerCase()) ? prev : [...prev, normalized],
    );
    setSelectedFolder(normalized);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const ancestor of [...ancestorFolders(normalized), normalized]) next.add(ancestor);
      return next;
    });
  }

  function handleRemoveVirtualFolder(folderPath: string) {
    const lower = folderPath.toLowerCase();
    setVirtualFolders((prev) =>
      prev.filter((item) => item.toLowerCase() !== lower && !item.toLowerCase().startsWith(`${lower}/`)),
    );
    if (selectedFolder.toLowerCase() === lower) setSelectedFolder('');
  }

  const activeDetail = detailQuery.data;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            uploadMutation.mutate({ picked, folderPrefix: uploadTargetRef.current });
          }
        }}
      />

      <Topbar crumbs={[{ label: '在线工具' }, { label: '共享配置' }]} />

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)]">
        <SharedFileTree
          files={files}
          virtualFolders={virtualFolders}
          selectedId={activeId}
          selectedFolder={selectedFolder}
          dirtyFileId={dirty ? activeId : null}
          expanded={expanded}
          togglingId={togglingId}
          togglingFolder={togglingFolder}
          uploading={uploadMutation.isPending}
          onSelectFile={switchToFile}
          onSelectFolder={(folder) => setSelectedFolder(folder)}
          onToggleExpand={(folder) =>
            setExpanded((prev) => {
              const next = new Set(prev);
              if (next.has(folder)) next.delete(folder);
              else next.add(folder);
              return next;
            })
          }
          onExpandAll={(paths) => setExpanded(new Set(paths))}
          onCollapseAll={() => setExpanded(new Set())}
          onNewFile={(folder) => setCreateFileFolder(folder)}
          onNewFolder={(folder) => setCreateFolderParent(folder)}
          onUploadToFolder={handleTriggerUpload}
          onDropFiles={handleDropFiles}
          onToggleFileEnabled={(file, enabled) => toggleFileMutation.mutate({ id: file.id, enabled })}
          onToggleFolderEnabled={(prefix, enabled) => toggleDirectoryMutation.mutate({ prefix, enabled })}
          onEditFile={(file) => setEditingFile(file)}
          onDeleteFile={(file) => setDeletingFile(file)}
          onRemoveVirtualFolder={handleRemoveVirtualFolder}
        />

        <main aria-label="配置文件编辑器" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {listQuery.isPending ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-13 text-fg-3">
              <Spinner size={16} />
              正在加载共享配置文件…
            </div>
          ) : listQuery.isError ? (
            <EmptyState
              framed={false}
              className="flex-1"
              icon={FolderTree}
              title="无法加载共享配置列表"
              description={errorMessage(listQuery.error, '请检查网络连接后重试')}
              action={
                <Button variant="outline" onClick={() => void listQuery.refetch()}>
                  重试
                </Button>
              }
            />
          ) : !activeId ? (
            <EmptyState
              framed={false}
              className="flex-1"
              icon={FolderTree}
              title="共享配置文件托管"
              description="支持多级目录组织、在线编辑与本地文本上传；在左侧目录树右键即可新建文件、目录或上传。通过订阅域名 /f/路径 提供 HTTP 文本访问，并可随时一键隐藏。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button variant="primary" onClick={() => setCreateFileFolder(selectedFolder)}>
                    <HugeiconsIcon icon={FileAdd} aria-hidden="true" strokeWidth={1.75} />
                    新建文件
                  </Button>
                  <Button variant="outline" onClick={() => handleTriggerUpload(selectedFolder)}>
                    <HugeiconsIcon icon={Upload} aria-hidden="true" strokeWidth={1.75} />
                    上传本地文件
                  </Button>
                </div>
              }
            />
          ) : detailQuery.isPending ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-13 text-fg-3">
              <Spinner size={16} />
              正在载入 {activeSummary?.path}…
            </div>
          ) : detailQuery.isError || !activeDetail ? (
            <EmptyState
              framed={false}
              className="flex-1"
              icon={FolderTree}
              title="文件加载失败"
              description={errorMessage(detailQuery.error, '无法读取该配置文件正文')}
              action={
                <Button variant="outline" onClick={() => void detailQuery.refetch()}>
                  重新加载
                </Button>
              }
            />
          ) : (
            <SharedFileEditor
              key={`${activeDetail.id}:${editorEpoch}`}
              file={activeDetail}
              saving={saveMutation.isPending}
              toggling={togglingId === activeDetail.id}
              onDirtyChange={setDirty}
              onSave={async (patch) => {
                await saveMutation.mutateAsync({ id: activeDetail.id, patch });
              }}
              onToggleEnabled={(enabled) => toggleFileMutation.mutate({ id: activeDetail.id, enabled })}
            />
          )}
        </main>
      </div>

      <CreateFileDialog
        open={createFileFolder !== null}
        initialFolder={createFileFolder ?? ''}
        submitting={createMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setCreateFileFolder(null);
        }}
        onSubmit={async (payload) => {
          await createMutation.mutateAsync(payload);
        }}
      />

      <CreateFolderDialog
        open={createFolderParent !== null}
        initialParent={createFolderParent ?? ''}
        onOpenChange={(open) => {
          if (!open) setCreateFolderParent(null);
        }}
        onCreate={handleAddVirtualFolder}
      />

      <EditFileDialog
        file={editingFile}
        submitting={updateMetaMutation.isPending}
        onClose={() => setEditingFile(null)}
        onSubmit={async (id, patch) => {
          await updateMetaMutation.mutateAsync({ id, patch });
        }}
      />

      <ConfirmDialog
        open={deletingFile !== null}
        onClose={() => setDeletingFile(null)}
        title={`删除「${retainedDelete?.path ?? ''}」？`}
        description="删除后无法恢复，外部 HTTP 访问将立即返回 404。"
        confirmLabel="删除文件"
        pendingLabel="删除中…"
        tone="danger"
        onConfirm={() => {
          if (!deletingFile) return;
          return deleteMutation.mutateAsync(deletingFile.id);
        }}
      />

      <UnsavedSwitchDialog
        open={pendingSelect !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSelect(null);
        }}
        onDiscard={() => {
          if (!pendingSelect) return;
          const target = pendingSelect;
          setPendingSelect(null);
          setSelectedId(target.id);
          setSelectedFolder(dirnameOf(target.path));
          setDirty(false);
        }}
      />
    </div>
  );
}
