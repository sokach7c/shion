import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';

/** 玻璃卡片右上角的色彩微光，悬停时略增强；位于内容之下，父级需为 `group/card glass-card`。 */
export function TintGlow({ tint }: { tint: Tint }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute -top-20 -right-16 -z-10 size-40 rounded-full opacity-[0.08] blur-3xl transition-opacity duration-300 group-hover/card:opacity-[0.14]',
        tintClasses[tint].fill,
      )}
    />
  );
}
