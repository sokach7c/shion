import { cn } from '@/lib/utils';

interface BrandMarkProps {
  size?: number;
  className?: string;
  /** Hide from assistive tech when a visible name sits next to it. */
  decorative?: boolean;
}

/** Shion mark: an open ring with a node at its gap, on the accent tile. */
function BrandMark({ size = 24, className, decorative }: BrandMarkProps) {
  return (
    <span
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'Shion' })}
      className={cn(
        'inline-flex shrink-0 items-center justify-center bg-accent text-on-accent shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.18)]',
        className,
      )}
      style={{ width: size, height: size, borderRadius: Math.max(5, Math.round(size * 0.28)) }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} fill="none" aria-hidden="true">
        <path d="M17.2 6.8A7.35 7.35 0 1 0 17.2 17.2" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="18.6" cy="12" r="2.1" fill="currentColor" />
      </svg>
    </span>
  );
}

/** Mark plus the product name. */
export function BrandLockup({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <BrandMark size={size} decorative />
      <span className="text-14 font-semibold tracking-[-0.01em] text-fg">Shion</span>
    </span>
  );
}
