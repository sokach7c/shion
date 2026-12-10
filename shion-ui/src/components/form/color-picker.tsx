import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Tick02Icon as Tick } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type PresetColor, presetColors, presetColorVar } from '@/constants/tint';
import { cn } from '@/lib/utils';

const NONE = '__none__';

/**
 * 颜色选择器：只提供预设颜色的圆形色块单选组（方向键切换、空格 / 回车选中）。
 * `allowNone` 时在最前面增加「无」，选中后回传空字符串。
 */
export function ColorPicker({
  value,
  onChange,
  ariaLabel = '颜色',
  disabled,
  allowNone = false,
  size = 'md',
  className,
}: {
  value: PresetColor | '';
  onChange: (value: PresetColor | '') => void;
  ariaLabel?: string;
  disabled?: boolean;
  allowNone?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const swatch = size === 'sm' ? 'size-5' : 'size-6';
  return (
    <RadioGroup
      value={value || NONE}
      onValueChange={(next) => onChange(next === NONE ? '' : (next as PresetColor))}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn('flex flex-wrap items-center gap-2', disabled && 'opacity-45', className)}
    >
      {allowNone && (
        <Radio.Root
          value={NONE}
          title="无"
          aria-label="无"
          className={cn(
            swatch,
            'relative grid shrink-0 place-items-center rounded-full bg-raised shadow-[inset_0_0_0_1px_var(--line-strong)] transition-shadow outline-none',
            'after:absolute after:h-px after:w-[70%] after:-rotate-45 after:bg-fg-4',
            'focus-visible:shadow-[inset_0_0_0_1px_var(--line-strong),0_0_0_2px_var(--bg-raised),0_0_0_4px_var(--focus)]',
            'data-checked:shadow-[inset_0_0_0_1px_var(--line-strong),0_0_0_2px_var(--bg-raised),0_0_0_4px_var(--fg-3)]',
          )}
        />
      )}
      {presetColors.map((color) => {
        const css = presetColorVar(color.value);
        const checked = value === color.value;
        return (
          <Radio.Root
            key={color.value}
            value={color.value}
            title={color.label}
            aria-label={color.label}
            style={{ background: css, ['--swatch' as string]: css }}
            className={cn(
              swatch,
              'grid shrink-0 place-items-center rounded-full text-raised transition-[box-shadow,transform] duration-150 outline-none hover:scale-110 motion-reduce:hover:scale-100',
              'shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)]',
              'focus-visible:shadow-[0_0_0_2px_var(--bg-raised),0_0_0_4px_var(--focus)]',
              'data-checked:shadow-[0_0_0_2px_var(--bg-raised),0_0_0_4px_var(--swatch)]',
            )}
          >
            {checked && <HugeiconsIcon icon={Tick} className="size-3.5" strokeWidth={2.5} aria-hidden="true" />}
          </Radio.Root>
        );
      })}
    </RadioGroup>
  );
}
