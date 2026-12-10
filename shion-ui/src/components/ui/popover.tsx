import { Popover as BasePopover } from '@base-ui/react/popover';
import { type ReactElement, type ReactNode, type RefObject, useRef } from 'react';
import { cn } from '@/lib/utils';
import { type Align, floatingCollision, floatingGap, floatingPadding, type Side } from './floating';

interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Element that toggles the panel; receives `aria-expanded` and `data-popup-open`. */
  trigger: ReactElement;
  side?: Side;
  align?: Align;
  gap?: number;
  className?: string;
  ariaLabel?: string;
  /** Element focused when the panel opens; defaults to the panel itself. */
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/** Floating panel anchored to its trigger. Closes on outside press and Escape. */
export function Popover({
  open,
  onOpenChange,
  trigger,
  side = 'bottom',
  align = 'start',
  gap = floatingGap,
  className,
  ariaLabel,
  initialFocus,
  children,
}: PopoverProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BasePopover.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner
          className="z-[80] outline-none"
          side={side}
          align={align}
          sideOffset={gap}
          collisionPadding={floatingPadding}
          collisionAvoidance={floatingCollision}
        >
          <BasePopover.Popup
            ref={popupRef}
            aria-label={ariaLabel}
            initialFocus={initialFocus ?? popupRef}
            className={cn('popover-in rounded-card bg-overlay p-1 shadow-popover outline-none', className)}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
