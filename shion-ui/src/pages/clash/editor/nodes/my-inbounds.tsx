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
import { exportMyEditorInboundsApi, listMyEditorInboundsApi, type SavedSource } from '@/apis/clash';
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
import { detachSource } from '@/pages/clash/editor/state/draft-actions';
import { newSource } from '@/pages/clash/editor/state/sources';
import { type Draft, useEditorStore } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';
import { errorMessage, isAbortError } from '@/utils/errors';

export const MY_SUBSCRIPTION_SOURCE_TAG = '我的订阅';

export function myInboundsSourceId(uid: string) {
  return `my-inbounds:${uid}`;
}

function legacyInboundPrefix(uid: string) {
  return `my-inbound:${uid}:`;
}

export function collectImportedInboundKeys(sources: SavedSource[] | undefined, uid: string | undefined): Set<string> {
  const keys = new Set<string>();
  if (!uid || !sources?.length) return keys;
  const mergedId = myInboundsSourceId(uid);
  const legacyPrefix = legacyInboundPrefix(uid);
  for (const source of sources) {
    if (source.id === mergedId && Array.isArray(source.inboundKeys)) {
      for (const key of source.inboundKeys) if (key) keys.add(key);
    } else if (source.id.startsWith(legacyPrefix)) {
      const key = source.id.slice(legacyPrefix.length);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/** 将所选「我的入站」合并写入同一个名为「我的订阅」的 YAML 源（兼容旧版逐入站源的合并替换）。 */
export function applyMyInboundsExport(
  draft: Draft,
  uid: string,
  exported: { keys: string[]; content: string },
): { patch: Partial<Draft>; sourceId: string } {
  const mergedId = myInboundsSourceId(uid);
  const legacyPrefix = legacyInboundPrefix(uid);
  const originalSources = draft.config.sources ?? [];
  const legacyIds = originalSources.filter((s) => s.id.startsWith(legacyPrefix)).map((s) => s.id);
  const insertAt = originalSources.findIndex((s) => s.id === mergedId || s.id.startsWith(legacyPrefix));

  let working: Draft = draft;
  for (const legacyId of legacyIds) {
    const detached = detachSource(working, legacyId);
    working = {
      config: detached.config ?? working.config,
      nodes: detached.nodes ?? working.nodes,
    };
  }

  const remaining = working.config.sources ?? [];
  const existingMerged = remaining.find((s) => s.id === mergedId);
  const nextSource: SavedSource = existingMerged
    ? {
        ...existingMerged,
        type: 'yaml',
        tag: existingMerged.tag?.trim() || MY_SUBSCRIPTION_SOURCE_TAG,
        nameTemplate: existingMerged.nameTemplate?.trim() || '{name}',
        content: exported.content,
        inboundKeys: exported.keys,
        useProxyProviders: undefined,
        userinfoUrl: undefined,
        userinfoUserAgent: undefined,
        fetchClientId: undefined,
      }
    : {
        ...newSource('yaml'),
        id: mergedId,
        tag: MY_SUBSCRIPTION_SOURCE_TAG,
        nameTemplate: '{name}',
        content: exported.content,
        inboundKeys: exported.keys,
      };

  let nextSources: SavedSource[];
  if (existingMerged) {
    nextSources = remaining.map((s) => (s.id === mergedId ? nextSource : s));
  } else if (insertAt >= 0) {
    nextSources = [...remaining.slice(0, insertAt), nextSource, ...remaining.slice(insertAt)];
  } else if (
    remaining.length === 1 &&
    !remaining[0].content.trim() &&
    !remaining[0].tag?.trim() &&
    !remaining[0].lastParsedContent
  ) {
    nextSources = [nextSource];
  } else {
    nextSources = [...remaining, nextSource];
  }

  return {
    patch: {
      nodes: working.nodes,
      config: { ...working.config, sources: nextSources },
    },
    sourceId: mergedId,
  };
}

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

  const mergedId = uid ? myInboundsSourceId(uid) : '';
  const legacyPrefix = uid ? legacyInboundPrefix(uid) : '';
  const hasExisting = Boolean(
    uid && sources?.some((s) => s.id === mergedId || (legacyPrefix && s.id.startsWith(legacyPrefix))),
  );
  const added = collectImportedInboundKeys(sources, uid);
  const items = list.data?.items ?? [];
  const needle = filter.trim().toLowerCase();
  const visible = items.filter((item) =>
    [item.name, item.host, ...item.protocols].join(' ').toLowerCase().includes(needle),
  );
  const selectedInVisible = visible.filter((item) => selected.includes(item.key)).length;
  const allChecked = visible.length > 0 && selectedInVisible === visible.length;
  const someChecked = selectedInVisible > 0 && !allChecked;
  const keys = items.filter((item) => selected.includes(item.key)).map((item) => item.key);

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
      if (aborted || !uid || useAuthStore.getState().sessionEpoch !== epoch) return;
      const current = useEditorStore.getState();
      if (current.session !== session) return;
      let targetId = '';
      current.update((draft) => {
        const applied = applyMyInboundsExport(draft, uid, result);
        targetId = applied.sourceId;
        return applied.patch;
      });
      if (targetId) onImport([targetId]);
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
    setSelected([...collectImportedInboundKeys(useEditorStore.getState().config.sources, uid)]);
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
      ? `已选择 ${keys.length} 个入站，将合并到一个名为「${MY_SUBSCRIPTION_SOURCE_TAG}」的 YAML 配置并自动解析节点。`
      : `勾选需要导入的入站，将合并为同一个「${MY_SUBSCRIPTION_SOURCE_TAG}」YAML 配置。`;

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
              description={`从当前账号的套餐授权中选择入站，合并为一个名为「${MY_SUBSCRIPTION_SOURCE_TAG}」的 YAML 配置。`}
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
                      visible.length && !busy ? 'cursor-pointer text-fg-2' : 'cursor-default text-fg-3',
                    )}
                  >
                    <Checkbox
                      id={id}
                      checked={allChecked}
                      indeterminate={someChecked}
                      disabled={busy || !visible.length}
                      onCheckedChange={(checked) => {
                        const ids = new Set(visible.map((item) => item.key));
                        setSelected((prev) =>
                          checked ? [...new Set([...prev, ...ids])] : prev.filter((key) => !ids.has(key)),
                        );
                      }}
                    />
                    全选当前结果
                  </label>
                  <span className="text-11 text-fg-3 tnum">
                    已选 {selectedInVisible} / {visible.length} 项
                  </span>
                </div>

                <div className="max-h-72 divide-y divide-line-subtle overflow-y-auto overscroll-contain">
                  {visible.map((item) => {
                    const included = added.has(item.key);
                    const checked = selected.includes(item.key);
                    return (
                      <label
                        htmlFor={`${id}-${item.key}`}
                        key={item.key}
                        className={cn(
                          'flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors',
                          checked ? 'bg-row-selected' : 'hover:bg-hover',
                        )}
                      >
                        <Checkbox
                          id={`${id}-${item.key}`}
                          className="mt-0.5"
                          disabled={busy}
                          checked={checked}
                          onCheckedChange={(next) =>
                            setSelected((prev) =>
                              next ? [...new Set([...prev, item.key])] : prev.filter((key) => key !== item.key),
                            )
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-13 font-medium text-fg" title={item.name}>
                              {item.name}
                            </span>
                            {included && (
                              <Tag tint="teal" icon={Check} className="ml-auto">
                                已在订阅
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
              ) : hasExisting ? (
                `更新「${MY_SUBSCRIPTION_SOURCE_TAG}」${keys.length ? `（${keys.length}）` : ''}`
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
