import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import { publishXrayVersionApi, saveXrayVersionApi, type XrayVersionState } from '@/apis/xray';
import { toast } from '@/components/ui/toast';
import { queryClient } from '@/lib/query-client';
import { queryKeys } from '@/services/query-keys';
import { getResourceRemovalError } from '@/services/xray/diff';
import { userAuthorizedInbound, validateXraySettings } from '@/services/xray/model';
import { editInbound, editOutbound, invalidateXrayViews, xrayQueryOptions } from '@/services/xray/queries';
import {
  defaultXrayConfig,
  type PortForward,
  type RoutingRule,
  type XrayConfig,
  type XrayInbound,
  type XrayOutbound,
  type XraySettings,
} from '@/services/xray/types';
import { useAuthStore } from '@/stores/auth';
import { errorMessage } from '@/utils/errors';

/**
 * Xray editing state. Server data (the version state) lives only in the React Query cache under
 * `queryKeys.clients.xray(id)`; everything below derives from it. The store keeps local editing
 * state: unpublished drafts and the in-flight publish flag shared by every view of a client.
 */

export type SyncState = {
  diagnosis?: XrayVersionState['diagnosis'];
  desired: number;
  applied: number;
  cached: number;
  published: number;
  publication: string;
  status: string;
  stage?: string;
  retryable: boolean;
  syncing: boolean;
  confirmationOverdue?: boolean;
  operationBusy?: boolean;
  appliedAt: number | null;
  error?: string;
};
export type XrayEditBaseline = { base: number; expected: string; editor: XrayConfig };
/** Local draft only; conflicts are derived from the current query data. */
export type XrayDraft = { base: number; expected: string; editor: XrayConfig };
type XrayState = {
  draftRevision: number;
  drafts: Record<string, XrayDraft>;
  /** A publish request is in flight for the client; edits and refreshes wait for its outcome. */
  busy: Record<string, boolean>;
  discard: (id: string) => Promise<void>;
  /** Replace the cached server state (e.g. after an explicit refetch). */
  hydrate: (id: string, data: XrayVersionState) => void;
  load: (id: string) => Promise<void>;
  update: (
    id: string,
    change: (config: XrayConfig) => XrayConfig,
    base?: number | XrayEditBaseline,
    options?: { silent?: boolean },
  ) => boolean;
  syncNow: (id: string, review: () => Promise<boolean>) => Promise<void>;
  reset: (id: string) => Promise<boolean>;
};

const blank = defaultXrayConfig();
const emptySync: SyncState = {
  desired: 0,
  applied: 0,
  cached: 0,
  published: 0,
  publication: '0',
  status: 'draft',
  retryable: false,
  syncing: false,
  appliedAt: null,
};

/* ------------------------------------------------- derivations from server data */

// React Query keeps `data` referentially stable while it is deep-equal (structural sharing),
// so memoizing per object keeps derived values stable for selectors and identity checks.
const memo = <T>(derive: (data: XrayVersionState) => T) => {
  const cache = new WeakMap<XrayVersionState, T>();
  return (data: XrayVersionState) => {
    let value = cache.get(data);
    if (value === undefined) {
      value = derive(data);
      cache.set(data, value);
    }
    return value;
  };
};

const deriveEditor = memo((data) =>
  data.editor
    ? {
        ...data.editor,
        forwards: data.editor.forwards ?? [],
        inbounds: data.editor.inbounds.map(userAuthorizedInbound),
      }
    : blank,
);
const deriveSync = memo((data): SyncState => {
  const p = data.publication;
  return {
    desired: data.latest,
    published: p?.version ?? 0,
    publication: p?.id ?? '0',
    applied: data.runningVersion,
    cached: data.cachedVersion,
    retryable: data.retryable,
    confirmationOverdue: data.confirmationOverdue,
    diagnosis: data.diagnosis,
    operationBusy: data.busy,
    syncing:
      !data.retryable &&
      !data.publicationIssue &&
      !data.confirmationOverdue &&
      !p?.report.error &&
      (p?.status === 'applying' || p?.status === 'pending'),
    status: p?.status ?? 'draft',
    stage: data.publicationStage,
    appliedAt: p?.status === 'applied' ? Date.parse(p.updated_at) || null : null,
    error: data.publicationIssue || p?.report.error,
  };
});
const deriveRendered = memo((data) => (data.currentConfig ? JSON.stringify(data.currentConfig, null, 2) : ''));
const deriveSnapshot = memo((data) => (data.targetConfig ? JSON.stringify(data.targetConfig, null, 2) : ''));

