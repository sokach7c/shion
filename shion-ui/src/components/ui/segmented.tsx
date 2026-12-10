import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface SegmentedProps<T extends string> {
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
  disabled?: boolean;
  /** Size to content instead of filling the row. */
  fit?: boolean;
  renderOption?: (option: T) => ReactNode;
}

/** Radio group with a sliding thumb. Arrow keys move the selection. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  disabled,
  fit,
  renderOption,
}: SegmentedProps<T>) {
  const index = Math.max(0, options.indexOf(value));
  const n = options.length;

  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next as T)}
      disabled={disabled}
      aria-label={label}
      className={cn(
        'relative isolate grid rounded-control bg-inset p-0.5 shadow-[inset_0_0_0_1px_var(--line-subtle)] outline-none',
        'has-focus-visible:outline-2 has-focus-visible:outline-[var(--focus)] has-focus-visible:outline-solid',
        fit ? 'w-max' : 'w-full',
        disabled && 'opacity-45',
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 -z-10 rounded-pill bg-raised shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.12)] transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none"
        style={{ width: `calc((100% - 4px) / ${n})`, transform: `translateX(${index * 100}%)` }}
      />
      {options.map((o) => (
        <Radio.Root
          key={o}
          value={o}
          nativeButton
          render={<button type="button" />}
          data-focus-ring="none"
          className="inline-flex h-6 items-center justify-center gap-1.5 rounded-pill px-2 text-12 font-medium whitespace-nowrap text-fg-3 transition-colors duration-150 outline-none hover:text-fg-2 data-checked:text-fg [&_svg]:size-3.5"
        >
          {renderOption ? renderOption(o) : o}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

/**
 * Segmented choice with `{ value, label }` options; options may carry counts (timeline filters,
 * chart ranges). Sizes to content. Prefer this over the raw `Segmented` when labels are not the values.
 */
export function SegmentFilter<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
  disabled,
}: {
  /** Accessible name of the group. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: ReactNode; count?: number }[];
  className?: string;
  disabled?: boolean;
}) {
  const byValue = new Map(options.map((option) => [option.value, option]));
  return (
    <Segmented
      fit
      label={label}
      value={value}
      onChange={onChange}
      className={className}
      disabled={disabled}
      options={options.map((option) => option.value)}
      renderOption={(key) => {
        const option = byValue.get(key);
        return (
          <>
            {option?.label}
            {option?.count !== undefined && <span className="font-normal text-fg-3 tnum">{option.count}</span>}
          </>
        );
      }}
    />
  );
}
