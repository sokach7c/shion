import type { ReactNode } from 'react';
import { DialogContent } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** Dialog surface for forms: header, scrolling body and footer stack inside. Default width 600px. */
export function FormDialogContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <DialogContent
      layout="bare"
      className={cn('max-h-[calc(100dvh-32px)]', !className?.includes('max-w-') && 'sm:max-w-[600px]', className)}
    >
      {children}
    </DialogContent>
  );
}

export function FormDialogBody({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 pt-1 pb-5 [&>*]:shrink-0',
        className,
      )}
    >
      {children}
    </div>
  );
}
