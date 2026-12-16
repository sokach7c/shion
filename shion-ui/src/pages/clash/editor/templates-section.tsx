import {
  ChevronRightIcon as ChevronRight,
  FileCodeIcon as FileCode,
  Loading03Icon as Loader2,
  Search01Icon as Search,
  SearchRemoveIcon as SearchRemove,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { listTemplatesApi, type TemplateType } from '@/apis/clash';
import { SignalBars } from '@/components/display/cells';
import { LoadingBlock } from '@/components/feedback/loading';
import { addTileClass, EmptyState } from '@/components/feedback/notice';
import { ComposeHeader, IconInput } from '@/components/form/compose';
import { FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { templatesKey } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useApplyTemplate, useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { initialsOf } from '@/utils/avatar';
import { tintOf } from '@/utils/tint';

const builtinTemplates: { id: TemplateType; name: string; description: string; level: number }[] = [
  { id: 'minimal', name: '精简版', description: '基础代理组 + 国内外分流', level: 1 },
  { id: 'standard', name: '标准版', description: '完整代理组 + 常用规则', level: 2 },
  { id: 'personal', name: '个人版', description: '标准版 + 独立 AI + Spotify、推特、云服务与支付', level: 3 },
  { id: 'full', name: '完整版', description: '全部功能 + 扩展规则集', level: 4 },
];

/** 把模板应用到当前草稿（保留导入源与节点） */
function CatalogDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [search, setSearch] = useState('');
  const list = useQuery({
    queryKey: templatesKey('mine'),
    queryFn: ({ signal }) => listTemplatesApi('mine', signal),
    enabled: open,
  });
  const apply = useApplyTemplate(() => {
    onOpenChange(false);
    setSearch('');
  });
  const keyword = search.trim().toLowerCase();
  const items = (list.data ?? []).filter(
    (t) => !keyword || t.name.toLowerCase().includes(keyword) || t.description.toLowerCase().includes(keyword),
  );
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <FormDialogContent className="sm:max-w-140">
        <FormDialogBody className="gap-4">
          <ComposeHeader title="我的模板" description="套用后保留当前的导入源与节点，只替换分组与规则。" />
          <IconInput
            icon={Search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索名称或说明…"
            aria-label="搜索模板"
            autoFocus
          />
          {list.isPending ? (
            <LoadingBlock label="正在加载模板…" className="min-h-40" />
          ) : list.error ? (
            <div role="alert" className="flex items-center gap-2 py-6 text-12 text-rose">
              {list.error.message}
              <Button variant="outline" size="xs" onClick={() => void list.refetch()}>
                重试
              </Button>
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              size="sm"
              icon={keyword ? SearchRemove : FileCode}
              description={keyword ? '没有匹配的模板' : '还没有保存的模板，可在生成配置后上传为模板。'}
            />
          ) : (
            <ul className="-mx-1 flex max-h-[420px] flex-col gap-1 overflow-auto px-1">
              {items.map((t, index) => {
                const tint = tintOf(t.name);
                const applying = apply.isPending && apply.variables?.id === t.id;
                return (
                  <li
                    key={t.id}
                    className="group/item flex rise-in items-center gap-3 rounded-control p-2.5 transition-colors hover:bg-hover"
                    style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-control text-12 font-semibold',
                        tintClasses[tint].soft,
                        tintClasses[tint].text,
                      )}
                    >
                      {initialsOf(t.name)}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-13 font-medium">{t.name}</span>
                      <span className="truncate text-12 text-fg-3">
                        {t.proxyGroupCount ?? '—'} 代理组 · {t.ruleCount ?? '—'} 规则集
                        {t.description && ` · ${t.description}`}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => apply.mutate({ id: t.id, name: t.name })}
                      disabled={apply.isPending}
                      className="shrink-0 bg-transparent transition-colors group-hover/item:bg-accent-soft group-hover/item:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_50%,transparent)]"
                    >
                      {applying ? <HugeiconsIcon aria-hidden="true" icon={Loader2} className="animate-spin" /> : '使用'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </FormDialogBody>
        <FormDialogFooter message={list.data ? `${items.length} / ${list.data.length} 个模板` : undefined}>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </FormDialogFooter>
      </FormDialogContent>
    </DialogRoot>
  );
}

const optionClass =
  'group/option relative flex w-full min-w-0 items-center gap-3 rounded-control px-3 py-2.5 text-left transition-[background-color,box-shadow] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent/60';

export function TemplatesSection() {
  const meta = useClashMeta();
  const template = useEditorStore((s) => s.config.template);
  const appliedId = useEditorStore((s) => s.config.appliedTemplateId);
  const apply = useApplyTemplate();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const counts = new Map((meta.data?.templates ?? []).map((t) => [t.id, t]));
  // 套用了“我的模板”后，内置模板单选不再高亮
  const selected = !appliedId || appliedId.startsWith('builtin-') ? (template ?? 'personal') : null;

  return (
    <>
      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className="sr-only">分流模板</legend>
        {builtinTemplates.map((item) => {
          const active = selected === item.id;
          const applying = apply.isPending && apply.variables?.id === `builtin-${item.id}`;
          const count = counts.get(item.id);
          return (
            <label
              key={item.id}
              className={cn(
                optionClass,
                'cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-accent/60 has-[:disabled]:cursor-wait',
                active
                  ? 'bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_60%,transparent),0_0_0_3px_var(--accent-soft)]'
                  : 'bg-surface shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--line)_70%,transparent)] hover:bg-hover hover:shadow-[inset_0_0_0_1px_var(--line)]',
              )}
            >
              <input
                type="radio"
                name="clash-builtin-template"
                value={item.id}
                checked={active}
                disabled={apply.isPending}
                onChange={() => !active && apply.mutate({ id: `builtin-${item.id}`, name: item.name })}
                className="sr-only"
              />
              <span
                aria-hidden
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center rounded-full transition-colors duration-200',
                  active
                    ? 'shadow-[inset_0_0_0_1px_var(--accent)]'
                    : 'shadow-[inset_0_0_0_1px_var(--line)] group-hover/option:shadow-[inset_0_0_0_1px_var(--fg-3)]',
                )}
              >
                {applying ? (
                  <HugeiconsIcon aria-hidden="true" icon={Loader2} className="size-3 animate-spin text-accent-text" />
                ) : (
                  <span
                    className={cn(
                      'size-2 rounded-full bg-accent transition-transform duration-200 motion-reduce:transition-none',
                      active ? 'scale-100' : 'scale-0',
                    )}
                  />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-13 font-medium">
                  {item.name}
                  <SignalBars level={item.level} className={active ? 'text-accent-text' : 'text-fg-3'} />
                </span>
                <span className="truncate text-12 text-fg-3">{item.description}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5 text-11 text-fg-3 tabular-nums">
                <span>{count?.groupCount ?? '—'} 代理组</span>
                <span>{count?.ruleCount ?? '—'} 规则集</span>
              </span>
            </label>
          );
        })}
        <button
          type="button"
          onClick={() => setCatalogOpen(true)}
          className={cn(
            optionClass,
            !selected
              ? 'bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_60%,transparent)]'
              : addTileClass,
          )}
        >
          <span
            aria-hidden
            className="flex size-4 shrink-0 items-center justify-center text-fg-3 group-hover/option:text-accent-text"
          >
            <HugeiconsIcon aria-hidden="true" icon={FileCode} className="size-3.5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-13 font-medium">{selected ? '我的模板' : '已套用我的模板'}</span>
            <span className="truncate text-12 text-fg-3">选择并套用已保存的配置模板</span>
          </span>
          <HugeiconsIcon
            icon={ChevronRight}
            aria-hidden
            className="size-3.5 shrink-0 text-fg-3 transition-transform duration-200 group-hover/option:translate-x-0.5 motion-reduce:transition-none"
          />
        </button>
      </fieldset>
      <CatalogDialog open={catalogOpen} onOpenChange={setCatalogOpen} />
    </>
  );
}
