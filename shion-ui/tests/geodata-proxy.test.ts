import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GITHUB_PROXY,
  inspectGeoProxyState,
  isGitHubUrl,
  proxyLabel,
  rewriteGeoUrlWithProxy,
  stripGitHubProxy,
} from '@/pages/settings/data/geodata-proxy';

const GEOIP = 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat';
const GEOSITE = 'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geosite.dat';
const CUSTOM = 'https://mirror.example.com/GeoLite2-City.mmdb';

describe('geodata GitHub proxy rewriting', () => {
  it('recognizes github.com and githubusercontent.com URLs only', () => {
    expect(isGitHubUrl(GEOIP)).toBe(true);
    expect(isGitHubUrl(GEOSITE)).toBe(true);
    expect(isGitHubUrl(CUSTOM)).toBe(false);
    expect(isGitHubUrl('https://evil-github.com/geoip.dat')).toBe(false);
    expect(isGitHubUrl('')).toBe(false);
  });

  it('adds, switches, and strips known proxy prefixes cleanly', () => {
    const proxied = rewriteGeoUrlWithProxy(GEOIP, DEFAULT_GITHUB_PROXY);
    expect(proxied).toBe(`https://gh-proxy.org/${GEOIP}`);

    const switched = rewriteGeoUrlWithProxy(proxied, 'https://ghfast.top/');
    expect(switched).toBe(`https://ghfast.top/${GEOIP}`);

    const restored = rewriteGeoUrlWithProxy(switched, null);
    expect(restored).toBe(GEOIP);

    // Case-insensitive & nested known prefixes still unwrap cleanly.
    expect(stripGitHubProxy(`https://GH-PROXY.ORG/https://ghfast.top/${GEOIP}`)).toEqual({
      prefix: 'https://gh-proxy.org/',
      rawUrl: GEOIP,
    });
  });

  it('leaves empty and non-GitHub URLs untouched', () => {
    expect(rewriteGeoUrlWithProxy('', DEFAULT_GITHUB_PROXY)).toBe('');
    expect(rewriteGeoUrlWithProxy(CUSTOM, DEFAULT_GITHUB_PROXY)).toBe(CUSTOM);
    expect(rewriteGeoUrlWithProxy(CUSTOM, null)).toBe(CUSTOM);
  });

  it('inspects unified, direct, mixed, and non-GitHub proxy states', () => {
    expect(inspectGeoProxyState([GEOIP, GEOSITE, CUSTOM])).toEqual({
      hasGitHubUrl: true,
      activePrefix: null,
      mixed: false,
      detectedPrefix: null,
    });

    expect(
      inspectGeoProxyState([`https://gh-proxy.org/${GEOIP}`, `https://gh-proxy.org/${GEOSITE}`, CUSTOM, '']),
    ).toEqual({
      hasGitHubUrl: true,
      activePrefix: 'https://gh-proxy.org/',
      mixed: false,
      detectedPrefix: 'https://gh-proxy.org/',
    });

    expect(inspectGeoProxyState([`https://ghfast.top/${GEOIP}`, GEOSITE])).toEqual({
      hasGitHubUrl: true,
      activePrefix: null,
      mixed: true,
      detectedPrefix: 'https://ghfast.top/',
    });

    expect(inspectGeoProxyState([CUSTOM, ''])).toEqual({
      hasGitHubUrl: false,
      activePrefix: null,
      mixed: false,
      detectedPrefix: null,
    });

    expect(proxyLabel('https://gh-proxy.org/')).toBe('gh-proxy.org');
    expect(proxyLabel(null)).toBe('直连');
  });
});
