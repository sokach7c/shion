import { RotateCcwIcon as RotateCcw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { CustomRule, ProxyModule, TargetRef } from '@/apis/clash';
import { HelpPopover } from '@/components/feedback/help-popover';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  behaviorLabel,
  DeleteButton,
  MoveMenu,
  type MoveTarget,
  NoResolveBadge,
  RuleRow,
  SourceBadge,
  TextBadge,
} from '@/pages/clash/editor/rules/rule-rows';
import {
  customEffectiveRules,
  moduleEffectiveRules,
  moduleRuleKey,
  sameTarget,
} from '@/pages/clash/editor/state/groups';
import {
  disableModuleRule,
  moveModuleRule,
  moveRuleSet,
  removeRuleSet,
  resetModuleRuleTarget,
  restoreModuleRule,
} from '@/pages/clash/editor/state/rule-actions';
import { moduleDisplayName } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { confirmDialog } from '@/stores/confirmation';

/** 修改预设规则前提示一次，确认后记入配置 */
export async function ensurePresetEditWarning() {
  if (useEditorStore.getState().config.moduleRuleEditWarningAccepted) return true;
  const ok = await confirmDialog({
    title: '修改预设规则？',
    description: (
      <span className="block pt-2">
        <span className="block rounded-card bg-amber/10 px-3 py-2 leading-6 text-amber/90 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_20%,transparent)]">
          <span className="font-medium text-amber">警告：</span>
          预设规则集经过整理，删除或移动后可能导致部分服务分流异常。
        </span>
        <span className="mt-3 block leading-6 text-fg-3">之后可以在对应分组中恢复被移除或移动的规则集。</span>
      </span>
    ),
    confirmText: '继续修改',
    variant: 'warning',
  });
  if (ok)
    useEditorStore
      .getState()
      .update(({ config }) => ({ config: { ...config, moduleRuleEditWarningAccepted: true } }), { history: false });
  return ok;
}

export function useMoveTargets(): MoveTarget[] {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const hidden = new Set(config.hiddenProxyGroups ?? []);
  return [
    ...(meta?.modules ?? [])
      .filter((m) => !hidden.has(m.id))
      .map((m) => ({ kind: 'module' as const, id: m.id, name: moduleDisplayName(m, config.proxyGroupNameOverrides) })),
    ...(config.customProxyGroups ?? [])
      .filter((g) => g.enabled !== false)
      .map((g) => ({ kind: 'custom' as const, id: g.id, name: g.name })),
  ];
}

export function manualRulesFor(rules: CustomRule[] | undefined, target: TargetRef) {
  return (rules ?? []).filter((rule) => typeof rule.target !== 'string' && sameTarget(rule.target, target));
}

/** 规则数：生效的规则集 + 指向该分组的手动规则 */
export function useGroupRuleCount(target: TargetRef, module?: ProxyModule) {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const sets = (module ? moduleEffectiveRules(module, config, meta) : customEffectiveRules(target.id, config, meta))
    .length;
  return sets + manualRulesFor(config.customRules, target).length;
}

function CnIpHelp() {
  return (
    <HelpPopover
      label="国内 IP no-resolve 说明"
      side="bottom"
      align="end"
      contentClassName="w-[300px] bg-overlay p-3 text-12"
    >
      <p className="leading-relaxed text-fg-3">
        开启后国内 IP 规则带 no-resolve：域名请求不会为了匹配该规则而触发 DNS 解析，可减少 DNS
        泄露，但未命中域名规则的国内站点可能走代理。
      </p>
    </HelpPopover>
  );
}

