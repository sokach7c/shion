import type { ReactNode } from 'react';
import { Loader, type LoaderVariant } from '@/components/motion/loader';
import { cn } from '@/lib/utils';

/*
 * 加载状态统一使用 motion/loader 的动画，不使用骨架屏或顶部进度条。
 * 行内用 `Spinner` / `LoadingText`，区块用 `LoadingBlock`，页面级用 `PageLoading` / `ScreenLoading`。
 */

/** Small rotating ring for inline loading. Inherits the text colour; decorative. */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex shrink-0', className)}>
      <Loader variant="spinner" size={size} speed={0.9} label="" />
    </span>
  );
}

/** One-line loading status: spinner plus a short description. */
export function LoadingText({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="status" className={cn('flex items-center gap-2 text-12 text-fg-3', className)}>
      <Spinner />
      <span className="min-w-0 truncate">{children}</span>
    </p>
  );
}

/**
 * Centered loader with a caption, for a card, list or table body that is still loading.
 * Fades in after a short delay so fast loads don't flash.
 */
export function LoadingBlock({
  label = '正在加载…',
  variant = 'dot-matrix',
  size = 22,
  className,
}: {
  label?: ReactNode;
  variant?: LoaderVariant;
  size?: number;
  className?: string;
}) {
  return (
    <div role="status" className={cn('flex min-h-28 loading-in flex-col items-center justify-center gap-3', className)}>
      <span aria-hidden="true" className="inline-flex text-accent">
        <Loader variant={variant} size={size} label="" />
      </span>
      {label && <span className="text-12 text-fg-3">{label}</span>}
    </div>
  );
}

/** Console page placeholder while a route chunk or the page's first query loads. */
export function PageLoading({ label = '正在加载页面…', className }: { label?: string; className?: string }) {
  return <LoadingBlock label={label} size={28} className={cn('h-full min-h-40 flex-1', className)} />;
}

/** Full-screen placeholder for pages outside the console layout (sign-in, my subscription, errors). */
export function ScreenLoading({ label = '正在加载…' }: { label?: string }) {
  return (
    <main className="flex min-h-svh flex-col bg-canvas">
      <LoadingBlock label={label} size={32} className="flex-1 text-13" />
    </main>
  );
}
