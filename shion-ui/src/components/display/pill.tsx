import type { ReactNode } from 'react';
import type { Tint } from '@/constants/tint';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';

export type PillTone = 'neutral' | 'accent' | Exclude<Tint, 'orange' | 'lime'>;

/** Small protocol / state badge. */
export function Pill({
  children,
  tone = 'neutral',
  mono,
  className,
}: {
  children: ReactNode;
  tone?: PillTone;
  mono?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-xs px-1.5 text-11 font-medium whitespace-nowrap',
        tone === 'neutral' && 'bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
        tone === 'accent' && 'bg-accent-soft text-accent-text',
        tone !== 'neutral' && tone !== 'accent' && cn(tintClasses[tone].soft, tintClasses[tone].text),
        mono && 'font-mono font-normal',
        className,
      )}
    >
      {children}
    </span>
  );
}