const serverState = (id: string) => queryClient.getQueryData<XrayVersionState>(queryKeys.clients.xray(id));
const conflictOf = (draft: XrayDraft, data: XrayVersionState) =>
  draft.base !== data.latest || draft.expected !== (data.publication?.id ?? '0');

/** Server state has been read at least once for this client. */
export const loadedFor = (id: string) => serverState(id) !== undefined;
/** Current editor config: the local draft when present, else the saved server config. */
export const configFor = (id: string) => useXrayStore.getState().drafts[id]?.editor ?? editorFor(serverState(id));
export const syncFor = (id: string) => syncOf(serverState(id));
export type XrayDraftView = XrayDraft & { conflict: boolean };
const draftView = (draft: XrayDraft | undefined, data: XrayVersionState | undefined): XrayDraftView | undefined =>
  draft ? { ...draft, conflict: data ? conflictOf(draft, data) : false } : undefined;
export const draftFor = (id: string): XrayDraftView | undefined =>
  draftView(useXrayStore.getState().drafts[id], serverState(id));
/** Generated runtime config of the saved version (JSON text, empty when none). */
export const renderedFor = (id: string) => renderedOf(serverState(id));
const editorFor = (data: XrayVersionState | undefined) => (data ? deriveEditor(data) : blank);
const syncOf = (data: XrayVersionState | undefined) => (data ? deriveSync(data) : emptySync);
const renderedOf = (data: XrayVersionState | undefined) => (data ? deriveRendered(data) : '');

const dropDraft = (id: string) =>
  useXrayStore.setState((state) => {
    const drafts = { ...state.drafts };
    delete drafts[id];
    return { drafts, draftRevision: state.draftRevision + 1 };
  });

export const useXrayStore = create<XrayState>((set, get) => ({
  draftRevision: 0,
  drafts: {},
  busy: {},
  hydrate: (id, data) => queryClient.setQueryData(queryKeys.clients.xray(id), data),
  load: async (id) => {
    // Rejects on failure so callers (e.g. discarding a draft) never act on stale state.
    await queryClient.fetchQuery({ ...xrayQueryOptions(id), staleTime: 0 });
  },
  update: (id, change, base, options) => {
    if (get().busy[id] || !loadedFor(id)) {
      toast.error('客户端尚未加载或有未确认操作，请先核对状态');
      return false;
    }
    const sync = syncFor(id);
    if (
      draftFor(id)?.conflict ||
      (typeof base === 'object' ? !matchesXrayEditBaseline(id, base) : base !== undefined && base !== sync.desired)
    ) {
      toast.error('服务端配置已变化，请先点击重置还原当前配置后再编辑');
      return false;
    }
    const old = get().drafts[id];
    const current = configFor(id);
    const editor = change(current);
    if (JSON.stringify(current) === JSON.stringify(editor)) return true;
    const saved = editorFor(serverState(id));
    if (JSON.stringify(saved) === JSON.stringify(editor)) {
      if (old) dropDraft(id);
      return true;
    }
    set((state) => ({
      draftRevision: state.draftRevision + 1,
      drafts: {
        ...state.drafts,
        [id]: {
          base: old?.base ?? sync.desired,
          expected: old?.expected ?? sync.publication,
          editor,
        },
      },
    }));
    if (!options?.silent) toast.success('已暂存为本地草稿，发布后生效');
    return true;
  },
  discard: async (id) => {
    const epoch = useAuthStore.getState().sessionEpoch;
    if (get().busy[id]) return;
    dropDraft(id);
    try {
      await get().load(id);
    } catch {
      // 草稿已在本地清除并还原为当前缓存配置；刷新失败时静默忽略。
    }
    if (epoch !== useAuthStore.getState().sessionEpoch || get().busy[id]) return;
  },
  syncNow: async (id, review) => {
    if (get().busy[id] || !loadedFor(id)) return;
    const epoch = useAuthStore.getState().sessionEpoch;
    const draft = draftFor(id);
    const sync = syncFor(id);
    if (draft?.conflict) {
      toast.error('服务端配置已变化，请点击重置还原当前配置后再重新编辑');
      return;
    }
    const editor = structuredClone(configFor(id));
    const invalidSettings = validateXraySettings(editor.settings);
    if (invalidSettings) {
      toast.error(`高级设置无效：${invalidSettings.message}`);
      return;
    }
    if (!(await review())) return;
    if (epoch !== useAuthStore.getState().sessionEpoch || get().busy[id]) return;
    const latest = syncFor(id);
    if (
      latest.desired !== sync.desired ||
      latest.publication !== sync.publication ||
      draftFor(id)?.conflict ||
      JSON.stringify(editor) !== JSON.stringify(configFor(id))
    ) {
      toast.error('草稿已变化，请重新确认发布');
      return;
    }
    set((state) => ({ busy: { ...state.busy, [id]: true } }));
    try {
      let version = sync.desired;
      if (draft || !version) {
        const saved = await saveXrayVersionApi(id, {
          base: draft?.base ?? sync.desired,
          editor,
          description: '保存配置',
        });
        version = saved.version;
        if (epoch !== useAuthStore.getState().sessionEpoch) return;
        dropDraft(id);
      }
      await publishXrayVersionApi(id, {
        version,
        expected: draft?.expected ?? sync.publication,
        retry: version === sync.published,
      });
      if (epoch === useAuthStore.getState().sessionEpoch) toast.success('发布已受理，等待远端确认');
    } catch (error) {
      toast.error(errorMessage(error, '发布结果未确认，请刷新状态核对后再操作'));
    } finally {
      if (epoch === useAuthStore.getState().sessionEpoch) {
        set((state) => ({ busy: { ...state.busy, [id]: false } }));
        await invalidateXrayViews(queryClient, [id]).catch(() => undefined);
      }
    }
  },
  reset: async (id) => get().update(id, () => structuredClone(blank), undefined, { silent: true }),
}));

