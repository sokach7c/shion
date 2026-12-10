import { type ComponentProps, type ReactNode, useId } from 'react';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

/** Labelled switch, framed as a card by default. */
export function SwitchField({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
  className,
  extra,
  appearance = 'card',
  density = 'default',
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  disabled?: boolean;
  className?: string;
  extra?: ReactNode;
  appearance?: 'card' | 'plain';
  density?: 'default' | 'compact';
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3',
        appearance === 'card' && 'rounded-control bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        appearance === 'card' && (density === 'compact' ? 'p-2' : 'p-3'),
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={id} className="flex items-center gap-2 text-12 font-medium text-fg">
          {label}
          {extra}
        </span>
        {description && <p className="text-12 text-fg-3">{description}</p>}
      </div>
      <Switch checked={checked} onChange={onCheckedChange} disabled={disabled} aria-labelledby={id} />
    </div>
  );
}

export function ChoiceGroup({ label, className, ...props }: ComponentProps<'fieldset'> & { label: string }) {
  return <fieldset aria-label={label} className={cn('flex min-w-0 flex-wrap gap-2', className)} {...props} />;
}

/** Single-choice chip inside a `ChoiceGroup`. */
export function ChoiceChip({
  label,
  selected,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'children'> & { label: ReactNode; selected: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        'inline-flex h-7 pressable items-center gap-1.5 rounded-control px-2.5 text-12 font-medium transition-colors outline-none disabled:pointer-events-none disabled:opacity-45',
        selected
          ? 'bg-accent-soft text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_40%,transparent)]'
          : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:text-fg',
        className,
      )}
      {...props}
    >
      {label}
    </button>
  );
}
