import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronRightIcon as ChevronRight } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { ComponentProps, FormEvent, KeyboardEvent, ReactNode } from 'react';
import { useId } from 'react';
import { HelpPopover } from '@/components/feedback/help-popover';
import { DatePicker } from '@/components/ui/date-picker';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Align } from '@/components/ui/floating';
import { fieldClass } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

/**
 * Compose-style form pieces for centered create / assign dialogs: a primary input,
 * sentence rows with inline controls, chips, and progressive disclosure
 * instead of a label-per-row form.
 */

/** Form wrapper: ⌘/Ctrl + Enter submits (ignored while an IME is composing). */
export function ComposeForm({
  onSubmit,
  className,
  ...props
}: Omit<ComponentProps<'form'>, 'onSubmit'> & { onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  }
  return (
    <form
      noValidate
      onSubmit={onSubmit}
      onKeyDown={onKeyDown}
      className={cn('flex min-h-0 flex-1 flex-col', className)}
      {...props}
    />
  );
}

export function ComposeHeader({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <DialogHeader className="-mx-5 -mt-1">
      <DialogTitle>{title}</DialogTitle>
      {description && <DialogDescription>{description}</DialogDescription>}
    </DialogHeader>
  );
}

/** Primary input card: title input and note share one framed box. */
export function ComposeCard({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line)] transition-shadow focus-within:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)] has-[[aria-invalid=true]]:shadow-[inset_0_0_0_1px_var(--data-rose)]',
        className,
      )}
      {...props}
    />
  );
}

export function ComposeTitle({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type="text"
      className={cn(
        'h-10 w-full min-w-0 bg-transparent px-3 pt-1 text-14 font-medium text-fg outline-none placeholder:font-normal placeholder:text-fg-4',
        className,
      )}
      {...props}
    />
  );
}

export function ComposeNote({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      rows={1}
      className={cn(
        'field-sizing-content max-h-40 min-h-9 w-full resize-none bg-transparent px-3 pt-0.5 pb-2.5 text-13 leading-relaxed text-fg-2 outline-none placeholder:text-fg-4',
        className,
      )}
      {...props}
    />
  );
}

/** Section with a small heading, optional help popover and trailing actions. */
export function ComposeSection({
  label,
  help,
  aside,
  className,
  children,
}: {
  label: string;
  help?: ReactNode;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-0.5">
          <h3 id={id} className="text-12 font-medium text-fg-2">
            {label}
          </h3>
          {help && <HelpPopover label={`${label}说明`}>{help}</HelpPopover>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Sentence row: text mixed with inline controls, wrapping on narrow screens. */
export function Sentence({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-13 text-fg-2', className)}
      {...props}
    />
  );
}

/** Small input used inside a sentence row. */
export function InlineInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type="text"
      className={cn(
        fieldClass,
        'h-7 w-16 px-2 tnum aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose)]',
        className,
      )}
      {...props}
    />
  );
}

/** Input with a leading icon in place of a visible label (pass `aria-label`). */
export function IconInput({
  icon: Icon,
  className,
  inputClassName,
  ...props
}: ComponentProps<'input'> & { icon: IconSvgElement; inputClassName?: string }) {
  return (
    <div
      className={cn(
        'flex h-8 min-w-0 items-center gap-2 rounded-control bg-inset px-2.5 shadow-[inset_0_0_0_1px_var(--line)] transition-shadow focus-within:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)] has-[:disabled]:opacity-45 has-[[aria-invalid=true]]:shadow-[inset_0_0_0_1px_var(--data-rose)]',
        className,
      )}
    >
      <HugeiconsIcon icon={Icon} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
      <input
        type="text"
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent text-13 text-fg outline-none placeholder:text-fg-3',
          inputClassName,
        )}
        {...props}
      />
    </div>
  );
}

/** Several short fields joined into one strip instead of a multi-row grid. */
export function FieldStrip({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'grid shrink-0 overflow-hidden rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line)] [&>*]:-mr-px [&>*]:-mb-px [&>*]:border-r [&>*]:border-b [&>*]:border-line-subtle',
        className,
      )}
      {...props}
    />
  );
}

