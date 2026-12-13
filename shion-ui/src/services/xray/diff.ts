import { getXrayResourceUsageApi } from '@/apis/xray';
import type { XrayConfig, XrayInbound } from '@/services/xray/types';

/** 行级差异（LCS）：配置文本通常几百行，O(n·m) 足够。 */
export type DiffLine = { kind: 'same' | 'add' | 'remove'; text: string; oldNo: number | null; newNo: number | null };

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  // lcs[i][j]：a[i..] 与 b[j..] 的最长公共子序列长度
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      lines.push({ kind: 'remove', text: a[i], oldNo: i + 1, newNo: null });
      i++;
    } else {
      lines.push({ kind: 'add', text: b[j], oldNo: null, newNo: j + 1 });
      j++;
    }
  }
  for (; i < n; i++) lines.push({ kind: 'remove', text: a[i], oldNo: i + 1, newNo: null });
  for (; j < m; j++) lines.push({ kind: 'add', text: b[j], oldNo: null, newNo: j + 1 });
  return lines;
}

/** 折叠未改动的长段：每处改动保留上下 context 行，其余计入 hidden。 */
export function collapseDiff(
  lines: DiffLine[],
  context = 3,
): (DiffLine | { kind: 'gap'; hidden: number; key: string })[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.kind === 'same') return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) keep[k] = true;
  });
  const out: (DiffLine | { kind: 'gap'; hidden: number; key: string })[] = [];
  let hidden = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (hidden) out.push({ kind: 'gap', hidden, key: `gap-${index}` });
      hidden = 0;
      out.push(line);
    } else hidden++;
  });
  if (hidden) out.push({ kind: 'gap', hidden, key: 'gap-end' });
  return out;
}

/** Summarize changed fields without serializing credentials or nested configuration. */
export function draftChanges(before: XrayConfig, after: XrayConfig) {
  const changes: string[] = [];
  const names = { inbounds: '入站', outbounds: '出站', rules: '路由' };
  for (const scope of ['inbounds', 'outbounds', 'rules'] as const) {
    const old = new Map((before[scope] ?? []).map((item) => [item.id, item]));
    const next = new Map((after[scope] ?? []).map((item) => [item.id, item]));
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const a = old.get(id),
        b = next.get(id),
        item = b ?? a;
      if (!item || JSON.stringify(a) === JSON.stringify(b)) continue;
      const label = 'tag' in item ? item.tag : item.name || id;
      const fields = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter(
        (key) =>
          JSON.stringify((a as unknown as Record<string, unknown>)?.[key]) !==
          JSON.stringify((b as unknown as Record<string, unknown>)?.[key]),
      );
      changes.push(`${names[scope]}「${label}」：${!a ? '新增' : !b ? '删除' : `修改 ${fields.join('、')}`}`);
    }
    if (
      [...old.keys()].join() !== [...next.keys()].join() &&
      [...old.keys()].every((id) => next.has(id)) &&
      old.size === next.size
    )
      changes.push(`${names[scope]}：调整顺序`);
  }
  const settings = Object.keys(after.settings).filter(
    (key) =>
      JSON.stringify(before.settings[key as keyof typeof before.settings]) !==
      JSON.stringify(after.settings[key as keyof typeof after.settings]),
  );
  if (settings.length) changes.push(`高级设置：${settings.join('、')}`);
  return changes;
}

function networks(item: XrayInbound): string[] {
  if (item.protocol === 'shadowsocks') return item.ss.network.split(',');
  if (
    item.protocol === 'hysteria' ||
    (['vless', 'vmess', 'trojan'].includes(item.protocol) &&
      (item.transport.network === 'kcp' ||
        (item.transport.network === 'xhttp' &&
          item.security === 'tls' &&
          item.tls.alpn.length === 1 &&
          item.tls.alpn[0] === 'h3')))
  )
    return ['udp'];
  return ['tcp'];
}

