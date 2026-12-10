import { Autocomplete } from '@base-ui/react/autocomplete';
import { Select as BaseSelect } from '@base-ui/react/select';
import { CheckIcon as Check, ChevronDownIcon as ChevronDown, PlusIcon as Plus } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { ComponentProps, ReactNode } from 'react';
import { type Align, floatingCollision, floatingGap, floatingPadding, type Side } from '@/components/ui/floating';
import { fieldClass } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Field: label + control + description or error. */
export function FormField({
  label,
  htmlFor,
  required,
  labelAction,
  description,
  error,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  required?: boolean;
  labelAction?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-12 font-medium text-fg-2">
        {label}
        {required && (
          <span aria-hidden="true" className="ml-1 text-rose">
            *
          </span>
        )}
      </label>
      {labelAction}
      {children}
      {error ? (
        <p className="text-12 text-rose">{error}</p>
      ) : (
        description && <p className="text-12 text-pretty text-fg-3">{description}</p>
      )}
    </div>
  );
}

/** Field look for custom triggers (selects, pickers). */
export const fieldControlClass = cn(
  fieldClass,
  'flex h-7 min-w-0 items-center px-2.5 text-left aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose)] data-popup-open:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)]',
);

type SelectOption<T extends string> = { value: T; label: ReactNode; disabled?: boolean };
export type SelectGroup<T extends string> = { label?: string; options: SelectOption<T>[] };

