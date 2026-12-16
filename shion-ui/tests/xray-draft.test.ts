import { afterEach, expect, it } from 'vitest';
import { editorFromDto, editorToDto, type XrayVersionState } from '@/apis/xray';
import { queryClient } from '@/lib/query-client';
import type { ClientAsset } from '@/services/clients/model';
import { cleanFilter } from '@/services/plans/model';
import { listenerConflict } from '@/services/xray/diff';
import { buildOutbound, generateConfig, inboundOptions } from '@/services/xray/generate';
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

it('defaults new nodes to local DNS first, dual-stack IPv4-preferred outbound, IPIfNonMatch routing and an eight-second handshake', () => {
  const { json } = generateConfig(defaultXrayConfig());
  expect(json.dns).toMatchObject({
    queryStrategy: 'UseIP',
    servers: ['localhost', 'https+local://1.1.1.1/dns-query'],
  });
  expect(json.routing).toMatchObject({ domainStrategy: 'IPIfNonMatch' });
  expect(json.outbounds).toContainEqual(
    expect.objectContaining({ tag: 'direct', streamSettings: { sockopt: { domainStrategy: 'UseIPv4v6' } } }),
  );
  expect(json.policy).toHaveProperty('levels.0.handshake', 8);
  expect(createInbound('vless', [], true).sniffing).toMatchObject({
    enabled: true,
    destOverride: ['http', 'tls', 'quic'],
    routeOnly: true,
  });
});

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

it('preserves route-only inbounds in drafts and excludes them from plan selection', () => {
  const inbound = createInbound('vmess', [], false);
  inbound.port = 443;
  expect(inbound.forbidDirectUse).toBe(false);
  delete inbound.forbidDirectUse;
  expect(userAuthorizedInbound(inbound).forbidDirectUse).toBe(false);
  const editor = { ...defaultXrayConfig(), inbounds: [{ ...inbound, forbidDirectUse: true }] };
  const dto = editorToDto(editor);
  expect(dto.inbounds[0].forbid_direct_use).toBe(true);
  const saved = editorFromDto(dto);
  expect(userAuthorizedInbound(saved.inbounds[0]).forbidDirectUse).toBe(true);
  const client = { id: '1', name: 'Tokyo', enabled: true, domain: 'example.org' } as ClientAsset;
  const [option] = inboundOptions(client, { ...baseline(1), editor: saved });
  expect(option.enabled).toBe(true);
  expect(option.authError).toBeTruthy();
  expect(generateConfig(saved).json.inbounds).toEqual(generateConfig({ ...editor, inbounds: [inbound] }).json.inbounds);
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

it.each(['vless', 'vmess'] as const)('previews %s mux at outbound level', (protocol) => {
  const outbound = createOutbound(protocol, []);
  outbound.address = 'example.org';
  expect(buildOutbound(outbound)).not.toHaveProperty('mux');
  outbound.mux.enabled = true;
  const preview = buildOutbound(outbound);
  expect(preview.mux).toEqual({ enabled: true, concurrency: 8 });
  expect(preview.settings).toMatchObject({ address: 'example.org', id: outbound.secret });
  expect(preview.settings).not.toHaveProperty('multiplex');
});

it('previews flat HTTP credentials and rejects mux', () => {
  const http = createOutbound('http', []);
  http.username = 'test';
  http.secret = 'example';
  expect(buildOutbound(http).settings).toMatchObject({ user: 'test', pass: 'example' });
  http.mux.enabled = true;
  expect(validateOutbound(http, [])?.field).toBe('mux');
});

it('uses the kernel spelling of logLevel and probeURL in the preview', () => {
  const config = defaultXrayConfig();
  config.settings.observatory.enabled = true;
  const { json } = generateConfig(config);
  expect(json.log).toHaveProperty('logLevel', config.settings.logLevel);
  expect(json.log).not.toHaveProperty('loglevel');
  expect(json.observatory).toHaveProperty('probeURL', config.settings.observatory.probeUrl);
  expect(json.observatory).not.toHaveProperty('probeUrl');
});

it.each(['example.org', '8.8.8.8', '192.0.2.1', '2001:4860::1', '::ffff:8.8.8.8'])(
  'requires TLS or REALITY for VLESS to %s',
  (address) => {
    const outbound = createOutbound('vless', []);
    outbound.address = address;
    expect(validateOutbound(outbound, [])).toMatchObject({
      field: 'security',
      message: expect.stringContaining('TLS 或 REALITY'),
    });
    outbound.security = 'tls';
    expect(validateOutbound(outbound, [])).toBeNull();
    outbound.security = 'reality';
    outbound.reality.publicKey = 'A'.repeat(43);
    expect(validateOutbound(outbound, [])).toBeNull();
  },
);

it.each([
  'localhost',
  'router',
  'a.local',
  'a.LAN.',
  'a.internal',
  'a.home.arpa',
  '10.0.0.1',
  '192.168.1.1',
  '172.31.0.1',
  '127.0.0.1',
  '169.254.1.2',
  '::1',
  '[fd00::1]',
  'fe80::1',
  '::ffff:10.0.0.1',
])('accepts local plaintext VLESS to %s', (address) => {
  const outbound = createOutbound('vless', []);
  outbound.address = address;
  expect(validateOutbound(outbound, [])).toBeNull();
});

it.each([
  'cloudflare.com',
  'www.CloudFlare.COM.',
  'foo.workers.dev',
  'one.one.one.one',
  '1.1.1.1',
  '104.16.1.1',
  '[2606:4700:4700::1111]',
  '[2a06:98c7:ffff::1]',
  '[::ffff:104.16.0.1]',
  '[::ffff:6810:1]',
])('rejects Cloudflare in both REALITY target and serverNames for %s', (host) => {
  const inbound = createInbound('vless', [], false);
  inbound.port = 443;
  inbound.reality.target = `${host}:443`;
  inbound.reality.serverNames = ['example.org'];
  const error = { field: 'security', message: expect.stringContaining('Cloudflare') };
  expect(validateInbound(inbound, [])).toMatchObject(error);
  inbound.reality.target = 'example.org:443';
  for (const name of [host, host.replace(/^\[|\]$/g, '')]) {
    inbound.reality.serverNames = ['example.org', name];
    expect(validateInbound(inbound, [])).toMatchObject(error);
  }
});

it.each(['notcloudflare.com', '104.28.0.1', '[2a06:98c8::1]', '[2001:db8::1]'])(
  'accepts unrelated REALITY target %s',
  (host) => {
    const inbound = createInbound('vless', [], false);
    inbound.port = 443;
    inbound.reality.target = `${host}:443`;
    inbound.reality.serverNames = ['cloudflare.com.example.org'];
    expect(validateInbound(inbound, [])).toBeNull();
  },
);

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
