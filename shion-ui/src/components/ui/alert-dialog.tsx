import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { dialogSurfaceClass } from './dialog';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Runs the action. Return a promise to keep the dialog open while it is
   * pending; a rejection shows its message in the dialog instead of closing.
   */
  onConfirm: () => unknown;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  cancelLabel?: string;
  /** `danger` styles the confirm button for destructive actions. */
  tone?: 'default' | 'danger';
}

/**
 * Asks the user to confirm an action. Outside presses do not dismiss it;
 * focus starts on Cancel so Enter never confirms by accident.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  pendingLabel,
  cancelLabel = '取消',
  tone = 'default',
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const confirm = async () => {
    setError(null);
    const result = onConfirm();
    if (!(result instanceof Promise)) {
      onClose();
      return;
    }
    setPending(true);
    try {
      await result;
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <BaseAlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop className="fixed inset-0 z-[70] fade-in bg-[var(--scrim)] transition-opacity duration-150 data-ending-style:opacity-0" />
        <BaseAlertDialog.Popup initialFocus={cancelRef} className={dialogSurfaceClass} style={{ width: 400 }}>
          <div className="px-5 pt-4 pb-4">
            <BaseAlertDialog.Title className="text-16 font-medium text-fg">{title}</BaseAlertDialog.Title>
            <BaseAlertDialog.Description className="mt-1 text-13 text-fg-3">{description}</BaseAlertDialog.Description>
            {error && (
              <p role="alert" className="mt-3 rounded-control bg-rose-soft px-3 py-2 text-12 text-rose">
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
            <BaseAlertDialog.Close disabled={pending} render={<Button ref={cancelRef} variant="ghost" />}>
              {cancelLabel}
            </BaseAlertDialog.Close>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
              disabled={pending}
              aria-busy={pending}
              onClick={() => void confirm()}
            >
              {pending ? (pendingLabel ?? confirmLabel) : confirmLabel}
            </Button>
          </div>
        </BaseAlertDialog.Popup>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}
