import type { ComponentPropsWithRef } from 'react';
import { cn } from '@/lib/utils';

type BadgeVariant = 'outline' | 'secondary' | 'accent';

const variants: Record<BadgeVariant, string> = {
  outline: 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
  secondary: 'bg-active text-fg-2',
  accent: 'bg-accent-soft text-accent-text',
};

type BadgeProps = ComponentPropsWithRef<'span'> & { variant?: BadgeVariant };

/** Small pill for counts, protocols and flags. */
export function Badge({ variant = 'outline', className, ...rest }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] max-w-full shrink-0 items-center gap-1 rounded-pill px-1.5 text-11 font-medium whitespace-nowrap [&>svg]:size-3',
        variants[variant],
        className,
      )}
      {...rest}
    />
  );
}
