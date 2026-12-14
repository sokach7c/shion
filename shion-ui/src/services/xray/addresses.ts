import ipaddr from 'ipaddr.js';

const cloudflareNetworks = `
  173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18
  108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17
  162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 1.1.1.0/24 1.0.0.0/24
  2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32
`
  .trim()
  .split(/\s+/)
  .map((cidr) => ipaddr.parseCIDR(cidr));

const cloudflareDomains = `
  cloudflare.com cloudflare.net cloudflare-dns.com cloudflare-ech.com cloudflare-ipfs.com
  cloudflareclient.com cloudflareinsights.com cloudflareok.com cloudflareportal.com cloudflarepreview.com
  cloudflarestatus.com cloudflarestorage.com cf-ipfs.com cfargotunnel.com cfcdn.club cftest5.cn cftest6.cn
  cftest7.com cftest8.com one.one.one.one workers.dev pages.dev trycloudflare.com r2.dev pacloudflare.com warp.plus
`
  .trim()
  .split(/\s+/);

const privateDomains = [
  'lan',
  'localdomain',
  'example',
  'invalid',
  'localhost',
  'test',
  'local',
  'home.arpa',
  'internal',
];

function matchesDomain(host: string, domains: string[]) {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function parseIP(host: string) {
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!ipaddr.IPv4.isValidFourPartDecimal(address) && !ipaddr.IPv6.isValid(address)) return null;
  return ipaddr.process(address);
}

export function isPrivateAddress(address: string) {
  const host = address.trim().toLowerCase();
  const ip = parseIP(host);
  if (ip) return !host.includes('%') && ['private', 'uniqueLocal', 'loopback', 'linkLocal'].includes(ip.range());
  const domain = host.replace(/\.$/, '');
  return matchesDomain(domain, privateDomains) || /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(domain);
}

export function isCloudflare(address: string) {
  const host = address.trim().toLowerCase().replace(/\.+$/, '');
  const ip = parseIP(host);
  if (!ip) return matchesDomain(host, cloudflareDomains);
  return cloudflareNetworks.some(([network, bits]) => ip.kind() === network.kind() && ip.match(network, bits));
}

export function realityTargetHost(target: string) {
  const match = /^(?:\[([a-f\d:.]+)\]|([^\s:[\]/?#@]+)):(\d{1,5})$/i.exec(target);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) return null;
  if (match[1] && !ipaddr.IPv6.isValid(match[1])) return null;
  return match[1] ?? match[2];
}
