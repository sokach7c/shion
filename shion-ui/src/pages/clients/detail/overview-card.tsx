import type { ReactNode } from 'react';
import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * 概览卡片：沿用工作区默认卡片（与 RecordPanel、仪表盘卡片相同的表面、描边与 16px 内边距），
 * 标题行左侧为标题与计数，右侧放筛选、操作或简短说明。
 * `flush` 时正文贴边并以分隔线与标题行隔开（图表自带内边距）。
 */
export function OverviewCard({
  title,
  count,
  actions,
  flush = false,
  level = 2,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  count?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  level?: 2 | 3;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'flex min-w-0 flex-col gap-3 overflow-hidden rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        className,
      )}
    >
      <div className="flex min-h-6 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <Heading id={id} className="flex min-w-0 items-center gap-2 text-13 font-medium text-fg">
          {title}
          {count !== undefined && <span className="font-normal text-fg-3 tnum">{count}</span>}
        </Heading>
        {actions && (
          <div className="flex min-w-0 items-center gap-2 text-12 whitespace-nowrap text-fg-3">{actions}</div>
        )}
      </div>
      <div className={cn('min-w-0', flush && '-mx-4 -mb-4 border-t border-line-subtle', bodyClassName)}>{children}</div>
    </section>
  );
}