function addresses(listen: string) {
  if (!listen) return ['::'];
  if (listen.toLowerCase() === 'localhost') return ['127.0.0.1', '::1'];
  if (!listen.includes(':')) return [listen];
  try {
    const ip = new URL(`http://[${listen}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(ip);
    if (mapped) {
      const high = parseInt(mapped[1], 16),
        low = parseInt(mapped[2], 16);
      return [[high >> 8, high & 255, low >> 8, low & 255].join('.')];
    }
    return [ip];
  } catch {
    return [listen];
  }
}

function overlap(a: string, b: string) {
  return (
    a === b ||
    a === '::' ||
    b === '::' ||
    ((a === '0.0.0.0' || b === '0.0.0.0') && !a.includes(':') && !b.includes(':'))
  );
}

const label = (item: XrayInbound) => `入站 ${item.tag}`;
export function listenerConflict(item: XrayInbound, others: XrayInbound[]) {
  const listen = addresses(item.listen);
  const used = networks(item);
  for (const other of others) {
    if (other.port !== item.port || !other.enable) continue;
    const shared = networks(other).filter((n) => used.includes(n));
    if (shared.length && addresses(other.listen).some((b) => listen.some((a) => overlap(a, b)))) {
      return `${label(item)} 与 ${label(other)} 的 ${shared.join('/').toUpperCase()} 端口 ${item.port} 冲突`;
    }
  }
  return null;
}

export type ResourceScope = 'inbounds' | 'outbounds' | 'rules';

/** Include unsaved dependencies and disabled references in a shared editor draft. */
export function draftResourceUsages(
  clients: (XrayConfig & { id: string; name: string })[],
  clientId: string,
  scope: ResourceScope,
  id: string,
) {
  const config = clients.find((client) => client.id === clientId);
  const item = config?.[scope]?.find((entry) => entry.id === id);
  if (!config || !item) return [];
  const usages: string[] = [];
  const tag = 'tag' in item ? item.tag : '';
  for (const rule of config.rules) {
    if ((scope === 'inbounds' && rule.inboundTags.includes(tag)) || (scope === 'outbounds' && rule.outboundTag === tag))
      usages.push(`路由 ${rule.name || rule.id}`);
  }
  if (scope === 'outbounds') {
    const defaultTag = config.settings.defaultOutbound || config.outbounds.find((outbound) => outbound.enabled)?.tag;
    if (defaultTag === tag) usages.push('默认出站');
  }
  if (scope === 'inbounds') {
    const kind = 'inbound';
    for (const client of clients) {
      for (const owner of [...client.outbounds, ...client.rules]) {
        const refs = ['target' in owner ? owner.target : null, 'outboundTarget' in owner ? owner.outboundTarget : null];
        if (refs.some((ref) => ref?.clientId === clientId && ref.kind === kind && ref.resourceId === id))
          usages.push(`${client.name} / ${'tag' in owner ? owner.tag : owner.name || owner.id}`);
      }
    }
  }
  return usages;
}

/** 删除前的提示只作预检，保存事务仍会重新检查全部引用。 */
export async function getResourceRemovalError(
  clientId: string,
  scope: ResourceScope,
  id: string,
  drafts: Record<string, XrayConfig> = {},
) {
  const usage = await getXrayResourceUsageApi(clientId, scope, id);
  const details = [
    ...draftResourceUsages(
      Object.entries(drafts).map(([id, editor]) => ({ ...editor, id, name: `客户端 ${id}` })),
      clientId,
      scope,
      id,
    ),
    ...usage.resources
      .filter((item) => item.stage !== 'draft' || !drafts[item.client_id])
      .map(
        (v) =>
          `${v.client_id === clientId ? '本机' : `客户端 ${v.client_id}`} ${v.stage === 'published' ? '发布配置' : v.stage === 'authorization' ? '用户授权' : '编辑配置'}：${v.name}`,
      ),
    usage.plans.length ? `套餐：${usage.plans.map((v) => v.name).join('、')}` : '',
  ].filter(Boolean);
  return details.length ? `资源仍被引用，请先解除引用并发布；${details.join('；')}` : null;
}