/** Capture when a form opens, not when its save callback runs. */
export function captureXrayEditBaseline(id: string): XrayEditBaseline {
  const sync = syncFor(id);
  return { base: sync.desired, expected: sync.publication, editor: structuredClone(configFor(id)) };
}
export function matchesXrayEditBaseline(id: string, baseline: XrayEditBaseline): boolean {
  const sync = syncFor(id);
  return (
    loadedFor(id) &&
    !draftFor(id)?.conflict &&
    baseline.base === sync.desired &&
    baseline.expected === sync.publication &&
    JSON.stringify(baseline.editor) === JSON.stringify(configFor(id))
  );
}

const unsubscribeAuth = useAuthStore.subscribe((state, previous) => {
  if (state.sessionEpoch !== previous.sessionEpoch) useXrayStore.setState({ draftRevision: 0, drafts: {}, busy: {} });
});

/* ------------------------------------------------------------- reactive hooks */

/** Subscribes to the cached server state without adding polling; fetches once when absent. */
function useServerState(id: string) {
  return useQuery({ ...xrayQueryOptions(id), staleTime: Number.POSITIVE_INFINITY }).data;
}

export function useXraySync(serverId: string) {
  return syncOf(useServerState(serverId));
}

export function useXrayDraft(serverId: string): XrayDraftView | undefined {
  const draft = useXrayStore((state) => state.drafts[serverId]);
  return draftView(draft, useServerState(serverId));
}

export function useXrayEditorConfig(serverId: string) {
  const draft = useXrayStore((state) => state.drafts[serverId]?.editor);
  const data = useServerState(serverId);
  return draft ?? editorFor(data);
}

/** 服务端已保存的高级设置，用于在设置页高亮与已保存版本的字段差异。 */
export function useXraySavedSettings(serverId: string) {
  return editorFor(useServerState(serverId)).settings;
}

export function useXrayRendered(serverId: string) {
  return renderedOf(useServerState(serverId));
}

export function useXrayLoaded(serverId: string) {
  return useServerState(serverId) !== undefined;
}

/** 已发布目标的配置文本，用于比较未发布编辑；不冒充实际运行快照。 */
export function useXraySnapshot(serverId: string, currentText: string) {
  const data = useServerState(serverId);
  const snapshot = data ? deriveSnapshot(data) : '';
  const sync = syncOf(data);
  if (snapshot) return snapshot;
  return sync.desired === sync.published && sync.published > 0 ? currentText : null;
}

/* ----------------------------------------------------------- list operations */

