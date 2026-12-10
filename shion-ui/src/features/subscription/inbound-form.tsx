import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 入站授权表单的一行：左侧固定宽度标签，右侧控件；窄屏时上下排列。套餐与直绑共用。 */
export function InboundFieldRow({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('grid min-w-0 items-start gap-x-3 gap-y-1.5 sm:grid-cols-[4.5rem_minmax(0,1fr)]', className)}>
      <span className="text-12 text-fg-3 sm:flex sm:min-h-7 sm:items-center">{label}</span>
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </div>
  );
}
