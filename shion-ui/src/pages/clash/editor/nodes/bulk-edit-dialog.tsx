import { useMemo, useState } from 'react';
import { SwitchField } from '@/components/form/option-fields';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogHeader, DialogRoot, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { renameNodes } from '@/pages/clash/editor/state/draft-actions';
import { compile, formatNodeName, nameParts } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { collectListenerPorts, useBaseListenerPorts } from '@/pages/clash/editor/state/use-editor-actions';

export function BulkEditDialog({
  open,
  onOpenChange,
  listenerEnabled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listenerEnabled: boolean;
}) {
  const nodes = useEditorStore((s) => s.nodes);
  const config = useEditorStore((s) => s.config);
  const update = useEditorStore((s) => s.update);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [trim, setTrim] = useState(true);
  const [collapse, setCollapse] = useState(false);
  const [startPort, setStartPort] = useState('');
  const basePorts = useBaseListenerPorts(open && listenerEnabled);

  const plan = useMemo(() => {
    const inc = compile(include);
    const exc = compile(exclude);
    let findRe: RegExp | null = null;
    let findError: string | undefined;
    if (find) {
      try {
        findRe = new RegExp(find, 'g');
      } catch {
        findError = '正则表达式无效';
      }
    }
    const errors = { include: inc.error, exclude: exc.error, find: findError };
    const hasError = Boolean(inc.error || exc.error || findError);
    const draft = { config, nodes };
    const matched = hasError ? [] : nodes.filter((n) => (!inc.re || inc.re.test(n.name)) && !exc.re?.test(n.name));
    const renames: { from: string; to: string }[] = [];
    let skipped = 0;
    const preview = matched.slice(0, 50).map((node) => ({
      oldName: node.name,
      status: 'same' as 'same' | 'change' | 'skipped',
      newName: node.name,
      reason: '',
    }));
    matched.forEach((node, index) => {
      const parts = nameParts(node, draft);
      if (!parts.canEditBase) {
        skipped++;
        if (preview[index])
          Object.assign(preview[index], { status: 'skipped', reason: '命名模板无法解析 {name}，已跳过' });
        return;
      }
      let base = findRe ? parts.baseName.replace(findRe, replace) : parts.baseName;
      if (collapse) base = base.replace(/\s+/g, ' ');
      if (trim) base = base.trim();
      if (!base) return;
      const next = parts.tag ? formatNodeName(base, parts.tag, parts.template) : base;
      if (next !== node.name) {
        renames.push({ from: node.name, to: next });
        if (preview[index]) Object.assign(preview[index], { status: 'change', newName: next });
      }
    });
    const changed = preview.filter((p) => p.status !== 'same');
    return {
      errors,
      hasError,
      matched: matched.map((n) => n.name),
      renames,
      skipped,
      preview: find || collapse || trim ? (changed.length ? changed : preview) : preview,
      mode: find ? 'changes' : 'matched',
    };
  }, [nodes, config, include, exclude, find, replace, trim, collapse]);

  const fillPorts = () => {
    if (plan.hasError || plan.matched.length === 0) return toast.warning('暂无匹配节点');
    const start = Number(startPort.trim());
    if (!Number.isInteger(start) || start < 1 || start > 65535) return toast.warning('起始监听端口需为 1-65535 的整数');
    const end = start + plan.matched.length - 1;
    if (end > 65535)
      return toast.warning('监听端口超出范围', {
        description: `命中 ${plan.matched.length} 个节点时，最大监听端口将达到 ${end}`,
      });
    const targets = new Set(plan.matched);
    if (!basePorts.data) return toast.error(basePorts.error?.message ?? '正在检查端口冲突，请稍后重试');
    const reserved = collectListenerPorts(config, basePorts.data, { nodes: targets });
    for (let i = 0; i < plan.matched.length; i++) {
      const conflict = reserved.get(start + i);
      if (conflict) return toast.error(`监听端口冲突：${start + i}`, { description: `已被占用：${conflict}` });
    }
    const ports = { ...(config.listenerPorts ?? {}) };
    plan.matched.forEach((name, i) => {
      ports[name] = start + i;
    });
    update(({ config: c }) => ({ config: { ...c, listenerPorts: ports } }));
    toast.success(`已自动填充监听端口 ${plan.matched.length} 个节点`);
  };

  const clearPorts = () => {
    if (plan.hasError || plan.matched.length === 0) return toast.warning('暂无匹配节点');
    const ports = { ...(config.listenerPorts ?? {}) };
    for (const name of plan.matched) delete ports[name];
    update(({ config: c }) => ({ config: { ...c, listenerPorts: ports } }));
    toast.success(`已批量删除监听端口 ${plan.matched.length} 个节点`);
  };

  const finish = () => {
    if (plan.hasError) return;
    if (plan.renames.length) {
      update((draft) => renameNodes(draft, plan.renames));
      toast.success(
        `已批量重命名 ${plan.renames.length} 个节点`,
        plan.skipped ? { description: `跳过 ${plan.skipped} 个无法解析的节点` } : undefined,
      );
    }
    onOpenChange(false);
  };

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>批量编辑</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="text-12 text-fg-3">
            仅修改节点名中的 {'{name}'} 部分，不改变导入源 tag；筛选基于完整节点名（含 tag）。
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <div className="text-12 text-fg-3">筛选：包含正则（可选）</div>
              <Input
                value={include}
                onChange={(e) => setInclude(e.target.value)}
                placeholder="例如: \[A\]"
                className="font-mono"
              />
              {plan.errors.include && <div className="text-12 text-rose">{plan.errors.include}</div>}
            </div>
            <div className="flex flex-col gap-1">
              <div className="text-12 text-fg-3">筛选：排除正则（可选）</div>
              <Input
                value={exclude}
                onChange={(e) => setExclude(e.target.value)}
                placeholder="例如: (测试|过期)"
                className="font-mono"
              />
              {plan.errors.exclude && <div className="text-12 text-rose">{plan.errors.exclude}</div>}
            </div>
          </div>
          <div className={listenerEnabled ? 'grid gap-3 lg:grid-cols-2' : 'grid gap-3'}>
            <div className="flex flex-col gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-12 text-fg-3">批量重命名</div>
                <div className="shrink-0 text-12 text-fg-3">将修改 {plan.renames.length}</div>
              </div>
              <div className="flex flex-col gap-1">
                <div className="text-12 text-fg-3">查找（正则，可选）</div>
                <Input
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  placeholder="例如: \s+\|\s+"
                  className="font-mono"
                />
                {plan.errors.find && <div className="text-12 text-rose">{plan.errors.find}</div>}
              </div>
              <div className="flex flex-col gap-1">
                <div className="text-12 text-fg-3">替换为</div>
                <Input
                  value={replace}
                  onChange={(e) => setReplace(e.target.value)}
                  placeholder="例如: -"
                  className="font-mono"
                />
                <div className="text-12 text-fg-3">支持 $1、$2… 分组引用；留空表示删除匹配内容</div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <SwitchField label="去除首尾空格" checked={trim} onCheckedChange={setTrim} density="compact" />
                <SwitchField label="空白归一化" checked={collapse} onCheckedChange={setCollapse} density="compact" />
              </div>
            </div>
            {listenerEnabled && (
              <div className="flex flex-col gap-3 rounded-control bg-raised p-3 ring-1 ring-inset ring-line-subtle">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-12 text-fg-3">监听端口批量操作</div>
                  <div className="shrink-0 text-12 text-fg-3">对命中节点生效：{plan.matched.length}</div>
                </div>
                <div className="flex flex-col gap-1">
                  <div className="text-12 text-fg-3">起始监听端口</div>
                  <Input
                    value={startPort}
                    onChange={(e) => setStartPort(e.target.value)}
                    placeholder="例如: 42000"
                    inputMode="numeric"
                    className="font-mono"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <div className="text-12 text-fg-3">批量操作</div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Button
                      variant="strong"
                      onClick={fillPorts}
                      disabled={plan.hasError || plan.matched.length === 0}
                      className="min-h-9 min-w-0 py-2 leading-4 whitespace-normal"
                    >
                      自动填充监听端口
                    </Button>
                    <Button
                      variant="danger"
                      onClick={clearPorts}
                      disabled={plan.hasError || plan.matched.length === 0}
                      className="min-h-9 min-w-0 py-2 leading-4 whitespace-normal"
                    >
                      批量删除监听端口
                    </Button>
                  </div>
                  <div className="text-12 text-fg-3">将按当前节点顺序为命中节点填充监听端口：起始监听端口 + 序号</div>
                </div>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <div className="text-12 text-fg-3">预览</div>
              <div className="text-12 text-fg-3">
                匹配 {plan.matched.length} · 将修改 {plan.renames.length}
                {plan.skipped > 0 ? ` · 跳过 ${plan.skipped}` : ''}
              </div>
            </div>
            {plan.preview.length === 0 ? (
              <div className="py-2 text-12 text-fg-3">
                {plan.mode === 'matched' ? '暂无匹配节点' : '暂无可预览的变更'}
              </div>
            ) : (
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto pr-1">
                {plan.preview.map((item) => (
                  <div
                    key={item.oldName}
                    className="flex flex-col gap-0.5 rounded-pill bg-inset/50 px-2 py-1 text-12 ring-1 ring-inset ring-line-subtle"
                  >
                    <div className="truncate text-fg-3" title={item.oldName}>
                      {item.oldName}
                    </div>
                    {item.status === 'skipped' ? (
                      <div className="truncate text-amber">{item.reason}</div>
                    ) : item.status === 'change' ? (
                      <div className="truncate text-teal" title={item.newName}>
                        {item.newName}
                      </div>
                    ) : (
                      <div className="truncate text-fg-3">无变更</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button variant="strong" onClick={finish} disabled={plan.hasError}>
              完成
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
