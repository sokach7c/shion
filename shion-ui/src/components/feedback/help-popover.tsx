import { HelpCircleIcon as CircleHelp } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useState } from 'react';
import type { Align, Side } from '@/components/ui/floating';
import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** Question-mark button that explains a field or section in a small popover. */
export function HelpPopover({
  label,
  children,
  className,
  contentClassName,
  side,
  align = 'start',
}: {
  label: string;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  side?: Side;
  align?: Align;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side={side}
      align={align}
      ariaLabel={label}
      className={cn('max-w-[300px] px-3 py-2.5 text-12 leading-5 text-pretty text-fg-2', contentClassName)}
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            'inline-flex size-6 shrink-0 pressable items-center justify-center rounded-pill text-fg-3 outline-none hover:bg-hover hover:text-fg data-popup-open:bg-hover data-popup-open:text-fg',
            className,
          )}
        >
          <HugeiconsIcon aria-hidden="true" icon={CircleHelp} className="size-3.5" strokeWidth={1.75} />
        </button>
      }
    >
      {children}
    </Popover>
  );
}
