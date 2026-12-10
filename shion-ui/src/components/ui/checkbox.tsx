import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { MinusSignIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

type CheckboxProps = Omit<ComponentProps<typeof BaseCheckbox.Root>, 'className'> & { className?: string };

/** 16px checkbox with checked and indeterminate states. */
export function Checkbox({ className, ...rest }: CheckboxProps) {
  return (
    <BaseCheckbox.Root
      className={cn(
        'inline-flex size-4 shrink-0 cursor-default items-center justify-center rounded-xs bg-raised text-on-accent shadow-[inset_0_0_0_1px_var(--line-strong)] transition-[background-color,box-shadow] duration-100 outline-none',
        'hover:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--fg-1)_40%,transparent)]',
        'data-checked:bg-accent data-checked:shadow-none data-indeterminate:bg-accent data-indeterminate:shadow-none',
        'data-disabled:pointer-events-none data-disabled:opacity-45',
        className,
      )}
      {...rest}
    >
      <BaseCheckbox.Indicator
        className="inline-flex"
        render={(props, state) => (
          <span {...props}>
            {
              <HugeiconsIcon
                icon={state.indeterminate ? MinusSignIcon : Tick02Icon}
                size={12}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            }
          </span>
        )}
      />
    </BaseCheckbox.Root>
  );
}
