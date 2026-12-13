import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBlocker, useSearchParams } from 'react-router';
import { applyTemplateApi, getSubscriptionApi } from '@/apis/clash';
import { toast } from '@/components/ui/toast';
import { clearStoredDraft, readStoredDraft, writeStoredDraft } from '@/pages/clash/editor/state/draft-storage';
import { initialConfig, newSource } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';
import { confirmDialog } from '@/stores/confirmation';

/** 载入草稿：编辑已有订阅，或基于（可选的）模板新建；新建草稿默认带一个空的订阅链接源 */
export function useLoadDraft(subscriptionId: string | null) {
  const userId = useAuthStore((state) => state.user?.id);
  const meta = useClashMeta();
  const [params] = useSearchParams();
  const templateId = subscriptionId ? null : params.get('template');
  const load = useEditorStore((s) => s.load);
  const detail = useQuery({
    queryKey: queryKeys.clash.subscription(subscriptionId),
    queryFn: ({ signal }) => getSubscriptionApi(subscriptionId ?? '', signal),
    enabled: subscriptionId !== null,
    // 编辑期间不要被后台刷新覆盖草稿
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the load after retry() clears `started`.
  useEffect(() => {
    if (started.current || !meta.data || !userId) return;
    if (subscriptionId) {
      if (!detail.data || detail.isFetching) return;
      started.current = true;
      const d = detail.data;
      const stored = readStoredDraft(userId, d.id);
      const recoverable = stored && stored.serverVersion === d.version;
      load(recoverable ? stored.draft : { config: d.config, nodes: d.nodes }, {
        id: d.id,
        version: d.version,
        name: d.name,
        token: d.token,
        subscriptionUrl: d.subscriptionUrl,
        autoUpdateInterval: d.autoUpdateInterval,
      });
      if (recoverable) {
        useEditorStore.setState({ dirty: true });
        toast.info('已恢复未保存的编辑草稿');
      } else if (stored) {
        toast.info('订阅已在服务器更新，已载入最新配置', {
          duration: 15_000,
          action: {
            label: '恢复本地草稿',
            onClick: () => {
              const current = useEditorStore.getState().subscription;
              if (current?.id !== d.id || !stored.serverVersion) return;
              useEditorStore.setState({ subscription: { ...current, version: stored.serverVersion } });
              useEditorStore.getState().update(() => stored.draft);
            },
          },
        });
      }
      setReady(true);
      return;
    }
    started.current = true;
    const initial = initialConfig(meta.data);
    const base = initial.sources?.length ? initial : { ...initial, sources: [newSource('url')] };
    const stored = templateId ? null : readStoredDraft(userId, null);
    load(stored?.draft ?? { config: base, nodes: [] }, null);
    if (stored) {
      useEditorStore.setState({ dirty: true });
      toast.info('已恢复未保存的新建草稿');
    }
    if (!templateId || templateId === base.appliedTemplateId) {
      setReady(true);
      return;
    }
    const session = useEditorStore.getState().session;
    applyTemplateApi(base, templateId)
      .then((result) => {
        if (useEditorStore.getState().session === session)
          load(
            {
              config: { ...result.config, sources: base.sources, appliedTemplateId: result.appliedTemplateId },
              nodes: [],
            },
            null,
          );
      })
      .catch((e: Error) => setError(`模板套用失败：${e.message}`))
      .finally(() => setReady(true));
  }, [meta.data, detail.data, detail.isFetching, subscriptionId, templateId, load, attempt, userId]);

  const retry = () => {
    started.current = false;
    setError(null);
    setReady(false);
    setAttempt((value) => value + 1);
    if (meta.isError) void meta.refetch();
    if (detail.isError) void detail.refetch();
  };
  return {
    ready,
    retry,
    error: error ?? meta.error?.message ?? detail.error?.message ?? null,
  };
}

export function useDraftPersistence(ready: boolean) {
  useEffect(() => {
    const { user, sessionEpoch } = useAuthStore.getState();
    if (!ready || !user) return;
    let timer: number | undefined;
    let warned = false;
    const persist = () => {
      const { config, nodes, dirty, subscription } = useEditorStore.getState();
      if (
        !dirty ||
        useAuthStore.getState().sessionEpoch !== sessionEpoch ||
        useAuthStore.getState().user?.id !== user.id
      )
        return;
      if (
        !writeStoredDraft(user.id, subscription?.id ?? null, { config, nodes }, subscription?.version ?? null) &&
        !warned
      ) {
        warned = true;
        toast.warning('浏览器无法保存草稿，请及时保存订阅');
      }
    };
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.revision === previous.revision && state.dirty === previous.dirty) return;
      window.clearTimeout(timer);
      if (previous.dirty && !state.dirty) clearStoredDraft(user.id, previous.subscription?.id ?? null);
      if (state.dirty) timer = window.setTimeout(persist, 400);
    });
    persist();
    window.addEventListener('beforeunload', persist);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('beforeunload', persist);
      persist();
    };
  }, [ready]);
}

/** 撤销 / 重做快捷键；输入框内保留浏览器原生行为 */
export function useHistoryShortcuts() {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
      event.preventDefault();
      const { undo, redo } = useEditorStore.getState();
      if (event.shiftKey) redo();
      else undo();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** 离开前提醒保存：路由跳转用 useBlocker，刷新 / 关闭用 beforeunload */
export function useUnsavedGuard() {
  const dirty = useEditorStore((s) => s.dirty);
  // 读取 store 的最新值：保存后立即跳转时，渲染闭包里的 dirty 可能还没更新
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const state = useEditorStore.getState();
    const justCreated =
      currentLocation.pathname === '/clash/editor' &&
      nextLocation.pathname === `/clash/editor/${state.subscription?.id}`;
    return (
      state.dirty &&
      !justCreated &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search)
    );
  });
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);
  const blockerRef = useRef(blocker);
  useLayoutEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let active = true;
    void confirmDialog({
      title: '放弃未保存的修改？',
      description: '离开后，本次对导入源、分组和规则的修改都会丢失。',
      confirmText: '放弃并离开',
      cancelText: '继续编辑',
      variant: 'destructive',
    }).then((ok) => {
      const current = blockerRef.current;
      if (!active || current.state !== 'blocked') return;
      if (ok) {
        const userId = useAuthStore.getState().user?.id;
        if (userId) clearStoredDraft(userId, useEditorStore.getState().subscription?.id ?? null);
        useEditorStore.setState({ dirty: false });
        current.proceed();
      } else current.reset();
    });
    return () => {
      active = false;
    };
  }, [blocker.state]);
}
