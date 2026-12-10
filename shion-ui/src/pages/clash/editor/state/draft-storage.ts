import type { Draft } from '@/pages/clash/editor/state/store';
import { draftKey } from '@/services/clash/stored-drafts';

type StoredDraft = { version: 1; draft: Draft; serverUpdatedAt: string | null };

export function clearStoredDraft(userId: string, id: string | null) {
  try {
    sessionStorage.removeItem(draftKey(userId, id));
  } catch {
    /* 存储被禁用时仍可编辑 */
  }
}

export function readStoredDraft(userId: string, id: string | null): StoredDraft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(draftKey(userId, id)) ?? 'null') as StoredDraft | null;
    if (
      value?.version !== 1 ||
      !value.draft?.config ||
      typeof value.draft.config !== 'object' ||
      Array.isArray(value.draft.config) ||
      !Array.isArray(value.draft.nodes)
    )
      return null;
    if (!value.draft.nodes.every((node) => node && typeof node.name === 'string' && typeof node.type === 'string'))
      return null;
    return value;
  } catch {
    return null;
  }
}

export function writeStoredDraft(userId: string, id: string | null, draft: Draft, serverUpdatedAt: string | null) {
  try {
    sessionStorage.setItem(
      draftKey(userId, id),
      JSON.stringify({ version: 1, draft, serverUpdatedAt } satisfies StoredDraft),
    );
    return true;
  } catch {
    return false;
  }
}
