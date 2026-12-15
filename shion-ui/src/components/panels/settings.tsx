import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { type ReactNode, useId, useState } from 'react';
import { ComposeForm, SubmitKbd } from '@/components/form/compose';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/drawer';
import { Switch } from '@/components/ui/switch';
import { useFormClose } from '@/hooks/use-form-close';
import { cn } from '@/lib/utils';

/**
 * Settings-style editing pieces shared by the proxy pages (套餐 / 外部入站 / 证书):
 * label-left rows inside cards, an editor drawer with a sticky footer, and small inputs.
 */

/** Square icon well used in drawer and card headers. */
export function IconWell({ icon: Icon, size = 'md' }: { icon: IconSvgElement; size?: 'sm' | 'md' }) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
        size === 'md' ? 'size-8' : 'size-7',
      )}
    >
      <HugeiconsIcon
        icon={Icon}
        className={size === 'md' ? 'size-4' : 'size-3.5'}
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </span>
  );
}

export function SettingsCard({
  title,
  description,
  icon,
  aside,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: IconSvgElement;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn('shrink-0 overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]', className)}
    >
      <header className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-3">
        <div className="flex min-w-0 items-start gap-3">
          {icon && <IconWell icon={icon} size="sm" />}
          <div className="min-w-0">
            <h3 className="text-13 font-medium text-fg">{title}</h3>
            {description && <p className="mt-0.5 text-12 leading-relaxed text-pretty text-fg-3">{description}</p>}
          </div>
        </div>
        {aside}
      </header>
      <div className="flex flex-col border-t border-line-subtle [&>*+*]:border-t [&>*+*]:border-line-subtle">
        {children}
      </div>
    </section>
  );
}

/** Setting row: label and hint on the left, control on the right; `stacked` puts the control below. */
export function Row({
  label,
  hint,
  htmlFor,
  error,
  stacked,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  error?: string | null;
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 px-4 py-3',
        !stacked && 'sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] sm:items-center sm:gap-6',
      )}
    >
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-13 font-medium text-fg">
          {label}
        </label>
        {hint && <p className="mt-0.5 text-12 leading-relaxed text-pretty text-fg-3">{hint}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {children}
        {error && <p className="text-12 text-rose">{error}</p>}
      </div>
    </div>
  );
}

/** Switch setting inside a SettingsCard. */
export function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-6 px-4 py-3">
      <div className="min-w-0">
        <span id={id} className="text-13 font-medium text-fg">
          {label}
        </span>
        {hint && <p className="mt-0.5 text-12 leading-relaxed text-pretty text-fg-3">{hint}</p>}
      </div>
      <Switch aria-labelledby={id} checked={checked} onChange={onCheckedChange} disabled={disabled} size="md" />
    </div>
  );
}

/**
 * Editing drawer: header, scrolling form body and a footer with the error and actions. ⌘/Ctrl + Enter submits.
 * Create / assign / import flows use compose-style dialogs instead (see plan-forms.tsx, import-dialog.tsx).
 */
export function EditorSheet({
  draft,
  open,
  wide,
  onOpenChange,
  title,
  description,
  icon,
  error,
  submitLabel,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  icon?: IconSvgElement;
  error?: string | null;
  submitLabel: string;
  onSubmit: () => void | Promise<void>;
  children: ReactNode;
  draft?: unknown;
  /** Wide drawer for two-column editors. */
  wide?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const close = useFormClose(draft, saving, () => onOpenChange(false));
  const form = (
    <ComposeForm
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving) return;
        setSaving(true);
        try {
          await onSubmit();
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain bg-canvas/40 p-4 [&>*]:shrink-0">
        {children}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
        <p className="min-w-0 text-12 text-rose" aria-live="polite">
          {error}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" onClick={close} disabled={saving}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? '保存中…' : submitLabel}
            <SubmitKbd />
          </Button>
        </div>
      </div>
    </ComposeForm>
  );

  return (
    <Drawer
      open={open}
      onClose={close}
      size={wide ? 960 : 576}
      title={title}
      description={description}
      icon={icon && <IconWell icon={icon} />}
      bodyClassName="flex min-h-0 flex-1 flex-col"
    >
      {form}
    </Drawer>
  );
}

/** Read-only drawer for viewing content (usage, subscription links…). */
export function ViewSheet({
  open,
  onOpenChange,
  icon,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: IconSvgElement;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Drawer
      open={open}
      onClose={() => onOpenChange(false)}
      size={576}
      title={title}
      description={description}
      icon={<IconWell icon={icon} />}
      bodyClassName="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain bg-canvas/40 p-4 [&>*]:shrink-0"
    >
      {children}
    </Drawer>
  );
}

/** Untitled form card: rows separated by hairlines. */
export function FormCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] [&>*+*]:border-t [&>*+*]:border-line-subtle',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Mono uppercase caption used above lists and summaries. */
