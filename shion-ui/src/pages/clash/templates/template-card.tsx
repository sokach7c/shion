import {
  ArrowRight01Icon as ArrowRight,
  EllipsisIcon as Ellipsis,
  EyeIcon as Eye,
  FileAddIcon as FilePlus2,
  PencilIcon as Pencil,
  TrashIcon as Trash2,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { TemplateSummary } from '@/apis/clash';
import { TintGlow } from '@/components/display/tint-glow';
import { addTileClass } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import type { Tint } from '@/constants/tint';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { tintOf } from '@/utils/tint';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
export const formatTemplateDate = (value: string | null) => (value ? dateFormat.format(new Date(value)) : '—');

/** Builtin templates share the accent; user templates take a stable tint from their name. */
export function templateTint(template: TemplateSummary): Tint {
  return template.builtin ? 'orange' : tintOf(template.name);
}

/** File glyph: a folded sheet with three "YAML lines" in the template tint. */
export function TemplateGlyph({ tint, size = 36 }: { tint: Tint; size?: number }) {
  const t = tintClasses[tint];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative flex shrink-0 flex-col justify-center gap-[3px] overflow-hidden rounded-control pr-2.5 pl-2',
        t.soft,
      )}
      style={{ width: size, height: size }}
    >
      <span className={cn('h-[3px] w-full rounded-full opacity-90', t.fill)} />
      <span className={cn('h-[3px] w-3/4 rounded-full opacity-60', t.fill)} />
      <span className={cn('h-[3px] w-1/2 rounded-full opacity-35', t.fill)} />
      <span className="absolute top-0 right-0 size-2 rounded-bl-xs bg-raised/80" />
    </span>
  );
}

/** Proxy-group and rule counts as a two-cell figure strip. */
export function TemplateFigures({ template, className }: { template: TemplateSummary; className?: string }) {
  const cells = [
    { label: '代理组', value: template.proxyGroupCount },
    { label: '规则', value: template.ruleCount },
  ];
  return (
    <dl className={cn('grid grid-cols-2 divide-x divide-line-subtle', className)}>
      {cells.map((cell) => (
        <div key={cell.label} className="flex min-w-0 flex-col gap-0.5 px-4 py-2.5">
          <dt className="text-11 text-fg-3">{cell.label}</dt>
          <dd className="text-20 font-medium figure text-fg">{cell.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 模板卡片（轻玻璃质感）：半透明磨砂表面（`glass-card`）+ 模板色微光；图标、名称与操作菜单，两行说明，
 * 底部为来源 / 更新日期与「使用」。不展示代理组、规则数等统计，详情弹窗中再看。整张卡片点击打开详情。
 */
export function TemplateCard({
  template,
  index,
  onOpen,
  onApply,
  onEdit,
  onDelete,
}: {
  template: TemplateSummary;
  index: number;
  onOpen: () => void;
  onApply: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const tint = templateTint(template);
  const stamp = template.builtin ? null : (template.updatedAt ?? template.createdAt);

  return (
    <article
      aria-labelledby={`template-${template.id}`}
      style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
      className="group/card glass-card flex min-h-[168px] rise-in flex-col rounded-card hover:-translate-y-px motion-reduce:hover:translate-y-0"
    >
      <TintGlow tint={tint} />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <TemplateGlyph tint={tint} />
          <h3 id={`template-${template.id}`} className="min-w-0 flex-1 pt-2 text-14 leading-5 font-medium text-fg">
            {/* The whole card opens the detail; other controls sit above the stretched hit area. */}
            <button
              type="button"
              onClick={onOpen}
              title="查看模板详情"
              className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
            >
              {template.name}
            </button>
          </h3>
          <MenuRoot>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`${template.name} 操作`}
                  className="relative z-10 mt-1 -mr-1.5 text-fg-3 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 data-popup-open:opacity-100 max-md:opacity-100"
                />
              }
            >
              <HugeiconsIcon aria-hidden="true" icon={Ellipsis} />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-36">
              <MenuGroup>
                <MenuItem className="text-13" onClick={onOpen}>
                  <HugeiconsIcon aria-hidden="true" icon={Eye} />
                  查看详情
                </MenuItem>
                <MenuItem className="text-13" onClick={onApply}>
                  <HugeiconsIcon aria-hidden="true" icon={ArrowRight} />
                  用此模板新建订阅
                </MenuItem>
                {onEdit && (
                  <MenuItem className="text-13" onClick={onEdit}>
                    <HugeiconsIcon aria-hidden="true" icon={Pencil} />
                    编辑模板
                  </MenuItem>
                )}
              </MenuGroup>
              {onDelete && (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" className="text-13" onClick={onDelete}>
                    <HugeiconsIcon aria-hidden="true" icon={Trash2} />
                    删除模板
                  </MenuItem>
                </>
              )}
            </MenuContent>
          </MenuRoot>
        </div>
        <p className="line-clamp-2 text-12 leading-[18px] text-pretty text-fg-2">
          {template.description || <span className="text-fg-3">没有填写说明。</span>}
        </p>
      </div>

      <footer className="flex items-center gap-2 px-4 pb-3.5">
        <span
          className={cn(
            'inline-flex h-5 shrink-0 items-center rounded-pill px-2 text-11 font-medium',
            template.builtin ? 'bg-accent-soft text-accent-text' : cn(tintClasses[tint].soft, tintClasses[tint].text),
          )}
        >
          {template.builtin ? '内置' : '我的'}
        </span>
        <span className="min-w-0 flex-1 truncate text-12 text-fg-3 tnum">
          {stamp ? `更新于 ${formatTemplateDate(stamp)}` : '随系统更新'}
        </span>
        {onEdit && (
          <Button variant="outline" size="sm" onClick={onEdit} className="relative z-10">
            编辑
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={onApply}
          className="relative z-10 -mr-1.5 shrink-0 group-hover/card:bg-hover"
        >
          使用
          <HugeiconsIcon
            icon={ArrowRight}
            className="transition-transform duration-200 group-hover/card:translate-x-0.5 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </Button>
      </footer>
    </article>
  );
}

/** First tile in「我的模板」: create online, or save the generator draft as a template. */
export function NewTemplateCard({ onCreate, onUpload }: { onCreate: () => void; onUpload: () => void }) {
  return (
    <div
      className={cn(
        addTileClass,
        'flex min-h-[168px] rise-in flex-col justify-between gap-4 rounded-card bg-[var(--glass-surface)] p-4 text-fg backdrop-blur-lg hover:bg-[var(--glass-surface-hover)]',
      )}
    >
      <div className="flex flex-col gap-3">
        <span className="flex size-9 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
          <HugeiconsIcon icon={FilePlus2} className="size-4" strokeWidth={1.5} aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-14 font-medium text-fg">新建模板</h3>
          <p className="text-12 leading-4 text-pretty text-fg-3">
            从现有模板或空模板开始，创建代理分组并配置分流规则。
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" onClick={onCreate}>
          <HugeiconsIcon aria-hidden="true" icon={FilePlus2} strokeWidth={1.75} />
          在线创建
        </Button>
        <Button variant="ghost" size="sm" onClick={onUpload}>
          <HugeiconsIcon aria-hidden="true" icon={Upload} strokeWidth={1.75} />
          上传当前配置
        </Button>
      </div>
    </div>
  );
}
