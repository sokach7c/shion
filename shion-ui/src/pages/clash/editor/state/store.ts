import { create } from 'zustand';
import type { ClashConfig, ClashNode } from '@/apis/clash';

export type Draft = { config: ClashConfig; nodes: ClashNode[] };

export type EditingSubscription = {
  id: string;
  version: number;
  name: string;
  token: string;
  subscriptionUrl: string;
  autoUpdateInterval: number | null;
};

export type SourceStatus = {
  importing?: boolean;
  error?: string;
  errorCategory?: string;
  httpStatus?: number;
  failedAt?: number;
  importedAt?: number;
};

const HISTORY_LIMIT = 50;

type EditorState = Draft & {
  /** 草稿每次变化递增，用于触发预览与规则列表刷新 */
  revision: number;
  dirty: boolean;
  past: Draft[];
  future: Draft[];
  subscription: EditingSubscription | null;
  sourceStatus: Record<string, SourceStatus>;
  /** 区分不同草稿，避免异步导入结果写入另一个订阅 */
  session: number;
};

type EditorActions = {
  load: (draft: Draft, subscription: EditingSubscription | null) => void;
  /** 修改草稿；默认记入撤销历史 */
  update: (recipe: (draft: Draft) => Partial<Draft>, options?: { history?: boolean }) => void;
  patchConfig: (patch: Partial<ClashConfig>) => void;
  undo: () => void;
  redo: () => void;
  setSourceStatus: (id: string, status: SourceStatus) => void;
  markSaved: (subscription: EditingSubscription, revision?: number) => void;
};

export function createEditorStore(config: ClashConfig = {}) {
  return create<EditorState & EditorActions>()((set, get) => ({
    config,
    nodes: [],
    revision: 0,
    dirty: false,
    past: [],
    future: [],
    subscription: null,
    sourceStatus: {},
    session: 0,
    load: (draft, subscription) =>
      set((state) => ({
        ...draft,
        subscription,
        session: state.session + 1,
        revision: state.revision + 1,
        dirty: false,
        past: [],
        future: [],
        sourceStatus: {},
      })),
    update: (recipe, options) => {
      const state = get();
      const current = { config: state.config, nodes: state.nodes };
      const patch = recipe(current);
      const next = { config: patch.config ?? state.config, nodes: patch.nodes ?? state.nodes };
      if (next.config === state.config && next.nodes === state.nodes) return;
      set({
        ...next,
        revision: state.revision + 1,
        dirty: true,
        future: [],
        ...(options?.history === false ? {} : { past: [...state.past, current].slice(-HISTORY_LIMIT) }),
      });
    },
    patchConfig: (patch) => get().update(({ config }) => ({ config: { ...config, ...patch } })),
    undo: () => {
      const state = get();
      const previous = state.past.at(-1);
      if (!previous) return;
      set({
        ...previous,
        past: state.past.slice(0, -1),
        future: [{ config: state.config, nodes: state.nodes }, ...state.future],
        revision: state.revision + 1,
        dirty: true,
      });
    },
    redo: () => {
      const state = get();
      const next = state.future[0];
      if (!next) return;
      set({
        ...next,
        past: [...state.past, { config: state.config, nodes: state.nodes }],
        future: state.future.slice(1),
        revision: state.revision + 1,
        dirty: true,
      });
    },
    setSourceStatus: (id, status) => set((state) => ({ sourceStatus: { ...state.sourceStatus, [id]: status } })),
    markSaved: (subscription, revision) =>
      set((state) => ({ subscription, dirty: revision !== undefined && revision !== state.revision })),
  }));
}

export const useEditorStore = createEditorStore();
