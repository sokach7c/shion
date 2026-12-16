import { afterEach, expect, it, vi } from 'vitest';
import { updateSubscriptionApi, updateTemplateApi } from '@/apis/clash';
import {
  applyMyInboundsExport,
  collectImportedInboundKeys,
  MY_SUBSCRIPTION_SOURCE_TAG,
  myInboundsSourceId,
} from '@/pages/clash/editor/nodes/my-inbounds';
import { sourceDisplayLabel } from '@/pages/clash/editor/nodes/sources-panel';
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

it('merges selected my-inbounds into a single YAML source named 我的订阅 and consolidates legacy rows', () => {
  const initial = {
    config: { sources: [{ id: 'src_blank', type: 'url' as const, content: '' }] },
    nodes: [],
  };
  const first = applyMyInboundsExport(initial, '1', {
    keys: ['10:in1', '10:in2'],
    content: 'proxies:\n  - name: JP\n  - name: US\n',
  });
  expect(first.sourceId).toBe(myInboundsSourceId('1'));
  expect(first.patch.config?.sources).toHaveLength(1);
  const merged = first.patch.config?.sources?.[0];
  expect(merged).toMatchObject({
    id: 'my-inbounds:1',
    type: 'yaml',
    tag: MY_SUBSCRIPTION_SOURCE_TAG,
    nameTemplate: '{name}',
    inboundKeys: ['10:in1', '10:in2'],
  });
  expect(sourceDisplayLabel('yaml', merged?.tag, 2, 3)).toBe('我的订阅');
  expect(sourceDisplayLabel('yaml', undefined, 2, 3)).toBe('YAML 配置 #2');
  expect([...collectImportedInboundKeys(first.patch.config?.sources, '1')]).toEqual(['10:in1', '10:in2']);

  // Updating in place preserves position alongside other sources and consolidates legacy per-inbound rows.
  const withLegacy = {
    config: {
      sources: [
        { id: 'src_ext', type: 'url' as const, content: 'https://example.com/sub' },
        { id: 'my-inbound:1:10:in1', type: 'yaml' as const, content: 'proxies:\n  - name: JP\n' },
        { id: 'my-inbound:1:10:in2', type: 'yaml' as const, content: 'proxies:\n  - name: US\n' },
      ],
    },
    nodes: [
      { name: 'Ext', type: 'ss', _sourceIds: ['src_ext'] },
      { name: 'JP', type: 'vless', _sourceIds: ['my-inbound:1:10:in1'] },
    ],
  };
  expect([...collectImportedInboundKeys(withLegacy.config.sources, '1')]).toEqual(['10:in1', '10:in2']);
  const updated = applyMyInboundsExport(withLegacy, '1', {
    keys: ['10:in1', '10:in3'],
    content: 'proxies:\n  - name: JP\n  - name: SG\n',
  });
  expect(updated.patch.config?.sources?.map((s) => s.id)).toEqual(['src_ext', 'my-inbounds:1']);
  expect(updated.patch.config?.sources?.[1].inboundKeys).toEqual(['10:in1', '10:in3']);
  expect(updated.patch.nodes?.map((n) => n.name)).toEqual(['Ext']);
});
