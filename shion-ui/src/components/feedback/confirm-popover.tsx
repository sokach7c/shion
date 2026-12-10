import {
  HelpCircleIcon as CircleHelp,
  CircleXIcon as CircleX,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Align, Side } from '@/components/ui/floating';
import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { ConfirmationVariant } from '@/stores/confirmation';

/** Icon and tinted well per confirmation tone; shared with the modal `ConfirmDialogHost`. */
const confirmTone: Record<ConfirmationVariant, { icon: typeof CircleX; well: string }> = {
  destructive: {
    icon: CircleX,
    well: 'bg-rose-soft text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_25%,transparent)]',
  },
  warning: {
    icon: TriangleAlert,
    well: 'bg-amber/10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_25%,transparent)]',
  },
  default: { icon: CircleHelp, well: 'bg-accent-soft text-accent-text shadow-[inset_0_0_0_1px_var(--line-subtle)]' },
};

export function ConfirmMark({ variant, size = 'md' }: { variant: ConfirmationVariant; size?: 'sm' | 'md' }) {
  const tone = confirmTone[variant];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-control',
        size === 'md' ? 'size-9' : 'size-7',
        tone.well,
      )}
    >
      <HugeiconsIcon icon={tone.icon} className={size === 'md' ? 'size-4.5' : 'size-3.5'} strokeWidth={1.75} />
    </span>
  );
}

/**
 * Anchored confirmation for an action triggered inside a dialog or drawer (or any in-place button):
 * opens next to the trigger instead of stacking a second modal and scrim. `onConfirm` may be async;
 * the popover stays open with a pending label until it settles, then closes. Menu items whose trigger
 * disappears on click keep using `confirmDialog`.
 */
export function ConfirmPopover({
  trigger,
  title,
  description,
  confirmText = '确定',
  cancelText = '取消',
  variant = 'default',
  side = 'top',
  align = 'end',
  onConfirm,
}: {
  /** Button that opens the confirmation; its own `onClick` is not needed. */
  trigger: ReactElement;
  title: ReactNode;
  description?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: ConfirmationVariant;
  side?: Side;
  align?: Align;
  onConfirm: () => unknown;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  async function confirm() {
    setPending(true);
    try {
      await onConfirm();
    } finally {
      setPending(false);
      setOpen(false);
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => !pending && setOpen(next)}
      trigger={trigger}
      side={side}
      align={align}
      ariaLabel={typeof title === 'string' ? title : '确认操作'}
      initialFocus={variant === 'destructive' ? cancelRef : confirmRef}
      className="w-[320px] max-w-[calc(100vw-32px)] p-0"
    >
      <div className="flex items-start gap-3 px-3.5 pt-3.5 pb-3">
        <ConfirmMark variant={variant} size="sm" />
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-13 font-medium text-fg">{title}</p>
          {description && (
            <p className="mt-1 text-12 leading-5 text-pretty whitespace-pre-wrap text-fg-3">{description}</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1.5 px-3.5 pb-3">
        <Button ref={cancelRef} size="sm" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
          {cancelText}
        </Button>
        <Button
          ref={confirmRef}
          size="sm"
          variant={variant === 'destructive' ? 'danger' : 'primary'}
          disabled={pending}
          onClick={() => void confirm()}
        >
          {pending ? '处理中…' : confirmText}
        </Button>
      </div>
    </Popover>
  );
}
