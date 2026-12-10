import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

interface MonogramProps {
  label: string;
  initials: string;
  hue: number;
  size?: number;
  /** Circles for people, rounded-xs squares for companies. */
  shape?: 'circle' | 'square';
  className?: string;
}

export function Monogram({ label, initials, hue, size = 16, shape = 'square', className }: MonogramProps) {
  const fontSize = shape === 'circle' ? Math.round(size * 0.425 * 2) / 2 : Math.round(size * 0.46 * 2) / 2;
  const radius = Math.max(3.5, Math.round(size / 4));
  const style = {
    width: size,
    height: size,
    fontSize: `${fontSize}px`,
    borderRadius: shape === 'circle' ? '9999px' : `${radius}px`,
    '--mono-h': hue,
  } as CSSProperties;
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center font-semibold monogram select-none',
        shape === 'circle' ? 'tracking-[0.01em]' : 'tracking-[0.02em]',
        className,
      )}
      style={style}
    >
      {initials}
    </span>
  );
}
