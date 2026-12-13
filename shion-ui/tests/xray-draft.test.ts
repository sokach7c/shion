import { afterEach, expect, it } from 'vitest';
import { editorFromDto, editorToDto, type XrayVersionState } from '@/apis/xray';
import { queryClient } from '@/lib/query-client';
import { cleanFilter } from '@/services/plans/model';
import { listenerConflict } from '@/services/xray/diff';
import { buildOutbound } from '@/services/xray/generate';
import {
  createInbound,
  createOutbound,
  userAuthorizedInbound,
  validateInbound,
  validateOutbound,
} from '@/services/xray/model';
import { draftFor, useXrayStore } from '@/services/xray/store';
import { defaultXrayConfig } from '@/services/xray/types';
import { useAuthStore } from '@/stores/auth';

it('defaults historical and new inbounds to off and validates source filters', () => {
  const inbound = createInbound('vmess', [], false);
  inbound.port = 443;
  expect(inbound.ipFilter).toEqual({ mode: 'off', entries: [] });
  delete inbound.ipFilter;
  expect(userAuthorizedInbound(inbound).ipFilter).toEqual({ mode: 'off', entries: [] });
  expect(validateInbound(inbound, [])).toBeNull();
  inbound.ipFilter = { mode: 'allow', entries: ['  '] };
  expect(validateInbound(inbound, [])).toMatchObject({ field: 'ipFilter', message: expect.stringContaining('白名单') });
  inbound.ipFilter = { mode: 'deny', entries: Array(257).fill('geoip:cn') };
  expect(validateInbound(inbound, [])).toMatchObject({ field: 'ipFilter', message: expect.stringContaining('256') });
  expect(cleanFilter({ mode: 'off', entries: ['geoip:cn'] })).toEqual({ mode: 'off', entries: [] });
});

it('round-trips mixed inbound source entries through the editor DTO', () => {
  const inbound = createInbound('vmess', [], false);
  inbound.port = 443;
  inbound.ipFilter = cleanFilter({ mode: 'allow', entries: [' 192.0.2.1 ', '', '2001:db8::/32', 'geoip:cn'] });
  expect(validateInbound(inbound, [])).toBeNull();
  const editor = { ...defaultXrayConfig(), inbounds: [inbound] };
  const dto = editorToDto(editor);
  expect(dto.inbounds[0].ip_filter).toEqual({ mode: 'allow', entries: ['192.0.2.1', '2001:db8::/32', 'geoip:cn'] });
  expect(editorFromDto(dto)).toEqual(editor);
});

it('previews flat credentials and protocol-specific multiplex settings', () => {
  const outbound = createOutbound('vmess', []);
  outbound.address = 'example.org';
  outbound.mux.enabled = true;
  const preview = buildOutbound(outbound);
  expect(preview).not.toHaveProperty('mux');
  expect(preview.settings).toMatchObject({
    address: 'example.org',
    id: outbound.secret,
    multiplex: { concurrency: 8 },
  });
  const http = createOutbound('http', []);
  http.username = 'test';
  http.secret = 'example';
  expect(buildOutbound(http).settings).toMatchObject({ user: 'test', pass: 'example' });
  http.mux.enabled = true;
  expect(validateOutbound(http, [])?.field).toBe('mux');
});

it('detects UDP collisions only for exclusive XHTTP h3 ALPN', () => {
  const inbound = createInbound('vmess', [], false);
  const udp = createInbound('hysteria', [], false);
  inbound.port = udp.port = 443;
  inbound.transport.network = 'xhttp';
  inbound.security = 'tls';
  inbound.tls.alpn = ['h3'];
  expect(listenerConflict(inbound, [udp])).toContain('UDP');
  inbound.tls.alpn.push('h2');
  expect(listenerConflict(inbound, [udp])).toBeNull();
});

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
