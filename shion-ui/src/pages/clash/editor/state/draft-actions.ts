import type { AdvancedConfig, ClashConfig, ClashNode, MemberRef, RuleTarget } from '@/apis/clash';
import { formatNodeName, nodeOriginName, nodeSourceIds } from '@/pages/clash/editor/state/sources';
import type { Draft } from '@/pages/clash/editor/state/store';

// ---- 节点操作（纯函数，返回新的草稿片段） ----

function uniqueName(base: string, used: Set<string>) {
  const name = base.trim() || '未命名节点';
  if (!used.has(name)) return name;
  let index = 2;
  while (used.has(`${name} (${index})`)) index += 1;
  return `${name} (${index})`;
}

function remapMembers(
  list: MemberRef[] | undefined,
  map: Map<string, string>,
  removed: Set<string>,
): MemberRef[] | undefined {
  if (!list) return list;
  return list.flatMap((member): MemberRef[] => {
    if (member.kind !== 'node') return [member];
    if (removed.has(member.name)) return [];
    return [{ ...member, name: map.get(member.name) ?? member.name }];
  });
}

/** 节点改名或删除后，同步监听端口、链式代理组与分组成员中的引用 */
function remapReferences(config: ClashConfig, map: Map<string, string>, removed: Set<string> = new Set()): ClashConfig {
  const rename = (name: string) => map.get(name) ?? name;
  const listenerPorts = Object.fromEntries(
    Object.entries(config.listenerPorts ?? {})
      .filter(([name]) => !removed.has(name))
      .map(([name, port]) => [rename(name), port]),
  );
  const remapAdvanced = (advanced: AdvancedConfig | undefined) =>
    advanced && {
      ...advanced,
      extraMembers: remapMembers(advanced.extraMembers, map, removed),
      excludedMembers: remapMembers(advanced.excludedMembers, map, removed),
      memberOrder: remapMembers(advanced.memberOrder, map, removed),
    };
  return {
    ...config,
    customRules: config.customRules?.map((rule) =>
      typeof rule.target === 'string' && map.has(rule.target) ? { ...rule, target: rename(rule.target) } : rule,
    ),
    listenerPorts,
    dialerProxyGroups: (config.dialerProxyGroups ?? []).map((group) => ({
      ...group,
      relayNodes: group.relayNodes.filter((n) => !removed.has(n)).map(rename),
      targetNodes: group.targetNodes.filter((n) => !removed.has(n)).map(rename),
    })),
    proxyGroupAdvanced: Object.fromEntries(
      Object.entries(config.proxyGroupAdvanced ?? {}).map(([id, value]) => [id, remapAdvanced(value) ?? value]),
    ),
    customProxyGroups: (config.customProxyGroups ?? []).map((group) => ({
      ...group,
      advanced: remapAdvanced(group.advanced),
    })),
  };
}

export function renameNodes(draft: Draft, renames: { from: string; to: string }[]): Partial<Draft> {
  const map = new Map<string, string>();
  const targets = new Map(renames.map((r) => [r.from, r.to.trim()]));
  const used = new Set(
    draft.nodes.filter((n) => !targets.has(n.name) || targets.get(n.name) === n.name).map((n) => n.name),
  );
  const nodes = draft.nodes.map((node) => {
    const desired = targets.get(node.name);
    if (desired === undefined || desired === node.name) {
      used.add(node.name);
      return node;
    }
    const name = uniqueName(desired, used);
    used.add(name);
    if (name === node.name) return node;
    map.set(node.name, name);
    return { ...node, name };
  });
  if (!map.size) return {};
  return {
    nodes: nodes.map((node) =>
      typeof node['dialer-proxy'] === 'string' && map.has(node['dialer-proxy'])
        ? { ...node, 'dialer-proxy': map.get(node['dialer-proxy']) }
        : node,
    ),
    config: remapReferences(draft.config, map),
  };
}

/** 策略组名称的字面引用（规则目标与中转入口）也随改名同步。 */
export function renamePolicyReferences(draft: Draft, from: string, to: string): Draft {
  const rename = (name: string) => (name === from ? to : name);
  const target = (value: RuleTarget): RuleTarget => (typeof value === 'string' ? rename(value) : value);
  return {
    nodes: draft.nodes.map((node) => (node['dialer-proxy'] === from ? { ...node, 'dialer-proxy': to } : node)),
    config: {
      ...draft.config,
      customRules: draft.config.customRules?.map((rule) => ({ ...rule, target: target(rule.target) })),
      builtinRuleEdits: Object.fromEntries(
        Object.entries(draft.config.builtinRuleEdits ?? {}).map(([key, edit]) => [
          key,
          edit.target ? { ...edit, target: target(edit.target) } : edit,
        ]),
      ),
      dialerProxyGroups: draft.config.dialerProxyGroups?.map((group) => ({
        ...group,
        relayNodes: group.relayNodes.map(rename),
      })),
    },
  };
}

