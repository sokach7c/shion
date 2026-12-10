import { Input as BaseInput } from '@base-ui/react/input';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';

import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Shared look for text fields: inset well with an accent focus halo. */
export const fieldClass =
  'w-full rounded-control bg-inset text-13 text-fg shadow-[inset_0_0_0_1px_var(--line)] transition-shadow duration-150 outline-none placeholder:text-fg-3 hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)] disabled:opacity-45';

type InputProps = Omit<ComponentPropsWithRef<'input'>, 'className'> & { className?: string };

export function Input({ className, ...rest }: InputProps) {
  return <BaseInput className={cn(fieldClass, 'h-7 px-2.5', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentPropsWithRef<'textarea'>) {
  return <textarea className={cn(fieldClass, 'min-h-20 resize-none px-3 py-2 leading-5', className)} {...rest} />;
}

/** Field label above a control. */
export function FieldLabel({ className, ...rest }: ComponentPropsWithRef<'label'>) {
  // biome-ignore lint/a11y/noLabelWithoutControl: callers pass htmlFor
  return <label className={cn('mb-1.5 block text-12 font-medium text-fg-2', className)} {...rest} />;
}

/** Error look for fields with `aria-invalid`. */
const invalidClass = 'aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose),0_0_0_3px_var(--data-rose-soft)]';

type IconInputProps = InputProps & {
  icon: IconSvgElement;
  /** Control placed inside the right edge, e.g. a reveal-password toggle. */
  trailing?: ReactNode;
  /** `lg` for standalone forms such as sign-in. */
  fieldSize?: 'md' | 'lg';
};

/** Text field with a leading icon and an optional trailing control. */
export function IconInput({ icon: Icon, trailing, fieldSize = 'md', className, ...rest }: IconInputProps) {
  return (
    <span className="relative block min-w-0">
      <HugeiconsIcon
        icon={Icon}
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-3"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <BaseInput
        className={cn(
          fieldClass,
          invalidClass,
          fieldSize === 'lg' ? 'h-9 pl-8' : 'h-8 pl-8',
          trailing ? 'pr-9' : 'pr-2.5',
          className,
        )}
        {...rest}
      />
      {trailing && <span className="absolute inset-y-0 right-1 flex items-center">{trailing}</span>}
    </span>
  );
}