/** Single-choice dropdown with optional groups, on Base UI Select. */
export function SelectMenu<T extends string>({
  id,
  value,
  onChange,
  options,
  groups,
  placeholder = '请选择',
  disabled,
  renderValue,
  ariaLabel,
  className,
  contentClassName,
  itemClassName,
  align = 'start',
  side = 'bottom',
}: {
  id?: string;
  value: T;
  onChange: (value: T) => void;
  options?: SelectOption<T>[];
  groups?: SelectGroup<T>[];
  placeholder?: ReactNode;
  disabled?: boolean;
  renderValue?: (value: T) => ReactNode;
  ariaLabel?: string;
  className?: string;
  contentClassName?: string;
  itemClassName?: string;
  /** Popup alignment against the trigger; left-aligned by default. */
  align?: Align;
  side?: Side;
}) {
  const allGroups = groups ?? [{ options: options ?? [] }];
  const selected = allGroups.flatMap((g) => g.options).find((o) => o.value === value);
  return (
    <BaseSelect.Root
      value={selected ? value : null}
      onValueChange={(next) => {
        if (next !== null) onChange(next as T);
      }}
      disabled={disabled}
    >
      <BaseSelect.Trigger
        id={id}
        aria-label={ariaLabel}
        className={cn(fieldControlClass, 'w-full justify-between gap-2 disabled:opacity-45', className)}
      >
        <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-fg-3')}>
          {selected ? (renderValue ? renderValue(value) : selected.label) : placeholder}
        </span>
        <BaseSelect.Icon className="inline-flex shrink-0 text-fg-3">
          <HugeiconsIcon aria-hidden="true" icon={ChevronDown} className="size-3.5" strokeWidth={1.75} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          alignItemWithTrigger={false}
          side={side}
          align={align}
          sideOffset={floatingGap}
          collisionPadding={floatingPadding}
          collisionAvoidance={floatingCollision}
          className="z-[80] outline-none"
        >
          <BaseSelect.Popup
            className={cn(
              'max-h-[min(320px,var(--available-height))] min-w-[var(--anchor-width)] popover-in overflow-y-auto rounded-card bg-overlay p-1 shadow-popover outline-none',
              contentClassName,
            )}
          >
            {allGroups.map((group, index) => (
              <BaseSelect.Group key={group.label ?? index}>
                {index > 0 && <BaseSelect.Separator className="-mx-1 my-1 h-px bg-line-subtle" />}
                {group.label && (
                  <BaseSelect.GroupLabel className="px-2 pt-2 pb-1 text-11 font-medium text-fg-3">
                    {group.label}
                  </BaseSelect.GroupLabel>
                )}
                {group.options.map((o) => (
                  <BaseSelect.Item
                    key={o.value}
                    value={o.value}
                    disabled={o.disabled}
                    className={cn(
                      'relative flex h-8 cursor-default items-center gap-2 rounded-pill pr-8 pl-2 text-13 text-fg outline-none select-none data-disabled:opacity-45 data-highlighted:bg-hover',
                      itemClassName,
                    )}
                  >
                    <BaseSelect.ItemText className="min-w-0 flex-1 truncate">{o.label}</BaseSelect.ItemText>
                    <BaseSelect.ItemIndicator className="absolute right-2 inline-flex text-accent-text">
                      <HugeiconsIcon aria-hidden="true" icon={Check} className="size-3.5" strokeWidth={2} />
                    </BaseSelect.ItemIndicator>
                  </BaseSelect.Item>
                ))}
              </BaseSelect.Group>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

const suggestInputClass = cn(
  fieldClass,
  'h-7 px-2.5 aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose)] data-popup-open:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)]',
);

/**
 * Free-text input with suggestions (e.g. an existing group name), on Base UI Autocomplete.
 * Uses the same popup and item look as `SelectMenu`; typing a new value is allowed and hinted in the popup.
 */
export function SuggestInput({
  value,
  onChange,
  suggestions,
  createHint = (text) => `使用新名称「${text}」`,
  emptyHint = '输入名称',
  icon: Icon,
  align = 'start',
  side = 'bottom',
  className,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'defaultValue'> & {
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly string[];
  /** Popup line when the typed text matches nothing. */
  createHint?: (text: string) => ReactNode;
  /** Popup line when the input is empty and there is nothing to suggest. */
  emptyHint?: ReactNode;
  /** Leading icon inside the field, in place of a visible label. */
  icon?: IconSvgElement;
  /** Popup alignment against the input; left-aligned by default. */
  align?: Align;
  side?: Side;
}) {
  const items = [...new Set(suggestions.filter(Boolean))];
  const text = value.trim();
  return (
    <Autocomplete.Root items={items} value={value} onValueChange={(next) => onChange(next)} openOnInputClick>
      {Icon ? (
        <div className={cn('relative flex min-w-0 items-center', className)}>
          <HugeiconsIcon
            icon={Icon}
            className="pointer-events-none absolute left-2.5 size-3.5 text-fg-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Autocomplete.Input className={cn(suggestInputClass, 'h-8 pl-8')} {...props} />
        </div>
      ) : (
        <Autocomplete.Input className={cn(suggestInputClass, className)} {...props} />
      )}
      <Autocomplete.Portal>
        <Autocomplete.Positioner
          side={side}
          align={align}
          sideOffset={floatingGap}
          collisionPadding={floatingPadding}
          collisionAvoidance={floatingCollision}
          className="z-[80] outline-none"
        >
          <Autocomplete.Popup className="max-h-[min(280px,var(--available-height))] w-[max(var(--anchor-width),200px)] popover-in overflow-y-auto overscroll-contain rounded-card bg-overlay p-1 shadow-popover outline-none">
            <Autocomplete.Empty className="flex min-h-8 items-center gap-2 px-2 text-12 text-fg-3 empty:hidden">
              {text ? (
                <>
                  <HugeiconsIcon icon={Plus} className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="min-w-0 truncate">{createHint(text)}</span>
                </>
              ) : (
                emptyHint
              )}
            </Autocomplete.Empty>
            <Autocomplete.List>
              {(item: string) => (
                <Autocomplete.Item
                  key={item}
                  value={item}
                  className="relative flex h-8 cursor-default items-center gap-2 rounded-pill pr-8 pl-2 text-13 text-fg outline-none select-none data-highlighted:bg-hover"
                >
                  <span className="min-w-0 flex-1 truncate">{item}</span>
                  {item === text && (
                    <HugeiconsIcon
                      icon={Check}
                      className="absolute right-2 size-3.5 text-accent-text"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}

/** Multi-select chip: check mark and selected fill when pressed. */
export function ChipToggle({
  pressed,
  onPressedChange,
  children,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        'inline-flex h-7 pressable items-center gap-1.5 rounded-control px-2.5 text-12 transition-colors outline-none',
        pressed
          ? 'bg-selected text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]'
          : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:text-fg',
      )}
    >
      {pressed && <HugeiconsIcon icon={Check} className="size-3" strokeWidth={2} aria-hidden="true" />}
      {children}
    </button>
  );
}

/** Radio indicator for option cards (accent fill with a dot when selected). */
export function RadioDot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full transition-colors',
        on ? 'bg-accent' : 'shadow-[inset_0_0_0_1px_var(--line-strong)]',
      )}
    >
      {on && <span className="size-1.5 rounded-full bg-on-accent" />}
    </span>
  );
}

/** Dialog footer for forms: status or error on the left, actions on the right. */
export function FormDialogFooter({
  message,
  error,
  children,
}: {
  message?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-col items-stretch gap-3 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)] sm:flex-row sm:items-center sm:justify-between">
      <p
        className="min-w-0 text-12 break-words text-fg-3"
        aria-live="polite"
        title={typeof error === 'string' ? error : undefined}
      >
        {error ? <span className="text-rose">{error}</span> : message}
      </p>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>
    </div>
  );
}
