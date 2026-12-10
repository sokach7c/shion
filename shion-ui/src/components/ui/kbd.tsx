import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface KbdProps {
  children: ReactNode;
  /** `raised` draws a filled key cap; `flat` only an outline (used inside hints). */
  variant?: 'raised' | 'flat' | 'on-accent' | 'on-strong';
  className?: string;
}

export function Kbd({ children, variant = 'raised', className }: KbdProps) {
  return (
    <kbd
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded-xs px-1 font-mono text-10 font-medium tracking-normal',
        variant === 'raised' && 'bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line),0_1px_0_var(--line)]',
        variant === 'flat' && 'text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]',
        variant === 'on-accent' && 'bg-black/10 text-on-accent/75',
        variant === 'on-strong' && 'bg-[color-mix(in_oklab,var(--fg-on-strong)_12%,transparent)] text-fg-on-strong/70',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** A row of key caps, e.g. ⌘ K. */
export function Keys({
  keys,
  variant,
  className,
}: {
  keys: string[];
  variant?: KbdProps['variant'];
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-0.5', className)}>
      {keys.map((k) => (
        <Kbd key={k} variant={variant}>
          {k}
        </Kbd>
      ))}
    </span>
  );
}
