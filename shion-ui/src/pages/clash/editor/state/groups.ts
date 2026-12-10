import type {
  ClashConfig,
  ClashMeta,
  GroupListener,
  GroupType,
  LoadBalanceStrategy,
  MemberRef,
  ModuleRule,
  ProxyModule,
  RuleTarget,
} from '@/apis/clash';
import { enabledModules, moduleDisplayName, newId } from '@/pages/clash/editor/state/sources';

export const typeLabels: Record<GroupType, string> = {
  select: '手动选择',
  'url-test': '自动测速',
  fallback: '故障切换',
  'load-balance': '负载均衡',
  'direct-first': '直连优先',
  'reject-first': '拦截优先',
};

export const strategyLabels: Record<LoadBalanceStrategy, string> = {
  'consistent-hashing': '稳定分配',
  'round-robin': '轮询均摊',
  'sticky-sessions': '会话保持',
};

export function groupTypeLabel(type: GroupType, strategy?: LoadBalanceStrategy) {
  return type === 'load-balance'
    ? `${typeLabels[type]} / ${strategyLabels[strategy ?? 'consistent-hashing']}`
    : typeLabels[type];
}

export type NameDraft = { emoji: string; name: string };

const LEADING_EMOJI = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*|\p{Regional_Indicator}{2})\s*/u;

/** “🇺🇸 美国中转” → { emoji, name } */
export function parseNameDraft(raw: string, fallbackEmoji = '🧩'): NameDraft {
  const match = raw.trim().match(LEADING_EMOJI);
  if (match) return { emoji: match[1], name: raw.trim().slice(match[0].length).trim() };
  return { emoji: fallbackEmoji, name: raw.trim() };
}

export function buildName(draft: NameDraft) {
  const name = draft.name.trim();
  if (!name) return '';
  return draft.emoji.trim() ? `${draft.emoji.trim()} ${name}` : name;
}

export type ListenerTarget = GroupListener['target'];

export function findListener(listeners: GroupListener[] | undefined, target: ListenerTarget) {
  return listeners?.find((l) => l.target.kind === target.kind && l.target.id === target.id);
}

/** 设置或移除某个分组的监听端口 */
export function withListener(
  listeners: GroupListener[] | undefined,
  target: ListenerTarget,
  next: { port: number; allowLan: boolean } | null,
): GroupListener[] {
  const rest = (listeners ?? []).filter((l) => !(l.target.kind === target.kind && l.target.id === target.id));
  if (!next) return rest;
  const current = findListener(listeners, target);
  return [
    ...rest,
    {
      id: current?.id ?? newId('lsn_'),
      target,
      port: next.port,
      ...(next.allowLan ? { allowLan: true as const } : {}),
    },
  ];
}

export function memberKey(member: MemberRef) {
  if (member.kind === 'node') return `node:${member.name}`;
  if (member.kind === 'module' || member.kind === 'custom') return `${member.kind}:${member.id}`;
  return member.kind;
}

/** 排序可见成员时，暂被全局过滤的节点保留原位置。 */
export function mergeMemberOrder(current: MemberRef[] | undefined, visible: MemberRef[], preserved: Set<string>) {
  const used = new Set<string>();
  const rest = visible.filter((member) => !preserved.has(memberKey(member)));
  const merged: MemberRef[] = [];
  let index = 0;
  const append = (member: MemberRef | undefined) => {
    if (!member || used.has(memberKey(member))) return;
    used.add(memberKey(member));
    merged.push(member);
  };
  for (const member of current ?? []) append(preserved.has(memberKey(member)) ? member : rest[index++]);
  for (; index < rest.length; index++) append(rest[index]);
  return merged;
}

export function cycleCreatingGroups(groups: { name: string; proxies: string[] }[], target: string) {
  const edges = new Map(groups.map((group) => [group.name, group.proxies]));
  const blocked = new Set<string>();
  for (const group of groups) {
    const pending = [group.name];
    const visited = new Set<string>();
    while (pending.length) {
      const name = pending.pop();
      if (!name || visited.has(name)) continue;
      if (name === target) {
        blocked.add(group.name);
        break;
      }
      visited.add(name);
      pending.push(...(edges.get(name) ?? []).filter((value) => edges.has(value)));
    }
  }
  return blocked;
}

/** 与后端 module_rule_key 一致 */
export function moduleRuleKey(moduleId: string, ruleId: string) {
  return `module:${moduleId}:${ruleId}`;
}

export function parseModuleRuleKey(key: string): { moduleId: string; ruleId: string } | null {
  const match = key.match(/^module:([^:]+):(.+)$/);
  return match ? { moduleId: match[1], ruleId: match[2] } : null;
}

export function sameTarget(a: RuleTarget | undefined, b: RuleTarget | undefined) {
  if (!a || !b) return false;
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.kind === b.kind && a.id === b.id;
}

/** 分组是否参与生成：已启用且未被隐藏 */
export function activeModuleIds(config: ClashConfig, meta: ClashMeta | undefined) {
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  return enabledModules(config, meta).filter((id) => !hidden.has(id));
}

export type EffectiveRule = ModuleRule & { key: string; sourceModuleId: string; kind: 'own' | 'moved-in' | 'rule-set' };

