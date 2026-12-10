import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject, useRef } from 'react';
import { cn } from '@/lib/utils';

type FocusTarget = RefObject<HTMLElement | null> | false;

interface DialogOverlayProps {
  open: boolean;
  onClose: () => void;
  /** Classes for the popup surface (position, size, look). */
  className: string;
  style?: CSSProperties;
  /** Extra classes for the scrim; pass `false` to render without one. */
  backdropClassName?: string | false;
  /** Element focused on open. Defaults to the popup itself. */
  initialFocus?: FocusTarget;
  /** Element focused on close. Defaults to whatever had focus before opening. */
  finalFocus?: FocusTarget;
  /** Modal overlays trap focus and treat outside presses as dismissal. */
  modal?: boolean;
  ariaLabel?: string;
  /** Escape is left to the page (e.g. a hotkey that also handles other states). */
  escapeHandledByPage?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

/**
 * Base layer for every overlay surface: modal dialogs, the command palette,
 * the mobile navigation drawer and non-modal side sheets.
 */
export function DialogOverlay({
  open,
  onClose,
  className,
  style,
  backdropClassName,
  initialFocus,
  finalFocus,
  modal = true,
  ariaLabel,
  escapeHandledByPage,
  onKeyDown,
  children,
}: DialogOverlayProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BaseDialog.Root
      open={open}
      modal={modal}
      disablePointerDismissal={!modal}
      onOpenChange={(next, details) => {
        if (next) return;
        if (escapeHandledByPage && details.reason === 'escape-key') {
          details.cancel();
          details.allowPropagation();
          return;
        }
        onClose();
      }}
    >
      <BaseDialog.Portal>
        {backdropClassName !== false && (
          <BaseDialog.Backdrop
            className={cn(
              'fixed inset-0 fade-in bg-[var(--scrim)] transition-opacity duration-150 data-ending-style:opacity-0',
              backdropClassName ?? 'z-[70]',
            )}
          />
        )}
        <BaseDialog.Popup
          ref={popupRef}
          aria-label={ariaLabel}
          initialFocus={initialFocus ?? popupRef}
          finalFocus={finalFocus}
          onKeyDown={onKeyDown}
          className={className}
          style={style}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export const DialogTitle = BaseDialog.Title;
export const DialogDescription = BaseDialog.Description;
export const DialogClose = BaseDialog.Close;

const closeButtonClass =
  '-mt-0.5 -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-control text-fg-3 outline-none hover:bg-hover hover:text-fg';

/** Header close button shared by the standard dialogs. */
export function DialogCloseButton() {
  return (
    <DialogClose aria-label="关闭" className={closeButtonClass}>
      <HugeiconsIcon aria-hidden="true" icon={X} className="size-4" strokeWidth={1.5} />
    </DialogClose>
  );
}

/** Centered modal surface. Fades out on close; content must stay in place while it does (`hooks/use-dialog-content`). */
export const dialogSurfaceClass =
  'dialog-in transition-opacity duration-150 data-ending-style:opacity-0 fixed top-1/2 left-1/2 z-[70] flex max-h-[min(720px,calc(100vh-48px))] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-card bg-overlay shadow-modal outline-none';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Leading mark next to the title (e.g. an agent chip). */
  icon?: ReactNode;
  width?: number;
  /** Scrollable body. */
  children: ReactNode;
  footer?: ReactNode;
  bodyClassName?: string;
  /** Extra surface classes, e.g. a taller `max-h-*` for data-heavy dialogs. */
  className?: string;
  initialFocus?: FocusTarget;
  /** Handle keys while the dialog is open (⌘↵ etc.). Return true to swallow. */
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => boolean | undefined;
}

/** Centered modal with scrim. Escape and outside presses close it; focus stays inside. */
export function Dialog({
  open,
  onClose,
  title,
  description,
  icon,
  width = 720,
  children,
  footer,
  bodyClassName,
  className,
  initialFocus,
  onKeyDown,
}: DialogProps) {
  return (
    <DialogOverlay
      open={open}
      onClose={onClose}
      initialFocus={initialFocus}
      className={cn(dialogSurfaceClass, className)}
      style={{ width }}
      onKeyDown={(e) => {
        if (onKeyDown?.(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div className="flex items-start gap-3 px-5 pt-4 pb-3">
        {icon}
        <div className="min-w-0 flex-1">
          <DialogTitle className="text-16 font-medium text-fg">{title}</DialogTitle>
          {description && <DialogDescription className="mt-0.5 text-13 text-fg-3">{description}</DialogDescription>}
        </div>
        <DialogCloseButton />
      </div>
      <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-5', bodyClassName)}>{children}</div>
      {footer && (
        <div className="flex items-center gap-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
          {footer}
        </div>
      )}
    </DialogOverlay>
  );
}

/* ---------------------------------------------------------------------------
 * Composable parts, for dialogs whose layout is owned by the caller
 * (forms with their own header, scroll body and footer).
 * ------------------------------------------------------------------------- */

/** Controlled dialog root for the composable parts. */
export function DialogRoot({
  open,
  onOpenChange,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      {children}
    </BaseDialog.Root>
  );
}

export const DialogTrigger = BaseDialog.Trigger;

interface DialogContentProps {
  className?: string;
  style?: CSSProperties;
  /** Corner close button; off when the content provides its own. */
  showCloseButton?: boolean;
  initialFocus?: FocusTarget;
  /**
   * `stack` (default): padded, scrolling column; `DialogHeader` sits flush and
   * `DialogFooter` bleeds to the edges. `bare`: the caller lays out every region.
   */
  layout?: 'stack' | 'bare';
  children: ReactNode;
}

/** Scrim + centered surface. Size it with `max-w-*` classes (default 440px). */
export function DialogContent({
  className,
  style,
  showCloseButton = true,
  initialFocus,
  layout = 'stack',
  children,
}: DialogContentProps) {
  const sized = className?.includes('max-w-');
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="fixed inset-0 z-[70] fade-in bg-[var(--scrim)] transition-opacity duration-150 data-ending-style:opacity-0" />
      <BaseDialog.Popup
        initialFocus={initialFocus}
        style={style}
        className={cn(dialogSurfaceClass, 'w-full', !sized && 'sm:max-w-[440px]', className)}
      >
        {layout === 'stack' ? (
          <div
            data-layout="stack"
            className="group/dialog flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-5 [&>*]:shrink-0"
          >
            {children}
          </div>
        ) : (
          children
        )}
        {showCloseButton && (
          <span className="absolute top-3 right-3">
            <DialogCloseButton />
          </span>
        )}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}

/** Title block: put a `DialogTitle` and optional `DialogDescription` inside. */
export function DialogHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col gap-0.5 px-5 pt-4 pr-12 pb-3 group-data-[layout=stack]/dialog:p-0 group-data-[layout=stack]/dialog:pr-8 [&>h2]:text-16 [&>h2]:font-medium [&>h2]:text-fg [&>p]:text-13 [&>p]:text-pretty [&>p]:text-fg-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Action bar along the bottom edge. */
export function DialogFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-end gap-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)] group-data-[layout=stack]/dialog:-mx-5 group-data-[layout=stack]/dialog:-mb-5',
        className,
      )}
    >
      {children}
    </div>
  );
}
