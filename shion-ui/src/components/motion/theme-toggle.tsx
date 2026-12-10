import { HugeiconsIcon } from '@hugeicons/react';

// beui.dev/components/motion/theme-toggle

import { MoonIcon as Moon, Sun01Icon as Sun } from '@hugeicons/core-free-icons';
import { useTheme } from 'next-themes';
import type { ComponentPropsWithoutRef } from 'react';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';

type ThemeVariant = 'rectangle' | 'circle' | 'circle-blur' | 'blinds';

type RectStart = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center' | 'bottom-up';

interface ThemeToggleProps extends Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'onClick'> {
  /** Animation variant. Default: "rectangle". */
  variant?: ThemeVariant;
  /** Origin direction for the reveal. Default: "bottom-up". */
  start?: RectStart;
  iconClassName?: string;
}

const RECT_FROM: Record<RectStart, string> = {
  'top-left': 'inset(0 100% 100% 0)',
  'top-right': 'inset(0 0 100% 100%)',
  'bottom-left': 'inset(100% 100% 0 0)',
  'bottom-right': 'inset(100% 0 0 100%)',
  center: 'inset(50% 50% 50% 50%)',
  'bottom-up': 'inset(100% 0 0 0)',
};

const CIRCLE_ORIGIN: Record<RectStart, string> = {
  'top-left': '0% 0%',
  'top-right': '100% 0%',
  'bottom-left': '0% 100%',
  'bottom-right': '100% 100%',
  center: '50% 50%',
  'bottom-up': '50% 100%',
};

function useThemeToggle({
  variant = 'rectangle',
  start = 'bottom-up',
}: {
  variant?: ThemeVariant;
  start?: RectStart;
} = {}) {
  const { setTheme, resolvedTheme } = useTheme();
  const reduce = useMediaQuery('(prefers-reduced-motion: reduce)');
  const isDark = resolvedTheme === 'dark';

  /** origin：圆形揭示的圆心（视口像素），通常取触发按钮的中心；省略时使用 start。 */
  const toggle = (origin?: { x: number; y: number }) => {
    const next = isDark ? 'light' : 'dark';

    if (reduce || !('startViewTransition' in document)) {
      setTheme(next);
      return;
    }

    const root = document.documentElement;

    if (variant === 'rectangle') {
      root.style.setProperty('--beui-vt-from', RECT_FROM[start]);
      root.dataset.beuiVt = 'rect';
    } else if (variant === 'blinds') {
      // Slats sweep the whole viewport; there is no origin point to set.
      root.dataset.beuiVt = 'blinds';
    } else {
      root.style.setProperty('--beui-vt-origin', origin ? `${origin.x}px ${origin.y}px` : CIRCLE_ORIGIN[start]);
      root.dataset.beuiVt = variant;
    }

    const vt = (
      document as Document & {
        startViewTransition(cb: () => void): { finished: Promise<void> };
      }
    ).startViewTransition(() => setTheme(next));

    vt.finished.finally(() => {
      delete root.dataset.beuiVt;
    });
  };

  return { isDark, toggle };
}

export function ThemeToggle({
  variant = 'rectangle',
  start = 'bottom-up',
  className,
  iconClassName,
  ...rest
}: ThemeToggleProps) {
  const { isDark, toggle } = useThemeToggle({ variant, start });

  return (
    <button
      type="button"
      aria-label={isDark ? '切换到浅色模式' : '切换到深色模式'}
      title={isDark ? '切换到浅色模式' : '切换到深色模式'}
      onClick={(event) => {
        // 圆形揭示从按钮中心展开
        const box = event.currentTarget.getBoundingClientRect();
        toggle({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
      }}
      className={cn('flex items-center justify-center', className)}
      {...rest}
    >
      <span className={cn('relative inline-grid shrink-0 place-items-center', iconClassName)}>
        {[
          { id: 'moon', icon: Moon, shown: !isDark },
          { id: 'sun', icon: Sun, shown: isDark },
        ].map(({ id, icon, shown }) => (
          <HugeiconsIcon
            key={id}
            aria-hidden="true"
            icon={icon}
            className={cn(
              'col-start-1 row-start-1 transition-[opacity,scale,filter] duration-200 ease-out motion-reduce:transition-none',
              shown ? 'scale-100 opacity-100 blur-[0px]' : 'scale-25 opacity-0 blur-[2px]',
              iconClassName,
            )}
          />
        ))}
      </span>
    </button>
  );
}