/** 一个内置分组当前实际承载的规则集：自身未移走的规则 + 从其它分组移入的规则 + 指向它的自定义规则集 */
export function moduleEffectiveRules(
  module: ProxyModule,
  config: ClashConfig,
  meta: ClashMeta | undefined,
): EffectiveRule[] {
  const edits = config.builtinRuleEdits ?? {};
  const self = { kind: 'module' as const, id: module.id };
  const own = module.rules
    .filter((rule) => {
      const edit = edits[moduleRuleKey(module.id, rule.id)];
      return edit?.enabled !== false && (!edit?.target || sameTarget(edit.target, self));
    })
    .map((rule) => ({
      ...rule,
      key: moduleRuleKey(module.id, rule.id),
      sourceModuleId: module.id,
      kind: 'own' as const,
    }));
  const movedIn: EffectiveRule[] = [];
  for (const [key, edit] of Object.entries(edits)) {
    if (edit?.enabled === false || !sameTarget(edit?.target, self)) continue;
    const parsed = parseModuleRuleKey(key);
    if (!parsed || parsed.moduleId === module.id) continue;
    const rule = meta?.modules.find((m) => m.id === parsed.moduleId)?.rules.find((r) => r.id === parsed.ruleId);
    if (rule) movedIn.push({ ...rule, key, sourceModuleId: parsed.moduleId, kind: 'moved-in' });
  }
  const ruleSets = (config.customRuleSets ?? [])
    .filter((set) => sameTarget(set.target, self))
    .map((set) => ({
      id: set.id,
      name: set.name,
      behavior: set.behavior,
      path: set.path,
      noResolve: set.noResolve,
      key: `ruleset:${set.id}`,
      sourceModuleId: module.id,
      kind: 'rule-set' as const,
    }));
  return [...own, ...movedIn, ...ruleSets];
}

/** 自定义分组承载的规则集：从内置分组移入的规则 + 指向它的自定义规则集 */
export function customEffectiveRules(
  groupId: string,
  config: ClashConfig,
  meta: ClashMeta | undefined,
): EffectiveRule[] {
  const self = { kind: 'custom' as const, id: groupId };
  const movedIn: EffectiveRule[] = [];
  for (const [key, edit] of Object.entries(config.builtinRuleEdits ?? {})) {
    if (edit?.enabled === false || !sameTarget(edit?.target, self)) continue;
    const parsed = parseModuleRuleKey(key);
    const rule =
      parsed && meta?.modules.find((m) => m.id === parsed.moduleId)?.rules.find((r) => r.id === parsed.ruleId);
    if (parsed && rule) movedIn.push({ ...rule, key, sourceModuleId: parsed.moduleId, kind: 'moved-in' });
  }
  const ruleSets = (config.customRuleSets ?? [])
    .filter((set) => sameTarget(set.target, self))
    .map((set) => ({
      id: set.id,
      name: set.name,
      behavior: set.behavior,
      path: set.path,
      noResolve: set.noResolve,
      key: `ruleset:${set.id}`,
      sourceModuleId: '',
      kind: 'rule-set' as const,
    }));
  return [...movedIn, ...ruleSets];
}

export type DisplayGroup = {
  id: string;
  name: string;
  emoji: string;
  groupType: string;
  strategy?: string;
  category: string;
  rules: { id: string; name: string; behavior: string }[];
  dialer?: { relayNodes: string[]; targetNodes: string[] };
};

/** 名称去掉开头的 emoji 段 */
export function stripEmoji(name: string) {
  return name.replace(/^\S+\s+/, '');
}

/** 按生成后的 proxy-groups 顺序组织可视化数据 */
export function buildDisplayGroups(
  groupNames: string[],
  config: ClashConfig,
  meta: ClashMeta | undefined,
): DisplayGroup[] {
  const modules = new Map((meta?.modules ?? []).map((m) => [moduleDisplayName(m, config.proxyGroupNameOverrides), m]));
  const customs = new Map(
    (config.customProxyGroups ?? []).filter((g) => g.enabled !== false).map((g) => [g.name.trim(), g]),
  );
  const dialers = new Map((config.dialerProxyGroups ?? []).filter((g) => g.enabled !== false).map((g) => [g.name, g]));
  return groupNames.map((name) => {
    const module = modules.get(name);
    if (module) {
      const advanced = config.proxyGroupAdvanced?.[module.id];
      return {
        id: `module:${module.id}`,
        name,
        emoji: module.emoji,
        groupType: advanced?.groupType ?? module.groupType,
        strategy: advanced?.strategy,
        category: module.category,
        rules: moduleEffectiveRules(module, config, meta).map((r) => ({
          id: r.key,
          name: r.name,
          behavior: r.behavior,
        })),
      };
    }
    const custom = customs.get(name);
    if (custom) {
      return {
        id: `custom:${custom.id}`,
        name,
        emoji: custom.emoji || '🧩',
        groupType: custom.advanced?.groupType ?? custom.groupType,
        strategy: custom.advanced?.strategy ?? custom.strategy,
        category: 'custom',
        rules: customEffectiveRules(custom.id, config, meta).map((r) => ({
          id: r.key,
          name: r.name,
          behavior: r.behavior,
        })),
      };
    }
    const dialer = dialers.get(name);
    if (dialer) {
      return {
        id: `dialer:${dialer.id}`,
        name,
        emoji: dialerEmoji(name),
        groupType: dialer.type,
        strategy: dialer.strategy,
        category: 'dialer',
        rules: [],
        dialer: { relayNodes: dialer.relayNodes, targetNodes: dialer.targetNodes },
      };
    }
    return { id: `name:${name}`, name, emoji: '🧩', groupType: 'select', category: 'custom', rules: [] };
  });
}

const FLAG_RE = /^(\p{Regional_Indicator}{2})/u;

export function dialerEmoji(name: string) {
  const flag = name.trim().match(FLAG_RE);
  return flag ? flag[1] : '🔗';
}
