import { Drawer as BaseDrawer } from '@base-ui/react/drawer';
import { XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode, RefObject } from 'react';
import { cn } from '@/lib/utils';

type DrawerSide = 'right' | 'left' | 'bottom';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  side?: DrawerSide;
  title: ReactNode;
  description?: ReactNode;
  /** Width for side drawers, maximum height for the bottom drawer. */
  size?: number;
  children: ReactNode;
  footer?: ReactNode;
  initialFocus?: RefObject<HTMLElement | null>;
  /** Leading mark next to the title. */
  icon?: ReactNode;
  /** Keep the content mounted while closed (preserves its state). */
  keepMounted?: boolean;
  /** Replaces the default body padding and scrolling, for content that manages its own. */
  bodyClassName?: string;
}

const swipeDirection = { right: 'right', left: 'left', bottom: 'down' } as const;

const placement: Record<DrawerSide, string> = {
  right:
    'sheet-in top-2 right-2 bottom-2 w-[min(var(--drawer-size),calc(100vw-16px))] data-ending-style:[translate:calc(100%+8px)_0]',
  left: 'drawer-in-left top-2 bottom-2 left-2 w-[min(var(--drawer-size),calc(100vw-16px))] data-ending-style:[translate:calc(-100%-8px)_0]',
  bottom:
    'drawer-in-bottom inset-x-2 bottom-2 mx-auto max-h-[min(var(--drawer-size),calc(100dvh-64px))] max-w-[640px] data-ending-style:[translate:0_calc(100%+8px)]',
};

/**
 * Modal panel that slides in from an edge. Escape, an outside press or a
 * swipe towards its edge closes it; focus stays inside while open.
 */
export function Drawer({
  open,
  onClose,
  onOpenChangeComplete,
  side = 'right',
  title,
  description,
  size = side === 'bottom' ? 560 : 420,
  children,
  footer,
  initialFocus,
  icon,
  keepMounted,
  bodyClassName,
}: DrawerProps) {
  return (
    <BaseDrawer.Root
      open={open}
      onOpenChangeComplete={onOpenChangeComplete}
      swipeDirection={swipeDirection[side]}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <BaseDrawer.Portal keepMounted={keepMounted}>
        <BaseDrawer.Backdrop className="fixed inset-0 z-[70] fade-in bg-[var(--scrim)] transition-opacity duration-200 data-ending-style:opacity-0" />
        <BaseDrawer.Viewport className="pointer-events-none fixed inset-0 z-[70]">
          <BaseDrawer.Popup
            initialFocus={initialFocus}
            style={{ ['--drawer-size' as string]: `${size}px` }}
            className={cn(
              'pointer-events-auto fixed flex flex-col overflow-hidden rounded-card bg-overlay shadow-modal outline-none',
              '[translate:var(--drawer-swipe-movement-x,0px)_var(--drawer-swipe-movement-y,0px)] transition-[translate,opacity] duration-200 ease-[var(--ease-out)] data-ending-style:opacity-0 data-swiping:transition-none',
              placement[side],
            )}
          >
            {side === 'bottom' && (
              <span aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-[var(--line-strong)]" />
            )}
            <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3 shadow-[inset_0_-1px_0_var(--line-subtle)]">
              {icon}
              <div className="min-w-0 flex-1">
                <BaseDrawer.Title className="text-16 font-medium text-fg">{title}</BaseDrawer.Title>
                {description && (
                  <BaseDrawer.Description className="mt-0.5 text-13 text-fg-3">{description}</BaseDrawer.Description>
                )}
              </div>
              <BaseDrawer.Close
                aria-label="关闭"
                className="-mt-0.5 -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg"
              >
                <HugeiconsIcon aria-hidden="true" icon={X} className="size-4" strokeWidth={1.5} />
              </BaseDrawer.Close>
            </div>
            <BaseDrawer.Content
              className={bodyClassName ?? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4'}
            >
              {children}
            </BaseDrawer.Content>
            {footer && (
              <div className="flex shrink-0 items-center gap-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
                {footer}
              </div>
            )}
          </BaseDrawer.Popup>
        </BaseDrawer.Viewport>
      </BaseDrawer.Portal>
    </BaseDrawer.Root>
  );
}
