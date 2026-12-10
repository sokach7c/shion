import type { IconSvgElement } from '@hugeicons/react';
import type { ComponentProps, ReactNode } from 'react';
import { EmptyState } from '@/components/feedback/notice';
import { cn } from '@/lib/utils';

/** 仪表盘卡片：与服务器监控卡片同样的表面与描边。 */
export function Card({ className, ...props }: ComponentProps<'section'>) {
  return (
    <section
      className={cn(
        'flex min-w-0 rise-in flex-col rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  note,
  extra,
  className,
}: {
  title: string;
  note?: ReactNode;
  extra?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-4 gap-y-1', className)}>
      <div className="min-w-0">
        <h2 className="text-13 font-medium text-fg">{title}</h2>
        {note && <p className="mt-0.5 text-12 text-fg-3">{note}</p>}
      </div>
      {extra}
    </div>
  );
}

/** 卡片内空状态。 */
export function CardEmpty({ icon, children }: { icon?: IconSvgElement; children: ReactNode }) {
  return <EmptyState framed={false} size="sm" icon={icon} description={children} className="min-h-24 flex-1" />;
}