export function FieldCell({
  label,
  unit,
  className,
  ...props
}: ComponentProps<'input'> & { label: string; unit?: string }) {
  const id = useId();
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-0.5 px-2.5 py-1.5 transition-shadow focus-within:shadow-[inset_0_0_0_1px_var(--accent)] has-[[aria-invalid=true]]:shadow-[inset_0_0_0_1px_var(--data-rose)]',
        className,
      )}
    >
      <label htmlFor={id} className="truncate text-11 text-fg-3">
        {label}
      </label>
      <div className="flex min-w-0 items-baseline gap-1">
        <input
          id={id}
          type="text"
          className="h-5 w-full min-w-0 bg-transparent text-13 font-medium text-fg tnum outline-none placeholder:font-normal placeholder:text-fg-4"
          {...props}
        />
        {unit && <span className="shrink-0 text-11 text-fg-3">{unit}</span>}
      </div>
    </div>
  );
}

/** FieldStrip cell holding a date (or date + time) picker instead of a text input. */
export function FieldDateCell({
  label,
  value,
  onChange,
  withTime,
  clearable,
  placeholder,
  invalid,
  align,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Calendar alignment; cells on the right edge of a strip can pass `end`. */
  align?: Align;
  withTime?: boolean;
  clearable?: boolean;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-0.5 px-2.5 py-1.5 transition-shadow has-focus-visible:shadow-[inset_0_0_0_1px_var(--accent)] has-[[aria-invalid=true]]:shadow-[inset_0_0_0_1px_var(--data-rose)] has-[[data-popup-open]]:shadow-[inset_0_0_0_1px_var(--accent)]',
        className,
      )}
    >
      <span id={id} className="truncate text-11 text-fg-3">
        {label}
      </span>
      <DatePicker
        variant="bare"
        value={value}
        onChange={onChange}
        withTime={withTime}
        clearable={clearable}
        placeholder={placeholder}
        invalid={invalid}
        align={align}
        ariaLabelledBy={id}
      />
    </div>
  );
}

/** Status chip (dot + label) for on/off attributes such as enabled / paused. */
export function StatusToggle({
  checked,
  onCheckedChange,
  label,
  on = '已启用',
  off = '已暂停',
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  on?: string;
  off?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'inline-flex h-7 shrink-0 pressable items-center gap-1.5 rounded-control px-2.5 text-12 transition-colors outline-none',
        checked
          ? 'bg-teal/10 text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_35%,transparent)]'
          : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:text-fg',
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', checked ? 'bg-teal' : 'bg-fg-4')} />
      {checked ? on : off}
    </button>
  );
}

/** Progressive disclosure: advanced fields collapsed, with a summary on the header row. */
export function Disclosure({
  title,
  summary,
  open,
  onOpenChange,
  defaultOpen,
  children,
}: {
  title: string;
  summary?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={(next) => onOpenChange?.(next)}
      defaultOpen={defaultOpen}
      className="flex flex-col"
    >
      <Collapsible.Trigger className="group flex min-h-7 w-full items-center gap-1.5 rounded-control text-left text-12 font-medium text-fg-2 transition-colors outline-none hover:text-fg">
        <HugeiconsIcon
          icon={ChevronRight}
          className="size-3.5 shrink-0 text-fg-3 transition-transform duration-150 group-data-[panel-open]:rotate-90"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        {title}
        {summary && <span className="ml-auto min-w-0 truncate text-12 font-normal text-fg-3">{summary}</span>}
      </Collapsible.Trigger>
      <Collapsible.Panel className="flex flex-col gap-2 pt-2">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** ⌘↵ hint on the primary submit button. */
export function SubmitKbd() {
  return (
    <Kbd variant="on-accent" className="ml-0.5 max-sm:hidden">
      ⌘↵
    </Kbd>
  );
}

/** 单选 / 多选卡片样式：用户角色、套餐、告警指标等选择。 */
export const optionChip =
  'pressable group relative flex min-w-0 items-center gap-2 rounded-control px-2 text-left outline-none';
export const optionIdle =
  'bg-inset shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:shadow-[inset_0_0_0_1px_var(--line)]';
export const optionOn = 'bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_55%,transparent)]';
