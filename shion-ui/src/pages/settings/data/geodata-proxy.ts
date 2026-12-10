export interface GitHubProxyPreset {
  readonly id: string;
  readonly label: string;
  readonly prefix: string;
}

export const GITHUB_PROXIES: readonly GitHubProxyPreset[] = [
  { id: 'gh-proxy-org', label: 'gh-proxy.org', prefix: 'https://gh-proxy.org/' },
  { id: 'ghfast', label: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { id: 'gh-proxy-com', label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { id: 'ghproxy-net', label: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
];

export const DEFAULT_GITHUB_PROXY = GITHUB_PROXIES[0].prefix;

const HTTP_SCHEME = /^https?:\/\//i;

export function isGitHubUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!HTTP_SCHEME.test(trimmed)) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host.endsWith('.github.com') ||
      host === 'githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export function stripGitHubProxy(url: string): { prefix: string | null; rawUrl: string } {
  let current = url.trim();
  let matchedPrefix: string | null = null;
  while (current) {
    const lower = current.toLowerCase();
    const match = GITHUB_PROXIES.find((proxy) => lower.startsWith(proxy.prefix));
    if (!match) break;
    const rest = current.slice(match.prefix.length);
    if (!HTTP_SCHEME.test(rest)) break;
    matchedPrefix ??= match.prefix;
    current = rest;
  }
  return { prefix: matchedPrefix, rawUrl: current };
}

export function rewriteGeoUrlWithProxy(url: string, prefix: string | null): string {
  const trimmed = url.trim();
  if (!trimmed) return url;
  const { rawUrl } = stripGitHubProxy(trimmed);
  if (!isGitHubUrl(rawUrl)) return url;
  return prefix ? `${prefix}${rawUrl}` : rawUrl;
}

export interface GeoProxyState {
  hasGitHubUrl: boolean;
  activePrefix: string | null;
  mixed: boolean;
  detectedPrefix: string | null;
}

export function inspectGeoProxyState(urls: readonly string[]): GeoProxyState {
  const entries = urls.map((url) => stripGitHubProxy(url)).filter(({ rawUrl }) => isGitHubUrl(rawUrl));

  if (entries.length === 0) {
    return { hasGitHubUrl: false, activePrefix: null, mixed: false, detectedPrefix: null };
  }

  const prefixes = new Set(entries.map((entry) => entry.prefix));
  const detectedPrefix = entries.find((entry) => entry.prefix !== null)?.prefix ?? null;

  if (prefixes.size === 1) {
    const only = entries[0].prefix;
    return { hasGitHubUrl: true, activePrefix: only, mixed: false, detectedPrefix };
  }

  return { hasGitHubUrl: true, activePrefix: null, mixed: true, detectedPrefix };
}

export function proxyLabel(prefix: string | null): string {
  return GITHUB_PROXIES.find((proxy) => proxy.prefix === prefix)?.label ?? '直连';
}
