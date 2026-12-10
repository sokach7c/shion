import {
  Alert02Icon as AlertTriangle,
  ArrowRight01Icon as ArrowRight,
  Loading03Icon as Loader2,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useContext, useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { type CustomRule, detectRuleApi, type RuleTarget, type TargetRef } from '@/apis/clash';
import { CodeEditor } from '@/components/code-editor';
import { SelectMenu } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogHeader, DialogRoot, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  chipClass,
  EditActions,
  editFrameClass,
  isIpCidr,
  NoResolveToggle,
  primaryGroupClass,
  RowActions,
  RuleEditorContext,
  rowClass,
  smallSelectClass,
  TypeHint,
  TypeSelect,
  targetName,
  targetText,
  typeBadgeClass,
  useRuleSetDetect,
  useRuleTypes,
  useTargetOptions,
  ValueInput,
} from '@/pages/clash/editor/rules/rule-fields';
import { addRuleSets, type RuleSetDraft } from '@/pages/clash/editor/state/rule-actions';
import { normalizeValue, parseBatch, supportsNoResolve, type TargetOption } from '@/pages/clash/editor/state/rules';
import { newId, parseTargetKey, targetKey } from '@/pages/clash/editor/state/sources';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { errorMessage } from '@/utils/errors';

export function ManualRules() {
  const meta = useClashMeta().data;
  const types = useRuleTypes();
  const store = useContext(RuleEditorContext);
  const config = useStore(store, (s) => s.config);
  const update = useStore(store, (s) => s.update);
  const targets = useTargetOptions();
  const groupTargets = targets.filter((t) => t.kind !== 'literal');
  const [type, setType] = useState('DOMAIN');
  const [value, setValue] = useState('');
  const [target, setTarget] = useState(() =>
    targets.some((t) => t.value === 'module:select') ? 'module:select' : (targets[2]?.value ?? 'literal:DIRECT'),
  );
  const [noResolve, setNoResolve] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [editing, setEditing] = useState<CustomRule | null>(null);
  const detect = useRuleSetDetect();
  const rules = config.customRules ?? [];

  useEffect(() => {
    if (editing && !rules.some((r) => r.id === editing.id)) setEditing(null);
  }, [editing, rules]);

  const changeType = (next: string) => {
    setType(next);
    setNoResolve(next !== 'RULE-SET' && isIpCidr(next));
    if (next === 'RULE-SET' && target.startsWith('literal:')) setTarget(groupTargets[0]?.value ?? '');
  };

  const add = async () => {
    const raw = value.trim();
    if (!raw || !target || detect.busy) return;
    if (type === 'RULE-SET') {
      const ref = parseTargetKey(target);
      if (typeof ref === 'string') return toast.warning('请选择规则集使用的代理组');
      try {
        const result = await detect.run(raw);
        const added = addRuleSets(
          ref,
          [{ name: result.name, path: result.path, behavior: result.behavior, format: result.format, noResolve }],
          store,
        );
        if (!added) return toast.warning('规则集已存在');
        setValue('');
      } catch (error) {
        toast.warning(errorMessage(error, '规则集链接无效'));
      }
      return;
    }
    const normalized = normalizeValue(type, raw);
    if (!normalized.ok) return toast.warning(normalized.error);
    const rule: CustomRule = {
      id: newId('rule_'),
      type,
      value: normalized.value,
      target: parseTargetKey(target),
      ...(noResolve && supportsNoResolve(types, type) ? { noResolve: true } : {}),
    };
    update(({ config: c }) => ({ config: { ...c, customRules: [...(c.customRules ?? []), rule] } }));
    setValue('');
    setNoResolve(isIpCidr(type));
  };

  const remove = (id: string) =>
    update(({ config: c }) => ({
      config: {
        ...c,
        customRules: (c.customRules ?? []).filter((r) => r.id !== id),
        ruleOrder: (c.ruleOrder ?? []).filter((k) => k !== `custom:${id}`),
      },
    }));

  const save = () => {
    if (!editing) return;
    const normalized = normalizeValue(editing.type, editing.value);
    if (!normalized.ok) return toast.warning(normalized.error);
    update(({ config: c }) => ({
      config: {
        ...c,
        customRules: (c.customRules ?? []).map((r) =>
          r.id === editing.id
            ? {
                id: r.id,
                type: editing.type,
                value: normalized.value,
                target: editing.target,
                ...(editing.noResolve && supportsNoResolve(types, editing.type) ? { noResolve: true } : {}),
              }
            : r,
        ),
      },
    }));
    setEditing(null);
  };

  const editTargets = (current: RuleTarget) => {
    const key = targetKey(current);
    return targets.some((t) => t.value === key)
      ? targets
      : [...targets, { value: key, label: targetName(current, meta, config) || key, kind: 'literal' as const }];
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-5 items-center gap-2 pr-[7px]">
        <span className="text-12 font-medium text-fg">手动添加规则</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setBatchOpen(true)}
          disabled={!target}
          className="ml-auto w-[92px]"
        >
          批量导入
        </Button>
      </div>
      <BatchImportDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        defaultType={type}
        defaultTarget={target}
        defaultNoResolve={noResolve}
        targets={targets}
      />

      <div className="px-[7px]">
        <div className="flex flex-wrap items-center gap-1">
          <div className={primaryGroupClass}>
            <TypeSelect value={type} onChange={changeType} withRuleSet />
            <ValueInput type={type} value={value} onChange={setValue} onEnter={() => void add()} />
          </div>
          <div className="flex flex-[1_1_auto] flex-wrap items-center justify-end gap-1">
            <SelectMenu
              value={target}
              onChange={setTarget}
              options={(type === 'RULE-SET' ? groupTargets : targets).map(({ value: v, label }) => ({
                value: v,
                label,
              }))}
              ariaLabel="规则目标"
              itemClassName="text-12"
              className={cn(smallSelectClass, 'w-40 min-w-0')}
            />
            <NoResolveToggle
              label="新规则不解析域名"
              checked={noResolve && supportsNoResolve(types, type)}
              disabled={!supportsNoResolve(types, type)}
              onCheckedChange={setNoResolve}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => void add()}
              disabled={!value.trim() || detect.busy}
              className="w-[92px] shrink-0"
            >
              {detect.busy && <HugeiconsIcon aria-hidden="true" icon={Loader2} className="h-3 w-3 animate-spin" />}
              添加规则
            </Button>
          </div>
        </div>
        <TypeHint type={type} />
      </div>

      {rules.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-line-subtle pt-3">
          <div className="flex min-h-5 items-center gap-2">
            <span className="text-12 font-medium text-fg-3">已添加规则</span>
            <span className="ml-auto text-12 text-fg-3 tnum">{rules.length} 条</span>
          </div>
          {rules.map((rule) => {
            if (editing?.id === rule.id) {
              return (
                <div key={rule.id} className={editFrameClass}>
                  <div className="flex flex-wrap items-center gap-1">
                    <div className={primaryGroupClass}>
                      <TypeSelect
                        value={editing.type}
                        onChange={(t) =>
                          setEditing({
                            ...editing,
                            type: t,
                            noResolve: Boolean(editing.noResolve) && supportsNoResolve(types, t),
                          })
                        }
                      />
                      <ValueInput
                        type={editing.type}
                        value={editing.value}
                        onChange={(v) => setEditing({ ...editing, value: v })}
                        onEnter={save}
                      />
                    </div>
                    <div className="flex flex-[1_1_auto] flex-wrap items-center justify-end gap-1">
                      <SelectMenu
                        value={targetKey(editing.target)}
                        onChange={(key) => setEditing({ ...editing, target: parseTargetKey(key) })}
                        options={editTargets(rule.target).map(({ value: v, label }) => ({ value: v, label }))}
                        ariaLabel="规则目标"
                        itemClassName="text-12"
                        className={cn(smallSelectClass, 'w-40 min-w-0')}
                      />
                      <NoResolveToggle
                        label="编辑规则时不解析域名"
                        checked={Boolean(editing.noResolve) && supportsNoResolve(types, editing.type)}
                        disabled={!supportsNoResolve(types, editing.type)}
                        onCheckedChange={(v) => setEditing({ ...editing, noResolve: v })}
                      />
                      <EditActions
                        kind="规则"
                        onSave={save}
                        onCancel={() => setEditing(null)}
                        onDelete={() => remove(rule.id)}
                        saveDisabled={!editing.value.trim()}
                      />
                    </div>
                  </div>
                  <TypeHint type={editing.type} />
                </div>
              );
            }
            const name = targetName(rule.target, meta, config) || '目标分流组不可用';
            return (
              <div key={rule.id} className={rowClass}>
                <span className={typeBadgeClass}>{rule.type}</span>
                <span className="min-w-0 break-all text-fg" title={rule.value}>
                  {rule.value}
                </span>
                {rule.noResolve && supportsNoResolve(types, rule.type) && (
                  <span className={cn(chipClass, 'text-fg-3')}>no-resolve</span>
                )}
                <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="h-3 w-3 shrink-0 text-fg-3" />
                <span className={cn(chipClass, 'min-w-0 break-words text-fg')} title={name}>
                  {name}
                </span>
                <RowActions
                  kind="规则"
                  onEdit={() => setEditing({ ...rule, noResolve: Boolean(rule.noResolve) })}
                  onDelete={() => remove(rule.id)}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function BatchImportDialog({
  open,
  onOpenChange,
  defaultType,
  defaultTarget,
  defaultNoResolve,
  targets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultType: string;
  defaultTarget: string;
  defaultNoResolve: boolean;
  targets: TargetOption[];
}) {
  const types = useRuleTypes();
  const store = useContext(RuleEditorContext);
  const config = useStore(store, (s) => s.config);
  const update = useStore(store, (s) => s.update);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const existing = new Set([
    ...(config.customRules ?? []).map((r) => `${r.type}|${r.value}|${targetKey(r.target)}`),
    ...(config.customRuleSets ?? []).map((s) => `RULE-SET|${s.path}|${targetKey(s.target)}`),
  ]);
  const items = parseBatch(text, { defaultType, defaultTarget, defaultNoResolve, targets, types, existing });
  const ready = items.filter((i) => i.status === 'ready');
  const errors = items.filter((i) => i.status === 'error').length;
  const duplicates = items.filter((i) => i.status === 'duplicate').length;
  const hasInput = text.trim().length > 0;
  const canImport = ready.length > 0 && errors === 0 && duplicates === 0;

  const close = () => {
    if (busy) return;
    setText('');
    onOpenChange(false);
  };

  const submit = async () => {
    if (!canImport || busy) {
      if (!canImport) toast.warning('无法导入', { description: '请先修正无效或重复的规则行。' });
      return;
    }
    setBusy(true);
    try {
      const sets: { target: TargetRef; draft: RuleSetDraft }[] = [];
      for (const item of ready) {
        const rule = item.rule;
        if (rule?.type !== 'RULE-SET' || typeof rule.target === 'string') continue;
        const detected = await detectRuleApi(rule.value);
        sets.push({
          target: rule.target,
          draft: {
            name: detected.name,
            path: detected.path,
            behavior: detected.behavior,
            format: detected.format,
            noResolve: rule.noResolve,
          },
        });
      }
      const rules: CustomRule[] = ready.flatMap((item) =>
        item.rule && item.rule.type !== 'RULE-SET'
          ? [
              {
                id: newId('rule_'),
                type: item.rule.type,
                value: item.rule.value,
                target: item.rule.target,
                ...(item.rule.noResolve ? { noResolve: true } : {}),
              },
            ]
          : [],
      );
      if (rules.length)
        update(({ config: c }) => ({ config: { ...c, customRules: [...(c.customRules ?? []), ...rules] } }));
      for (const { target, draft } of sets) addRuleSets(target, [draft], store);
      toast.success(`已导入 ${ready.length} 条规则`);
      setText('');
      onOpenChange(false);
    } catch (error) {
      toast.warning(errorMessage(error, '规则识别失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogRoot open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[85dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HugeiconsIcon aria-hidden="true" icon={Upload} className="h-5 w-5 text-accent-text" />
            批量导入规则
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <div className="text-12 text-fg-3">规则行</div>
              <div className="text-12 text-fg-3">
                可导入 {hasInput ? ready.length : 0}
                {hasInput && errors > 0 ? ` · 错误 ${errors}` : ''}
                {hasInput && duplicates > 0 ? ` · 重复 ${duplicates}` : ''}
              </div>
            </div>
            <CodeEditor
              value={text}
              onChange={setText}
              ariaLabel="规则行"
              language="plaintext"
              height={180}
              placeholder={
                defaultType === 'RULE-SET'
                  ? 'https://example.com/geosite/udemy.mrs'
                  : [
                      'DOMAIN-SUFFIX,example.com,🚀 节点选择',
                      'IP-CIDR,203.0.113.0/24,DIRECT,no-resolve',
                      'GEOSITE,google',
                      'AND,((PROCESS-NAME,tailscaled),(NETWORK,UDP)),DIRECT',
                      'github.com',
                    ].join('\n')
              }
              className="min-h-[180px] resize-y px-3 font-mono text-12"
            />
            <div className="text-12 leading-4 text-fg-3">
              每行一条；缺少目标时使用当前目标，纯值行使用当前类型、目标和 no-resolve 设置。
              正则与逻辑规则有目标时放在最后一列；no-resolve 仅对目标 IP 规则及规则集生效。
              {
                '正则含歧义的字面逗号时，类型和值分别用双引号包裹，如："DOMAIN-REGEX","^local,subboost$"；只写这两列会使用当前目标。'
              }
            </div>
          </div>

          {hasInput && (errors > 0 || duplicates > 0) && (
            <div className="flex items-start gap-2 rounded-control bg-amber/10 px-3 py-2 text-12 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_20%,transparent)]">
              <HugeiconsIcon
                aria-hidden="true"
                icon={AlertTriangle}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber"
              />
              <span>存在无效或重复规则，当前不会导入任何内容。</span>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <div className="text-12 text-fg-3">预览</div>
              <div className="text-12 text-fg-3">{hasInput ? `${items.length} 行` : '等待输入'}</div>
            </div>
            {items.length === 0 ? (
              <div className="rounded-control bg-raised px-3 py-3 text-12 text-fg-3 ring-1 ring-inset ring-line-subtle">
                {hasInput ? '暂无可预览的规则行' : '粘贴规则后会在这里预览。'}
              </div>
            ) : (
              <div className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
                {items.map((item) => (
                  <div
                    key={`${item.line}:${item.raw}`}
                    className={cn(
                      'rounded-pill px-2 py-1.5 text-12',
                      item.status === 'ready'
                        ? 'bg-teal/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_20%,transparent)]'
                        : item.status === 'duplicate'
                          ? 'bg-amber/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_20%,transparent)]'
                          : 'bg-rose/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_20%,transparent)]',
                    )}
                  >
                    <div className="mb-1 flex items-center justify-between gap-3">
                      <span className="text-fg-3">第 {item.line} 行</span>
                      <span
                        className={
                          item.status === 'ready'
                            ? 'text-teal'
                            : item.status === 'duplicate'
                              ? 'text-amber'
                              : 'text-rose'
                        }
                      >
                        {item.message}
                      </span>
                    </div>
                    {item.rule ? (
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className={typeBadgeClass}>{item.rule.type}</span>
                        <span className="max-w-[14rem] min-w-0 truncate text-fg" title={item.rule.value}>
                          {item.rule.value}
                        </span>
                        {item.rule.noResolve && <span className={cn(chipClass, 'text-fg-3')}>no-resolve</span>}
                        <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="h-3 w-3 shrink-0 text-fg-3" />
                        <span className={cn(chipClass, 'max-w-[11rem] truncate text-fg')}>
                          {targetText(item.rule.target, targets)}
                        </span>
                      </div>
                    ) : (
                      <div className="truncate font-mono text-fg-3" title={item.raw}>
                        {item.raw}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={close} disabled={busy}>
              取消
            </Button>
            <Button variant="strong" onClick={() => void submit()} disabled={!canImport || busy}>
              {busy ? (
                <HugeiconsIcon aria-hidden="true" icon={Loader2} className="mr-2 h-3.5 w-3.5 animate-spin" />
              ) : (
                <HugeiconsIcon aria-hidden="true" icon={Upload} className="mr-2 h-3.5 w-3.5" />
              )}
              导入
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
