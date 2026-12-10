import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from '@/lib/utils';

interface SwitchProps {
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export function Switch({
  id,
  checked,
  onChange,
  disabled,
  size = 'sm',
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: SwitchProps) {
  return (
    <BaseSwitch.Root
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      checked={checked}
      onCheckedChange={(next) => onChange(next)}
      disabled={disabled}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full bg-[color-mix(in_oklab,var(--fg-1)_16%,transparent)] p-0.5 transition-colors duration-150 outline-none data-checked:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-45',
        size === 'sm' ? 'h-4 w-7' : 'h-5 w-9',
        className,
      )}
    >
      <BaseSwitch.Thumb
        className={cn(
          'block rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.3)] transition-transform duration-200 ease-[var(--ease-out)]',
          size === 'sm' ? 'size-3 data-checked:translate-x-3' : 'size-4 data-checked:translate-x-4',
        )}
      />
    </BaseSwitch.Root>
  );
}
