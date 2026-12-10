import { afterEach, expect, it } from 'vitest';
import type { XrayVersionState } from '@/apis/xray';
import { queryClient } from '@/lib/query-client';
import { draftFor, useXrayStore } from '@/services/xray/store';
import { defaultXrayConfig } from '@/services/xray/types';
import { useAuthStore } from '@/stores/auth';

const baseline = (latest: number) =>
  ({
    latest,
    editor: defaultXrayConfig(),
    publication: null,
    runningVersion: 0,
    cachedVersion: 0,
  }) as unknown as XrayVersionState;
afterEach(() => {
  useXrayStore.setState({ drafts: {}, busy: {} });
  queryClient.clear();
});
it('derives conflicts synchronously from current server data without mutating the local draft', () => {
  useXrayStore.getState().hydrate('client', baseline(1));
  useXrayStore.getState().update('client', (config) => ({ ...config, settings: { ...config.settings, connIdle: 99 } }));
  const draft = useXrayStore.getState().drafts.client;
  expect(draftFor('client')?.conflict).toBe(false);
  useXrayStore.getState().hydrate('client', baseline(2));
  expect(draftFor('client')?.conflict).toBe(true);
  expect(useXrayStore.getState().drafts.client).toBe(draft);
  expect(useXrayStore.getState().update('client', (config) => config)).toBe(false);
  useXrayStore.getState().hydrate('client', baseline(1));
  expect(draftFor('client')?.conflict).toBe(false);
});
it('clears in-memory Xray drafts when the auth generation changes', () => {
  useXrayStore.getState().hydrate('client', baseline(1));
  useXrayStore.getState().update('client', (config) => ({ ...config, settings: { ...config.settings, connIdle: 99 } }));
  useAuthStore.getState().forget('expired');
  expect(draftFor('client')).toBeUndefined();
});
