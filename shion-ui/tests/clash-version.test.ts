import { afterEach, expect, it, vi } from 'vitest';
import { updateSubscriptionApi, updateTemplateApi } from '@/apis/clash';
import { readStoredDraft, writeStoredDraft } from '@/pages/clash/editor/state/draft-storage';
import { createEditorStore } from '@/pages/clash/editor/state/store';
import { requestClient } from '@/utils/request';

vi.mock('@/utils/request', () => ({ requestClient: { patch: vi.fn(async () => ({ subscriptionInfo: {} })) } }));

afterEach(() => vi.unstubAllGlobals());

it('submits the original subscription and template edit versions', async () => {
  await updateSubscriptionApi('42', { expectedVersion: 3, name: 'updated' });
  await updateTemplateApi('43', { expectedVersion: 7, description: 'new' });
  expect(requestClient.patch).toHaveBeenCalledWith('/clash/subscriptions/42', { expectedVersion: 3, name: 'updated' });
  expect(requestClient.patch).toHaveBeenCalledWith('/clash/templates/43', { expectedVersion: 7, description: 'new' });
});

it('persists the draft base version and advances only on save acknowledgment', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { setItem: data.set.bind(data), getItem: data.get.bind(data) });
  const draft = { config: {}, nodes: [] };
  const subscription = { id: '42', name: 'x', version: 3, token: '', subscriptionUrl: '', autoUpdateInterval: null };
  const store = createEditorStore();
  store.getState().load(draft, subscription);
  const revision = store.getState().revision;
  store.getState().patchConfig({ allowLan: false });
  expect(writeStoredDraft('1', '42', draft, subscription.version)).toBe(true);
  expect(readStoredDraft('1', '42')?.serverVersion).toBe(3);
  store.getState().markSaved({ ...subscription, version: 4 }, revision);
  expect(store.getState().subscription?.version).toBe(4);
  expect(store.getState().dirty).toBe(true);
});
