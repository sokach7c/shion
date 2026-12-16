import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  applyTemplateApi,
  type ClashConfig,
  type EditorImportResult,
  editorImportApi,
  editorPreviewApi,
  type GroupListener,
  getBaseListenerPortsApi,
  getClashMetaApi,
  type SavedSource,
  type SourceType,
  type TargetRef,
} from '@/apis/clash';
import { toast } from '@/components/ui/toast';
import { detachSource } from '@/pages/clash/editor/state/draft-actions';
import { enabledModules, mergeSources, metaKey, newSource, nodeSourceIds } from '@/pages/clash/editor/state/sources';
import { type Draft, useEditorStore } from '@/pages/clash/editor/state/store';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

/** 内置分组、规则类型等静态数据，整个会话只取一次 */
export function useClashMeta() {
  return useQuery({
    queryKey: metaKey,
    queryFn: ({ signal }) => getClashMetaApi(signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useApplyTemplate(onApplied?: () => void) {
  return useMutation({
    mutationFn: async ({ id }: { id: string; name: string }) => {
      const { config, session, revision } = useEditorStore.getState();
      return { result: await applyTemplateApi(config, id), session, revision };
    },
    onSuccess: ({ result, session, revision }, { id, name }) => {
      const current = useEditorStore.getState();
      if (current.session !== session) return;
      if (current.revision !== revision) {
        toast.warning('配置已修改，请重新应用模板；当前修改已保留');
        return;
      }
      useEditorStore
        .getState()
        .update(() => ({ config: { ...result.config, appliedTemplateId: result.appliedTemplateId ?? id } }));
      toast.success(`已应用模板：${name}`);
      onApplied?.();
    },
  });
}

export function collectListenerPorts(
  config: ClashConfig,
  base: { port: number; label: string }[],
  exclude?: { node?: string; target?: GroupListener['target']; nodes?: Set<string> },
) {
  const used = new Map(base.map(({ port, label }) => [port, label]));
  for (const [name, port] of Object.entries(config.listenerPorts ?? {})) {
    if (name !== exclude?.node && !exclude?.nodes?.has(name)) used.set(port, `节点 ${name}`);
  }
  for (const listener of config.groupListeners ?? []) {
    if (
      listener.enabled === false ||
      (listener.target.kind === exclude?.target?.kind && listener.target.id === exclude.target.id)
    )
      continue;
    used.set(listener.port, '其它代理组');
  }
  return used;
}

export function useBaseListenerPorts(enabled = true) {
  const dnsYaml = useEditorStore((s) => s.config.dnsYaml);
  const mixedPort = useEditorStore((s) => s.config.mixedPort);
  return useQuery({
    queryKey: queryKeys.clash.listenerPorts(dnsYaml, mixedPort),
    queryFn: ({ signal }) => getBaseListenerPortsApi({ dnsYaml, mixedPort }, signal),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

export function useSourceActions() {
  const update = useEditorStore((s) => s.update);
  const setSources = (recipe: (list: SavedSource[]) => SavedSource[], history = true) =>
    update(({ config }) => ({ config: { ...config, sources: recipe(config.sources ?? []) } }), { history });
  return {
    add: (type: SourceType) => setSources((list) => [...list, newSource(type)]),
    remove: (id: string) => update((draft: Draft) => detachSource(draft, id)),
    move: (id: string, offset: -1 | 1) =>
      setSources((list) => {
        const index = list.findIndex((s) => s.id === id);
        const target = index + offset;
        if (index < 0 || target < 0 || target >= list.length) return list;
        const next = [...list];
        [next[index], next[target]] = [next[target], next[index]];
        return next;
      }),
    setType: (id: string, type: SourceType) =>
      setSources((list) =>
        list.map((s) =>
          s.id === id && s.type !== type
            ? {
                ...s,
                type,
                useProxyProviders: undefined,
                userinfoUrl: undefined,
                userinfoUserAgent: undefined,
                fetchClientId: undefined,
                ...(type !== 'yaml' ? { inboundKeys: undefined } : {}),
              }
            : s,
        ),
      ),
    // 输入过程中不逐字记入撤销历史
    patchSource: (id: string, patch: Partial<SavedSource>) =>
      setSources((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s)), false),
  };
}

export function useNodeCounts() {
  const nodes = useEditorStore((s) => s.nodes);
  const counts = new Map<string, number>();
  for (const node of nodes) for (const id of nodeSourceIds(node)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/** 草稿变化 600ms 后重新生成预览；生成中保留上一次结果 */
export function usePreview(target?: TargetRef) {
  const meta = useClashMeta().data;
  const revision = useEditorStore((s) => s.revision);
  const session = useEditorStore((s) => s.session);
  const config = useEditorStore((s) => s.config);
  const nodes = useEditorStore((s) => s.nodes);
  const previewConfig =
    target?.kind === 'module'
      ? {
          ...config,
          enabledGroups: [...new Set([...enabledModules(config, meta), target.id])],
          hiddenProxyGroups: config.hiddenProxyGroups?.filter((id) => id !== target.id),
        }
      : target?.kind === 'custom'
        ? {
            ...config,
            customProxyGroups: config.customProxyGroups?.map((group) =>
              group.id === target.id ? { ...group, enabled: true } : group,
            ),
          }
        : config;
  const [debounced, setDebounced] = useState(revision);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(revision), 600);
    return () => window.clearTimeout(timer);
  }, [revision]);
  const query = useQuery({
    queryKey: queryKeys.clash.editorPreview(session, revision, target ?? null),
    queryFn: ({ signal }) =>
      editorPreviewApi(
        { config: { ...previewConfig, sources: (config.sources ?? []).filter((s) => s.content.trim()) }, nodes },
        signal,
      ),
    enabled: debounced === revision,
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
    gcTime: 60_000,
  });
  return {
    ...query,
    isCurrent: debounced === revision && query.isSuccess && !query.isPlaceholderData && !query.isFetching,
  };
}

function applyImport(result: EditorImportResult, ids: string[]) {
  const { update, setSourceStatus } = useEditorStore.getState();
  update(({ config }) => ({
    nodes: result.nodes,
    config: {
      ...config,
      sources: mergeSources(config.sources ?? [], result.config.sources ?? []),
      listenerPorts: result.config.listenerPorts ?? config.listenerPorts,
      dialerProxyGroups: result.config.dialerProxyGroups ?? config.dialerProxyGroups,
      proxyGroupAdvanced: result.config.proxyGroupAdvanced ?? config.proxyGroupAdvanced,
      customProxyGroups: result.config.customProxyGroups ?? config.customProxyGroups,
      customRules: result.config.customRules ?? config.customRules,
    },
  }));
  const failed = new Map(result.failedSources.map((f) => [f.id, f]));
  for (const id of ids) {
    const failure = failed.get(id);
    setSourceStatus(
      id,
      failure
        ? {
            error: failure.publicReason || failure.errorMessage,
            errorCategory: failure.errorCategory,
            httpStatus: failure.httpStatus,
            failedAt: Date.now(),
          }
        : { importedAt: Date.now() },
    );
  }
  if (result.failedSourceCount && !result.refreshedSourceCount)
    toast.error(result.failedSources[0]?.errorMessage ?? '导入失败');
  else if (result.failedSourceCount)
    toast.warning(`已导入 ${result.refreshedSourceCount} 个源，${result.failedSourceCount} 个失败`);
  else toast.success(`解析成功，共 ${result.nodes.length} 个节点`);
}

/** 把当前草稿交给后端按源导入；结果合并回草稿，保留用户改名与删除标记 */
export function useSourceImport() {
  return useMutation({
    mutationFn: async (sourceIds: string[] | undefined) => {
      const { config, nodes, setSourceStatus, session, revision, sourceStatus } = useEditorStore.getState();
      if (Object.values(sourceStatus).some((status) => status.importing))
        throw new Error('正在导入，请等待当前操作完成');
      const sources = (config.sources ?? []).filter((s) => s.content.trim());
      const ids = sourceIds ?? sources.filter((s) => !s.useProxyProviders).map((s) => s.id);
      for (const id of ids) setSourceStatus(id, { importing: true });
      try {
        return {
          result: await editorImportApi({ config: { ...config, sources }, nodes, sourceIds }),
          ids,
          session,
          revision,
        };
      } catch (error) {
        if (useEditorStore.getState().session === session)
          for (const id of ids) setSourceStatus(id, { error: errorMessage(error, '导入失败'), failedAt: Date.now() });
        throw error;
      }
    },
    onSuccess: ({ result, ids, session, revision }) => {
      const current = useEditorStore.getState();
      if (current.session !== session) return;
      if (current.revision !== revision) {
        for (const id of ids) current.setSourceStatus(id, {});
        toast.warning('导入期间配置已修改，请重新导入；当前修改已保留');
        return;
      }
      applyImport(result, ids);
    },
  });
}
