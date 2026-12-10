import {
  CheckIcon as Check,
  Loading03Icon as Loader2,
  PencilIcon as Pencil,
  TrashIcon as Trash2,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import {
  type ClashConfig,
  type ClashMeta,
  detectRuleApi,
  type RuleSearchItem,
  type RuleTarget,
  type TargetRef,
} from '@/apis/clash';
import { SelectMenu } from '@/components/form/controls';
import { Button, IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { moduleRuleKey } from '@/pages/clash/editor/state/groups';
import { isHttpUrl, type TargetOption } from '@/pages/clash/editor/state/rules';
import { enabledModules, moduleDisplayName, targetKey } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';

export const RuleEditorContext = createContext(useEditorStore);
export const RULE_BASE = 'https://github.com/MetaCubeX/meta-rules-dat/raw/meta/geo/';
export const typeBadgeClass =
  'rounded-xs shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_20%,transparent)] bg-accent/10 px-1.5 py-0.5 font-medium text-accent-text';
export const chipClass = 'rounded-pill bg-inset/50 ring-1 ring-line-subtle ring-inset px-1.5 py-0.5';
export const rowClass =
  'flex min-w-0 flex-wrap items-center gap-1 rounded-pill bg-inset/50 ring-1 ring-line-subtle ring-inset px-2 py-1 text-12';
export const editFrameClass =
  'rounded-pill shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_20%,transparent)] bg-accent/[0.08] p-1.5';
export const primaryGroupClass = 'flex min-w-[min(9rem,100%)] flex-[999_1_11rem] items-center gap-1';
export const smallSelectClass = 'h-7 rounded-control px-2 text-12';

export function displayName(rule: RuleSearchItem) {
  const original = (rule.name || rule.id).trim();
  const common = rule.nameZh?.trim();
  return common && common !== original ? `${original}（${common}）` : original;
}

export function rulePath(url: string) {
  const match = url.match(/\/((?:geosite|geoip)\/[^/]+\.mrs)$/);
  return match?.[1] ?? null;
}

export function displayRulePath(path: string) {
  const short = path.startsWith(RULE_BASE) ? path.slice(RULE_BASE.length) : path;
  return /^(?:geosite|geoip)\/[^/?#\s]+\.mrs$/i.test(short) ? short.slice(0, -4) : short;
}

/** 规则目标：DIRECT / REJECT、启用的内置分组、自定义分组 */
export function useTargetOptions(): TargetOption[] {
  const meta = useClashMeta().data;
  const store = useContext(RuleEditorContext);
  const config = useStore(store, (s) => s.config);
  return useMemo(() => {
    const enabled = new Set(enabledModules(config, meta));
    return [
      { value: 'literal:DIRECT', label: 'DIRECT', kind: 'literal' as const },
      { value: 'literal:REJECT', label: 'REJECT', kind: 'literal' as const },
      ...(meta?.modules ?? [])
        .filter((m) => enabled.has(m.id))
        .map((m) => ({
          value: `module:${m.id}`,
          label: moduleDisplayName(m, config.proxyGroupNameOverrides),
          kind: 'module' as const,
        })),
      ...(config.customProxyGroups ?? []).map((g) => ({
        value: `custom:${g.id}`,
        label: g.name,
        kind: 'custom' as const,
      })),
    ];
  }, [config, meta]);
}

export function targetName(target: RuleTarget, meta: ClashMeta | undefined, config: ClashConfig) {
  if (typeof target === 'string') return target;
  if (target.kind === 'module') {
    const module = meta?.modules.find((m) => m.id === target.id);
    return module ? moduleDisplayName(module, config.proxyGroupNameOverrides) : '';
  }
  return config.customProxyGroups?.find((g) => g.id === target.id)?.name ?? '';
}

export function NoResolveToggle({
  checked,
  disabled,
  onCheckedChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-1 rounded-control bg-raised px-2 ring-1 ring-inset ring-line-subtle">
      <Switch aria-label={label} checked={checked} disabled={disabled} onChange={onCheckedChange} />
      <span className="re-nr-label text-12 text-fg-3">no-resolve</span>
    </div>
  );
}

export function EditActions({
  onSave,
  onCancel,
  onDelete,
  saveDisabled,
  busy,
  kind,
}: {
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
  saveDisabled?: boolean;
  busy?: boolean;
  kind: string;
}) {
  return (
    <div className="flex h-7 w-[92px] shrink-0 items-center justify-between">
      <Button
        variant="ghost"
        size="sm"
        onClick={onSave}
        disabled={saveDisabled || busy}
        className="w-7 shrink-0 p-0 text-teal hover:text-teal"
        title={`保存${kind}`}
        aria-label={`保存${kind}`}
      >
        {busy ? (
          <HugeiconsIcon aria-hidden="true" icon={Loader2} className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <HugeiconsIcon aria-hidden="true" icon={Check} className="h-3.5 w-3.5" />
        )}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onCancel}
        className="w-7 shrink-0 p-0"
        title="取消编辑"
        aria-label="取消编辑"
      >
        <HugeiconsIcon aria-hidden="true" icon={X} className="h-3.5 w-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onDelete}
        className="w-7 shrink-0 p-0 text-fg-3 hover:text-rose"
        title={`删除${kind}`}
        aria-label={`删除${kind}`}
      >
        <HugeiconsIcon aria-hidden="true" icon={Trash2} className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

export function RowActions({ kind, onEdit, onDelete }: { kind: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-0.5">
      <IconButton
        size="bare"
        label={`编辑${kind}`}
        onClick={onEdit}
        className="inline-flex h-5 w-5 items-center justify-center rounded-pill text-fg-3 transition-colors hover:bg-hover hover:text-fg [&_svg]:size-3"
      >
        <HugeiconsIcon aria-hidden="true" icon={Pencil} />
      </IconButton>
      <IconButton
        size="bare"
        label={`删除${kind}`}
        onClick={onDelete}
        className="inline-flex h-5 w-5 items-center justify-center rounded-pill text-fg-3 transition-colors hover:bg-rose/10 hover:text-rose [&_svg]:size-3"
      >
        <HugeiconsIcon aria-hidden="true" icon={Trash2} />
      </IconButton>
    </div>
  );
}

// ---- 方法一：规则库搜索 ----

export function useDebounced<T>(value: T, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export const PAGE_SIZE = 50;

/** 规则集当前归属：内置分组（可能被移动）或自定义规则集的目标 */
export function ownerOf(ruleId: string, meta: ClashMeta | undefined, config: ClashConfig): TargetRef | null {
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  for (const module of meta?.modules ?? []) {
    if (hidden.has(module.id)) continue;
    for (const rule of module.rules) {
      if (rule.id !== ruleId) continue;
      const edit = config.builtinRuleEdits?.[moduleRuleKey(module.id, rule.id)];
      if (edit?.enabled === false) continue;
      if (edit?.target && typeof edit.target !== 'string') return edit.target;
      return { kind: 'module', id: module.id };
    }
  }
  const set = config.customRuleSets?.find((s) => s.id === ruleId);
  return set && typeof set.target !== 'string' ? set.target : null;
}

export function useRuleTypes() {
  const meta = useClashMeta().data;
  return meta?.customRuleTypes ?? {};
}

export const isIpCidr = (type: string) => type === 'IP-CIDR' || type === 'IP-CIDR6';

export function TypeSelect({
  value,
  onChange,
  withRuleSet,
}: {
  value: string;
  onChange: (v: string) => void;
  withRuleSet?: boolean;
}) {
  const types = useRuleTypes();
  const options = [
    ...(withRuleSet ? [{ value: 'RULE-SET', label: '规则集 (RULE-SET)' }] : []),
    ...Object.entries(types).map(([key, def]) => ({ value: key, label: `${def.label} (${key})` })),
  ];
  const short = value === 'RULE-SET' ? '规则集' : (types[value]?.shortLabel ?? types[value]?.label ?? value);
  return (
    <SelectMenu
      value={value}
      onChange={onChange}
      options={options}
      ariaLabel="规则类型"
      itemClassName="text-12"
      className="h-7 w-[112px] max-w-full shrink-0 rounded-control px-2 text-12"
      renderValue={() => <span className="truncate text-left leading-tight">{short}</span>}
    />
  );
}

export function ValueInput({
  type,
  value,
  onChange,
  onEnter,
}: {
  type: string;
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
}) {
  const types = useRuleTypes();
  const placeholder =
    type === 'RULE-SET' ? '规则集链接 (https://…/geosite/udemy.mrs)' : `值 (如: ${types[type]?.example ?? ''})`;
  return (
    <Input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onEnter) {
          e.preventDefault();
          onEnter();
        }
      }}
      placeholder={placeholder}
      aria-label="规则值"
      className="min-w-0 flex-[1_1_4.5rem]"
    />
  );
}

export function TypeHint({ type }: { type: string }) {
  const hint = useRuleTypes()[type]?.hint;
  return type !== 'RULE-SET' && hint ? <p className="mt-1 text-12 text-fg-3">{hint}</p> : null;
}

export function useRuleSetDetect() {
  const [busy, setBusy] = useState(false);
  const run = async (url: string) => {
    if (!isHttpUrl(url)) throw new Error('规则集链接仅支持 http/https');
    setBusy(true);
    try {
      return await detectRuleApi(url);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function targetText(target: RuleTarget, targets: TargetOption[]) {
  const key = targetKey(target);
  return targets.find((t) => t.value === key)?.label ?? key;
}
