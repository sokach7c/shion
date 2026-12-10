import {
  CheckIcon as Check,
  RadioTowerIcon as RadioTower,
  Search01Icon as Search,
  SearchRemoveIcon as SearchRemove,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { exportMyEditorInboundsApi, listMyEditorInboundsApi } from '@/apis/clash';
import { Tag } from '@/components/display/cells';
import { LoadingBlock, Spinner } from '@/components/feedback/loading';
import { addTileClass, EmptyState, Notice } from '@/components/feedback/notice';
import { ComposeHeader } from '@/components/form/compose';
import { FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button, IconButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogRoot } from '@/components/ui/dialog';
import { IconInput } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { newSource } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';
import { errorMessage, isAbortError } from '@/utils/errors';

export function MyInboundPicker({
  onImport,
  compact = false,
}: {
  onImport: (ids: string[]) => void;
  compact?: boolean;
}) {
  const id = useId();
  const uid = useAuthStore((s) => s.user?.id);
  const sources = useEditorStore((s) => s.config.sources);
  const importing = useEditorStore((s) => Object.values(s.sourceStatus).some((status) => status.importing));
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const list = useQuery({
    queryKey: queryKeys.clash.myInbounds(String(uid ?? '')),
    queryFn: ({ signal }) => listMyEditorInboundsApi(signal),
    enabled: open && Boolean(uid),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const sourceId = (key: string) => `my-inbound:${uid}:${key}`;
  const added = new Set(sources?.map((s) => s.id));
  const items = list.data?.items ?? [];
  const needle = filter.trim().toLowerCase();
  const visible = items.filter((item) =>
    [item.name, item.host, ...item.protocols].join(' ').toLowerCase().includes(needle),
  );
  const available = visible.filter((item) => !added.has(sourceId(item.key)));
  const selectedInVisible = available.filter((item) => selected.includes(item.key)).length;
  const allChecked = available.length > 0 && selectedInVisible === available.length;
  const someChecked = selectedInVisible > 0 && !allChecked;
  const keys = items
    .filter((item) => selected.includes(item.key) && !added.has(sourceId(item.key)))
    .map((item) => item.key);
  const totalAvailable = items.filter((item) => !added.has(sourceId(item.key))).length;
  const visibleAddedCount = visible.length - available.length;

  const exportMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: async (targetKeys: string[]) => {
      const controller = new AbortController();
      request.current = controller;
      const session = useEditorStore.getState().session;
      const epoch = useAuthStore.getState().sessionEpoch;
      try {
        const result = await exportMyEditorInboundsApi(targetKeys, controller.signal);
        return { result, session, epoch, aborted: controller.signal.aborted };
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    onSuccess: ({ result, session, epoch, aborted }) => {
      if (aborted || useAuthStore.getState().sessionEpoch !== epoch) return;
      const current = useEditorStore.getState();
      if (current.session !== session) return;
      const existing = current.config.sources ?? [];
      const existingIds = new Set(existing.map((s) => s.id));
      const fresh = result
        .filter((row) => !existingIds.has(sourceId(row.key)))
        .map((row) => ({
          ...newSource('yaml'),
          id: sourceId(row.key),
          content: row.content,
        }));
      if (fresh.length) {
        current.patchConfig({ sources: [...existing, ...fresh] });
        onImport(fresh.map((s) => s.id));
      }
      setOpen(false);
    },
    onError: (e) => {
      if (!isAbortError(e)) void list.refetch();
    },
  });

  const busy = exportMutation.isPending;
  const importError =
    exportMutation.error && !isAbortError(exportMutation.error)
      ? errorMessage(exportMutation.error, '入站导入失败')
      : undefined;

  function close() {
    request.current?.abort();
    setOpen(false);
  }

  function openDialog() {
    setSelected([]);
    setFilter('');
    exportMutation.reset();
    setOpen(true);
  }

  function submit() {
    if (!uid || !keys.length || request.current || busy || importing || list.isFetching || list.isError) return;
    exportMutation.mutate(keys);
  }

  const footerMessage = busy
    ? '正在导出所选入站…'
    : keys.length > 0
      ? `已选择 ${keys.length} 个入站，导入后将自动解析节点。`
      : items.length > 0 && totalAvailable === 0
        ? '当前账号的可用入站均已添加到草稿。'
        : '勾选需要导入的入站，支持多选。';

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={!uid || importing}
        onClick={openDialog}
        className={cn(addTileClass, 'w-full text-12 font-normal whitespace-nowrap', compact ? 'h-7' : 'h-8')}
      >
        <HugeiconsIcon icon={RadioTower} className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        选择我的入站
      </Button>

      <DialogRoot open={open} onOpenChange={(next) => !next && close()}>
        <FormDialogContent className="sm:max-w-[580px]">
          <FormDialogBody className="gap-4">
            <ComposeHeader
              title="选择我的入站"
              description="从当前账号的套餐与直绑授权中选择入站，作为 YAML 节点源添加到当前草稿。"
            />

            <IconInput
              icon={Search}
              aria-label="搜索可用入站"
              placeholder="搜索入站名称、协议或服务器地址…"
              value={filter}
              disabled={list.isPending}
              onChange={(e) => setFilter(e.target.value)}
              trailing={
                filter ? (
                  <IconButton
                    size="xs"
                    label="清空搜索"
                    onClick={() => setFilter('')}
                    className="size-6 rounded-pill text-fg-3 hover:text-fg"
                  >
                    <HugeiconsIcon icon={X} className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  </IconButton>
                ) : undefined
              }
            />

            {list.isPending ? (
              <div className="rounded-card bg-inset/40 py-8 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                <LoadingBlock label="正在读取可用入站…" />
              </div>
            ) : list.isError ? (
              <Notice
                tone="error"
                title="无法读取可用入站"
                action={
                  <Button variant="outline" size="xs" disabled={list.isFetching} onClick={() => void list.refetch()}>
                    重试
                  </Button>
                }
              >
                {errorMessage(list.error, '读取可用入站失败，请稍后重试。')}
              </Notice>
            ) : !visible.length ? (
              <EmptyState
                framed
                size="sm"
                icon={items.length ? SearchRemove : RadioTower}
                title={items.length ? '没有匹配的入站' : '暂无可用入站'}
                description={
                  items.length ? '尝试更换关键词，或清空搜索条件查看全部入站。' : '当前账号暂无可导入的有效入站。'
                }
                action={
                  items.length && filter ? (
                    <Button variant="outline" size="xs" onClick={() => setFilter('')}>
                      清空搜索
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="overflow-hidden rounded-card bg-inset/45 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                <div className="flex items-center justify-between gap-3 border-b border-line-subtle bg-inset/75 px-3 py-2">
                  <label
                    htmlFor={id}
                    className={cn(
                      'flex items-center gap-2 text-12 font-medium select-none',
                      available.length && !busy ? 'cursor-pointer text-fg-2' : 'cursor-default text-fg-3',
                    )}
                  >
                    <Checkbox
                      id={id}
                      checked={allChecked}
                      indeterminate={someChecked}
                      disabled={busy || !available.length}
                      onCheckedChange={(checked) => {
                        const ids = new Set(available.map((item) => item.key));
                        setSelected((prev) =>
                          checked ? [...new Set([...prev, ...ids])] : prev.filter((key) => !ids.has(key)),
                        );
                      }}
                    />
                    全选当前结果
                  </label>
                  <span className="text-11 text-fg-3 tnum">
                    {available.length > 0 ? `可选 ${available.length} 项` : '已全部添加'}
                    {visibleAddedCount > 0 && available.length > 0 ? ` · ${visibleAddedCount} 已添加` : ''}
                  </span>
                </div>

                <div className="max-h-72 divide-y divide-line-subtle overflow-y-auto overscroll-contain">
                  {visible.map((item) => {
                    const exists = added.has(sourceId(item.key));
                    const checked = !exists && selected.includes(item.key);
                    return (
                      <label
                        htmlFor={`${id}-${item.key}`}
                        key={item.key}
                        className={cn(
                          'flex items-start gap-3 px-3 py-2.5 transition-colors',
                          exists
                            ? 'cursor-default bg-inset/30 opacity-65'
                            : checked
                              ? 'bg-row-selected cursor-pointer'
                              : 'cursor-pointer hover:bg-hover',
                        )}
                      >
                        <Checkbox
                          id={`${id}-${item.key}`}
                          className="mt-0.5"
                          disabled={busy || exists}
                          checked={exists || checked}
                          onCheckedChange={(next) =>
                            setSelected((prev) => (next ? [...prev, item.key] : prev.filter((key) => key !== item.key)))
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-13 font-medium text-fg" title={item.name}>
                              {item.name}
                            </span>
                            {exists && (
                              <Tag tint="teal" icon={Check} className="ml-auto">
                                已添加
                              </Tag>
                            )}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5">
                            {item.protocols.map((protocol) => (
                              <Tag key={protocol} mono>
                                {protocol}
                              </Tag>
                            ))}
                            <span className="min-w-0 truncate font-mono text-11 text-fg-3" title={item.host}>
                              {item.host}
                            </span>
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {list.data?.warnings.length ? (
              <Notice tone="warn" title="部分入站暂未展示">
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {list.data.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
          </FormDialogBody>

          <FormDialogFooter message={footerMessage} error={importError}>
            <Button variant="ghost" size="sm" onClick={close}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!keys.length || busy || importing || list.isError || list.isFetching}
              aria-busy={busy}
              onClick={submit}
            >
              {busy ? (
                <>
                  <Spinner size={14} />
                  正在导入…
                </>
              ) : (
                `导入所选${keys.length ? `（${keys.length}）` : ''}`
              )}
            </Button>
          </FormDialogFooter>
        </FormDialogContent>
      </DialogRoot>
    </>
  );
}
