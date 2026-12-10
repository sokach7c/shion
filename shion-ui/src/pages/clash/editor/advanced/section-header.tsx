import { ChevronRightIcon as ChevronRight } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { createContext, type ReactNode, useContext } from 'react';
import { cn } from '@/lib/utils';

/** 分页展示时（高级模式左侧菜单）提供的分区说明；存在时标题渲染为静态面板标题。 */
export const SectionPaneContext = createContext<{ description?: string } | null>(null);

/** 分区标题：图标方块 + 标题 + 右侧摘要标签，展开箭头带旋转过渡。 */
export function SectionHeader({
  icon: Icon,
  title,
  badge,
  isExpanded,
  onToggle,
}: {
  icon: IconSvgElement;
  title: string;
  badge?: ReactNode;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const pane = useContext(SectionPaneContext);
  if (pane)
    return (
      <div className="relative z-10 flex min-w-0 items-center gap-3 border-b border-line-subtle bg-overlay/95 px-4 py-3 backdrop-blur sm:px-5">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text [&_svg]:size-4"
        >
          <HugeiconsIcon aria-hidden="true" icon={Icon} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="truncate text-13 font-medium text-fg">{title}</h3>
          {pane.description && <p className="truncate text-12 text-fg-3">{pane.description}</p>}
        </div>
        {badge && <div className="flex shrink-0 items-center gap-1.5 max-sm:hidden">{badge}</div>}
      </div>
    );
  return (
    <div className="flex w-full min-w-0 items-center gap-2 rounded-control py-1 pr-1 pl-1.5 transition-colors hover:bg-hover">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-pill py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <HugeiconsIcon
          icon={ChevronRight}
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none',
            isExpanded && 'rotate-90',
          )}
        />
        <span
          aria-hidden
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-pill transition-colors duration-200 [&_svg]:size-3.5',
            isExpanded ? 'bg-accent-soft text-accent-text' : 'bg-inset text-fg-3',
          )}
        >
          <HugeiconsIcon aria-hidden="true" icon={Icon} />
        </span>
        <span className="truncate text-13 font-medium text-fg">{title}</span>
      </button>
      {badge && <div className="flex shrink-0 items-center gap-1.5">{badge}</div>}
    </div>
  );
}

/** 分区内容：与标题文字左对齐，展开时淡入下滑。 */
export function sectionBody(extra?: string) {
  return cn('section-body mt-1.5 rise-in pl-[2.625rem] motion-reduce:animate-none max-sm:pl-1.5', extra);
}