export function removeCustomGroup(draft: Draft, id: string): Partial<Draft> {
  const group = draft.config.customProxyGroups?.find((item) => item.id === id);
  if (!group) return {};
  const matches = (target: RuleTarget | undefined) =>
    typeof target === 'string' ? target === group.name : target?.kind === 'custom' && target.id === id;
  const deletedKeys = new Set<string>();
  const customRules = draft.config.customRules?.filter((rule) => {
    if (!matches(rule.target)) return true;
    deletedKeys.add(`custom-rule:${rule.id}`);
    return false;
  });
  const customRuleSets = draft.config.customRuleSets?.filter((rule) => {
    if (!matches(rule.target)) return true;
    deletedKeys.add(`ruleset:${rule.id}`);
    return false;
  });
  const cleanAdvanced = (advanced: AdvancedConfig | undefined) => {
    const keep = (members: MemberRef[] | undefined) =>
      members?.filter((member) => member.kind !== 'custom' || member.id !== id);
    return (
      advanced && {
        ...advanced,
        extraMembers: keep(advanced.extraMembers),
        excludedMembers: keep(advanced.excludedMembers),
        memberOrder: keep(advanced.memberOrder),
      }
    );
  };
  return {
    config: {
      ...draft.config,
      customRules,
      customRuleSets,
      builtinRuleEdits: Object.fromEntries(
        Object.entries(draft.config.builtinRuleEdits ?? {}).flatMap(([key, edit]) => {
          if (!matches(edit.target)) return [[key, edit]];
          return edit.enabled === false ? [[key, { enabled: false as const }]] : [];
        }),
      ),
      customProxyGroups: draft.config.customProxyGroups
        ?.filter((item) => item.id !== id)
        .map((item) => ({ ...item, advanced: cleanAdvanced(item.advanced) })),
      proxyGroupAdvanced: Object.fromEntries(
        Object.entries(draft.config.proxyGroupAdvanced ?? {}).map(([key, advanced]) => [
          key,
          cleanAdvanced(advanced) ?? {},
        ]),
      ),
      dialerProxyGroups: draft.config.dialerProxyGroups?.map((item) => ({
        ...item,
        relayNodes: item.relayNodes.filter((name) => name !== group.name),
      })),
      groupListeners: draft.config.groupListeners?.filter(
        (listener) => listener.target.kind !== 'custom' || listener.target.id !== id,
      ),
      proxyGroupOrder: draft.config.proxyGroupOrder?.filter((key) => key !== `custom:${id}`),
      ruleOrder: draft.config.ruleOrder?.filter((key) => !deletedKeys.has(key)),
    },
  };
}

export function removeNodes(draft: Draft, names: string[]): Partial<Draft> {
  const removed = new Set(names);
  const targets = draft.nodes.filter((n) => removed.has(n.name));
  if (!targets.length) return {};
  const deletedNames = new Set(draft.config.deletedNodeNames ?? []);
  const deletedNodes = [...(draft.config.deletedNodes ?? [])];
  for (const node of targets) {
    const origin = nodeOriginName(node).trim();
    // 记录删除标记，后续重新导入时不会把该节点再加回来
    if (origin && nodeSourceIds(node).length === 0) deletedNames.add(origin);
    const index = deletedNodes.findIndex((d) => d.originName === origin && d.name === node.name);
    if (index >= 0) deletedNodes.splice(index, 1);
    deletedNodes.push({ originName: origin, name: node.name, node });
  }
  return {
    nodes: draft.nodes.filter((n) => !removed.has(n.name)),
    config: { ...remapReferences(draft.config, new Map(), removed), deletedNodeNames: [...deletedNames], deletedNodes },
  };
}

export function restoreDeletedNode(draft: Draft, originName: string, name: string): Partial<Draft> {
  const deleted = draft.config.deletedNodes ?? [];
  const restoring = deleted.find((d) => d.originName === originName && d.name === name);
  const rest = deleted.filter((d) => d !== restoring);
  const stillDeleted = rest.some((d) => d.originName === originName);
  const deletedNodeNames = stillDeleted
    ? draft.config.deletedNodeNames
    : (draft.config.deletedNodeNames ?? []).filter((n) => n !== originName);
  const config = { ...draft.config, deletedNodes: rest, deletedNodeNames };
  if (!restoring?.node || draft.nodes.some((n) => nodeOriginName(n) === originName && n.name === restoring.node?.name))
    return { config };
  const used = new Set(draft.nodes.map((n) => n.name));
  return { config, nodes: [...draft.nodes, { ...restoring.node, name: uniqueName(restoring.node.name, used) }] };
}

/** 恢复为导入源按标签 / 命名模板生成的默认名 */
export function defaultNodeName(draft: Draft, node: ClashNode) {
  const source = draft.config.sources?.find((s) => nodeSourceIds(node).includes(s.id));
  return formatNodeName(
    nodeOriginName(node),
    source?.lastParsedTag ?? source?.tag,
    source?.lastParsedNameTemplate ?? source?.nameTemplate,
  );
}

/** 删除导入源时移除只属于它的节点 */
export function detachSource(draft: Draft, sourceId: string): Partial<Draft> {
  const nodes = draft.nodes.flatMap((node) => {
    const ids = nodeSourceIds(node);
    if (!ids.includes(sourceId)) return [node];
    const rest = ids.filter((id) => id !== sourceId);
    return rest.length ? [{ ...node, _sourceIds: rest }] : [];
  });
  const kept = new Set(nodes.map((n) => n.name));
  const removed = new Set(draft.nodes.filter((n) => !kept.has(n.name)).map((n) => n.name));
  const base = remapReferences(draft.config, new Map(), removed);
  return {
    nodes,
    config: {
      ...base,
      sources: (draft.config.sources ?? []).filter((s) => s.id !== sourceId),
      proxyGroupAdvanced: Object.fromEntries(
        Object.entries(base.proxyGroupAdvanced ?? {}).map(([id, value]) => [
          id,
          value.sourceIds ? { ...value, sourceIds: value.sourceIds.filter((sid) => sid !== sourceId) } : value,
        ]),
      ),
      customProxyGroups: base.customProxyGroups?.map((group) => ({
        ...group,
        advanced: group.advanced?.sourceIds
          ? { ...group.advanced, sourceIds: group.advanced.sourceIds.filter((id) => id !== sourceId) }
          : group.advanced,
      })),
    },
  };
}