export function GroupRulesPanel({ target, module }: { target: TargetRef; module?: ProxyModule }) {
  const meta = useClashMeta().data;
  const config = useEditorStore((s) => s.config);
  const update = useEditorStore((s) => s.update);
  const patchConfig = useEditorStore((s) => s.patchConfig);
  const targets = useMoveTargets();
  const self = targets.find((t) => sameTarget(t, target));
  const edits = config.builtinRuleEdits ?? {};

  const active = module ? moduleEffectiveRules(module, config, meta) : customEffectiveRules(target.id, config, meta);
  const inactive = module
    ? module.rules.flatMap((rule): (typeof rule & { state: 'moved' | 'removed' })[] => {
        const edit = edits[moduleRuleKey(module.id, rule.id)];
        if (edit?.enabled === false) return [{ ...rule, state: 'removed' }];
        if (edit?.target && !sameTarget(edit.target, target)) return [{ ...rule, state: 'moved' }];
        return [];
      })
    : [];
  const manual = manualRulesFor(config.customRules, target);
  const cnIpNoResolve = config.cnIpNoResolve !== false;

  if (active.length + inactive.length + manual.length === 0)
    return <div className="px-3 py-4 text-center text-12 text-fg-3">当前没有生效的规则集。</div>;

  return (
    <div className="flex flex-col gap-1">
      {active.map((rule) => {
        const isCnIp = module?.id === 'cn' && rule.kind === 'own' && rule.id === 'cn-ip';
        const preset = rule.kind !== 'rule-set';
        return (
          <RuleRow
            key={rule.key}
            title={rule.name}
            detail={rule.path}
            badges={
              <>
                <SourceBadge source={preset ? 'preset' : 'custom'} />
                <TextBadge>{behaviorLabel(rule.behavior)}</TextBadge>
                {(isCnIp ? cnIpNoResolve : rule.noResolve) && <NoResolveBadge />}
              </>
            }
            actions={
              <>
                {isCnIp && (
                  <div className="flex h-7 shrink-0 items-center gap-1">
                    <CnIpHelp />
                    <span className="text-12 text-fg-3">no-resolve</span>
                    <Switch
                      checked={cnIpNoResolve}
                      onChange={(v) => patchConfig({ cnIpNoResolve: v })}
                      aria-label="国内 IP 规则不解析域名"
                    />
                  </div>
                )}
                <MoveMenu
                  title={`移动 ${rule.name} 规则集`}
                  targets={targets}
                  current={target}
                  onMove={async (next) => {
                    if (!preset) return moveRuleSet(rule.id, { kind: next.kind, id: next.id });
                    if (!(await ensurePresetEditWarning())) return;
                    moveModuleRule(rule.sourceModuleId, rule.id, { kind: next.kind, id: next.id });
                  }}
                />
                <DeleteButton
                  label={`删除 ${rule.name} 规则集`}
                  onClick={async () => {
                    if (!preset) return removeRuleSet(rule.id);
                    if (!(await ensurePresetEditWarning())) return;
                    disableModuleRule(rule.sourceModuleId, rule.id);
                  }}
                />
              </>
            }
          />
        );
      })}
      {module &&
        inactive.map((rule) => (
          <RuleRow
            key={`${rule.state}:${rule.id}`}
            title={rule.name}
            detail={rule.path}
            state={rule.state}
            badges={<TextBadge>{behaviorLabel(rule.behavior)}</TextBadge>}
            actions={
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  'h-7 px-2 [&_svg]:size-3.5',
                  rule.state === 'moved' ? 'text-accent/70 hover:text-accent' : 'text-rose/70 hover:text-rose',
                )}
                title={rule.state === 'moved' ? '恢复默认目标' : '恢复规则集'}
                aria-label={`${rule.state === 'moved' ? '恢复默认目标' : '恢复'} ${rule.name} 规则集`}
                onClick={() =>
                  rule.state === 'moved'
                    ? resetModuleRuleTarget(module.id, rule.id)
                    : restoreModuleRule(module.id, rule.id)
                }
              >
                <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
              </Button>
            }
          />
        ))}
      {manual.map((rule) => (
        <RuleRow
          key={`manual:${rule.id}`}
          title={rule.value}
          detail={`${rule.type},${rule.value},${self?.name ?? ''}${rule.noResolve ? ',no-resolve' : ''}`}
          badges={
            <>
              <SourceBadge source="manual" />
              <TextBadge>{rule.type}</TextBadge>
              {rule.noResolve && <NoResolveBadge />}
            </>
          }
          actions={
            <>
              <MoveMenu
                title={`移动 ${rule.value} 规则`}
                targets={targets}
                current={target}
                onMove={(next) =>
                  update(({ config: c }) => ({
                    config: {
                      ...c,
                      customRules: (c.customRules ?? []).map((r) =>
                        r.id === rule.id ? { ...r, target: { kind: next.kind, id: next.id } } : r,
                      ),
                    },
                  }))
                }
              />
              <DeleteButton
                label={`删除 ${rule.value} 规则`}
                onClick={() =>
                  update(({ config: c }) => ({
                    config: { ...c, customRules: (c.customRules ?? []).filter((r) => r.id !== rule.id) },
                  }))
                }
              />
            </>
          }
        />
      ))}
    </div>
  );
}
