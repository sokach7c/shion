import type { BuiltinRuleEdit, CustomRuleSet, RuleBehavior, TargetRef } from '@/apis/clash';
import { moduleRuleKey, sameTarget } from '@/pages/clash/editor/state/groups';
import { useEditorStore } from '@/pages/clash/editor/state/store';

type Edit = BuiltinRuleEdit;

function patchEdits(recipe: (edits: Record<string, Edit>) => void) {
  useEditorStore.getState().update(({ config }) => {
    const edits: Record<string, Edit> = { ...(config.builtinRuleEdits ?? {}) };
    recipe(edits);
    for (const [key, edit] of Object.entries(edits))
      if (!edit || (edit.target === undefined && edit.enabled === undefined)) delete edits[key];
    return { config: { ...config, builtinRuleEdits: edits } };
  });
}

/** 内置规则集换到其它分组；移回原分组时清除改动 */
export function moveModuleRule(sourceModuleId: string, ruleId: string, target: TargetRef) {
  const key = moduleRuleKey(sourceModuleId, ruleId);
  patchEdits((edits) => {
    const own = target.kind === 'module' && target.id === sourceModuleId;
    edits[key] = { ...edits[key], target: own ? undefined : target };
  });
}

export function disableModuleRule(sourceModuleId: string, ruleId: string) {
  const key = moduleRuleKey(sourceModuleId, ruleId);
  patchEdits((edits) => {
    edits[key] = { ...edits[key], enabled: false };
  });
}

export function restoreModuleRule(sourceModuleId: string, ruleId: string) {
  const key = moduleRuleKey(sourceModuleId, ruleId);
  patchEdits((edits) => {
    edits[key] = { ...edits[key], enabled: undefined };
  });
}

export function resetModuleRuleTarget(sourceModuleId: string, ruleId: string) {
  const key = moduleRuleKey(sourceModuleId, ruleId);
  patchEdits((edits) => {
    edits[key] = { ...edits[key], target: undefined };
  });
}

export function moveRuleSet(id: string, target: TargetRef) {
  useEditorStore.getState().update(({ config }) => ({
    config: {
      ...config,
      customRuleSets: (config.customRuleSets ?? []).map((s) => (s.id === id ? { ...s, target } : s)),
    },
  }));
}

export function removeRuleSet(id: string) {
  useEditorStore.getState().update(({ config }) => ({
    config: {
      ...config,
      customRuleSets: (config.customRuleSets ?? []).filter((s) => s.id !== id),
      ruleOrder: (config.ruleOrder ?? []).filter((k) => k !== `ruleset:${id}`),
    },
  }));
}

export function ruleSetId(name: string, used: Set<string>) {
  const base =
    name
      .trim()
      .replace(/[^\w.-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'rule-set';
  let id = base;
  let index = 2;
  while (used.has(id)) id = `${base}-${index++}`;
  return id;
}

export type RuleSetDraft = {
  id?: string;
  name: string;
  path: string;
  behavior: RuleBehavior;
  format?: CustomRuleSet['format'];
  noResolve?: boolean;
};

/** 添加自定义规则集到指定分组；同一路径已指向该分组时跳过 */
export function addRuleSets(target: TargetRef, drafts: RuleSetDraft[], store = useEditorStore) {
  let added = 0;
  store.getState().update(({ config }) => {
    const list = [...(config.customRuleSets ?? [])];
    const used = new Set(list.map((s) => s.id));
    for (const draft of drafts) {
      if (list.some((s) => s.path === draft.path && sameTarget(s.target, target))) continue;
      const id = ruleSetId(draft.id ?? draft.name, used);
      used.add(id);
      list.push({
        id,
        name: draft.name,
        path: draft.path,
        behavior: draft.behavior,
        format: draft.format ?? 'mrs',
        target,
        ...(draft.noResolve ? { noResolve: true } : {}),
      });
      added++;
    }
    return { config: { ...config, customRuleSets: list } };
  });
  return added;
}
