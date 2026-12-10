import { useMemo, useState } from 'react';
import type { NodeNameFilter } from '@/apis/clash';
import { SwitchField } from '@/components/form/option-fields';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { lines, nodeOriginName } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';

export function AutoProcessingForm({ onClose }: { onClose: () => void }) {
  const nodes = useEditorStore((s) => s.nodes);
  const filter = useEditorStore((s) => s.config.nodeNameFilter);
  const hasProviders = useEditorStore((s) => (s.config.sources ?? []).some((src) => src.useProxyProviders));
  const patchConfig = useEditorStore((s) => s.patchConfig);
  const [enabled, setEnabled] = useState(filter?.enabled ?? false);
  const [includeEnabled, setIncludeEnabled] = useState(
    filter?.includeEnabled !== false && (filter?.includeRegexes?.length ?? 0) > 0,
  );
  const [excludeEnabled, setExcludeEnabled] = useState(filter?.excludeEnabled !== false);
  const [includeText, setIncludeText] = useState((filter?.includeRegexes ?? []).join('\n'));
  const [excludeText, setExcludeText] = useState((filter?.excludeRegexes ?? []).join('\n'));

  const plan = useMemo(() => {
    const includes = includeEnabled ? lines(includeText) : [];
    const excludes = excludeEnabled ? lines(excludeText) : [];
    const compiled: RegExp[][] = [[], []];
    for (const [index, list] of [includes, excludes].entries()) {
      for (const pattern of list) {
        try {
          compiled[index].push(new RegExp(pattern));
        } catch {
          return { error: `正则无效：${pattern}`, result: null };
        }
      }
    }
    if (!enabled) return { error: undefined, result: null };
    const excluded = nodes.filter((node) => {
      const name = nodeOriginName(node);
      if (compiled[0].length && !compiled[0].some((re) => re.test(name))) return true;
      return compiled[1].some((re) => re.test(name));
    });
    return { error: undefined, result: { raw: nodes.length, excluded, effective: nodes.length - excluded.length } };
  }, [nodes, enabled, includeEnabled, excludeEnabled, includeText, excludeText]);

  const blocksEmpty = Boolean(plan.result && plan.result.raw > 0 && plan.result.effective === 0 && !hasProviders);
  const canSave = !plan.error && !blocksEmpty;

  const save = () => {
    if (!canSave) return;
    const next: NodeNameFilter = {
      enabled,
      includeRegexes: lines(includeText).slice(0, 20),
      excludeRegexes: lines(excludeText).slice(0, 20),
      includeEnabled,
      excludeEnabled,
    };
    patchConfig({ nodeNameFilter: next });
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>自动处理</DialogTitle>
        <DialogDescription className="sr-only">设置按导入名称自动保留或排除节点的规则</DialogDescription>
      </DialogHeader>
      <SwitchField label="启用" checked={enabled} onCheckedChange={setEnabled} />
      <div className="grid gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
        <div className="grid gap-1">
          <div className="flex items-center justify-between gap-4">
            <span className="text-13 leading-none font-medium text-fg">保留正则</span>
            <Switch aria-label="启用保留正则" checked={includeEnabled} onChange={setIncludeEnabled} />
          </div>
          <p className="text-12 leading-relaxed text-fg-3">每行一条，匹配任意一条即可保留。</p>
        </div>
        <Textarea
          value={includeText}
          onChange={(e) => setIncludeText(e.target.value)}
          placeholder="日本|新加坡"
          rows={3}
          className="min-h-20 resize-y break-words"
          aria-label="保留正则"
        />
      </div>
      <div className="grid gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
        <div className="grid gap-1">
          <div className="flex items-center justify-between gap-4">
            <span className="text-13 leading-none font-medium text-fg">排除正则</span>
            <Switch aria-label="启用排除正则" checked={excludeEnabled} onChange={setExcludeEnabled} />
          </div>
          <p className="text-12 leading-relaxed text-fg-3">每行一条，命中节点会被全局排除。</p>
        </div>
        <Textarea
          value={excludeText}
          onChange={(e) => setExcludeText(e.target.value)}
          placeholder="剩余流量|套餐到期|注意事项"
          rows={3}
          className="min-h-20 resize-y break-words"
          aria-label="排除正则"
        />
        {plan.error && (
          <p className="text-12 leading-relaxed text-rose" role="alert">
            {plan.error}
          </p>
        )}
      </div>
      <div
        className="flex flex-col gap-2 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle"
        aria-live="polite"
      >
        <p className="text-12 leading-relaxed text-fg-3">
          导入 {plan.result?.raw ?? nodes.length} · 排除 {plan.result?.excluded.length ?? '—'} · 保留{' '}
          {plan.result?.effective ?? '—'}
        </p>
        {hasProviders && <p className="text-12 leading-relaxed text-fg-3">proxy-providers 不参与。</p>}
        {blocksEmpty && (
          <p className="text-12 leading-relaxed text-rose" role="alert">
            过滤后没有可用节点，请调整规则或关闭过滤。
          </p>
        )}
        {plan.result && (
          <div className="flex flex-col gap-1.5">
            <p className="text-12 font-medium text-fg-3">排除的节点</p>
            {plan.result.excluded.length > 0 ? (
              <div className="flex max-h-48 flex-col gap-1 overflow-y-auto pr-1">
                {plan.result.excluded.map((node) => (
                  <div
                    key={node.name}
                    className="rounded-control bg-rose/[0.06] px-2.5 py-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_15%,transparent)]"
                  >
                    <p className="text-12 leading-relaxed break-words text-fg">{node.name}</p>
                    {nodeOriginName(node) !== node.name && (
                      <p className="mt-0.5 text-12 leading-relaxed break-words text-fg-3">
                        原名：{nodeOriginName(node)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-12 text-fg-3">没有排除的节点</p>
            )}
          </div>
        )}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button variant="strong" onClick={save} disabled={!canSave}>
          保存
        </Button>
      </DialogFooter>
    </>
  );
}