/** 列表增删改的便捷封装。 */
export function xrayActions(serverId: string, base?: number) {
  const update = (id: string, change: (config: XrayConfig) => XrayConfig) =>
    useXrayStore.getState().update(id, change, base);
  const upsert = <T extends { id: string }>(list: T[], item: T) =>
    list.some((entry) => entry.id === item.id)
      ? list.map((entry) => (entry.id === item.id ? item : entry))
      : [...list, item];
  /** 按拖拽后的顺序重排；只接受同一集合的排列，避免并发修改时丢项。 */
  const reorder = <T extends { id: string }>(list: T[], next: T[]) => {
    const ids = new Set(list.map((entry) => entry.id));
    if (next.length !== list.length || next.some((entry) => !ids.has(entry.id))) return list;
    const byId = new Map(list.map((entry) => [entry.id, entry]));
    return next.map((entry) => byId.get(entry.id) as T);
  };
  const move = <T extends { id: string }>(list: T[], id: string, delta: number) => {
    const index = list.findIndex((entry) => entry.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= list.length) return list;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };
  async function removeResource(
    scope: 'inbounds' | 'outbounds' | 'rules',
    id: string,
    change: (config: XrayConfig) => XrayConfig,
  ) {
    const revision = base ?? syncFor(serverId).desired;
    try {
      const configs = Object.fromEntries(
        Object.entries(useXrayStore.getState().drafts).map(([client, draft]) => [client, draft.editor]),
      );
      const error = await getResourceRemovalError(serverId, scope, id, { ...configs, [serverId]: configFor(serverId) });
      if (error) {
        toast.error(error);
        return false;
      }
    } catch (error) {
      toast.error(errorMessage(error, '引用检查失败，请重试'));
      return false;
    }
    return useXrayStore.getState().update(serverId, change, revision);
  }
  return {
    saveInbound: (item: XrayInbound) => update(serverId, (config) => editInbound(config, item)),
    removeInbound: (item: XrayInbound) =>
      removeResource('inbounds', item.id, (config) => ({
        ...config,
        inbounds: config.inbounds.filter((entry) => entry.id !== item.id),
      })),
    saveForward: (item: PortForward, options?: { silent?: boolean }) =>
      useXrayStore
        .getState()
        .update(serverId, (config) => ({ ...config, forwards: upsert(config.forwards ?? [], item) }), base, options),
    removeForward: (item: PortForward, options?: { silent?: boolean }) =>
      useXrayStore
        .getState()
        .update(
          serverId,
          (config) => ({ ...config, forwards: (config.forwards ?? []).filter((entry) => entry.id !== item.id) }),
          base,
          options,
        ),
    reorderForwards: (next: PortForward[]) =>
      update(serverId, (config) => ({ ...config, forwards: reorder(config.forwards ?? [], next) })),
    saveOutbound: (item: XrayOutbound) => update(serverId, (config) => editOutbound(config, item)),
    importOutbounds: (items: XrayOutbound[]) =>
      update(serverId, (config) => ({ ...config, outbounds: [...config.outbounds, ...items] })),
    removeOutbound: (item: XrayOutbound) =>
      removeResource('outbounds', item.id, (config) => ({
        ...config,
        outbounds: config.outbounds.filter((entry) => entry.id !== item.id),
      })),
    moveOutbound: (id: string, delta: number) =>
      update(serverId, (config) => ({ ...config, outbounds: move(config.outbounds, id, delta) })),
    reorderInbounds: (next: XrayInbound[]) =>
      update(serverId, (config) => ({ ...config, inbounds: reorder(config.inbounds, next) })),
    reorderOutbounds: (next: XrayOutbound[]) =>
      update(serverId, (config) => ({ ...config, outbounds: reorder(config.outbounds, next) })),
    reorderRules: (next: RoutingRule[]) =>
      update(serverId, (config) => ({ ...config, rules: reorder(config.rules, next) })),
    saveRule: (item: RoutingRule) => update(serverId, (config) => ({ ...config, rules: upsert(config.rules, item) })),
    removeRule: (item: RoutingRule) =>
      removeResource('rules', item.id, (config) => ({
        ...config,
        rules: config.rules.filter((entry) => entry.id !== item.id),
      })),
    moveRule: (id: string, delta: number) =>
      update(serverId, (config) => ({ ...config, rules: move(config.rules, id, delta) })),
    saveSettings: (settings: XraySettings) =>
      useXrayStore.getState().update(serverId, (config) => ({ ...config, settings }), base, { silent: true }),
  };
}

const onBeforeUnload = (event: BeforeUnloadEvent) => {
  if (Object.keys(useXrayStore.getState().drafts).length) {
    event.preventDefault();
    event.returnValue = '';
  }
};
if (typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload);
import.meta.hot?.dispose(() => {
  unsubscribeAuth();
  if (typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload);
});
