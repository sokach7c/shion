import { useId } from 'react';
import { InlineInput, Sentence } from '@/components/form/compose';
import { ChipToggle, FormField } from '@/components/form/controls';
import { Input } from '@/components/ui/input';
import { AUTO_UPDATE_MIN_HOURS, INTERVAL_PRESETS } from '@/services/subscription';

export function AutoUpdateIntervalField({
  hours,
  onChange,
  disabled,
  error,
  description,
  layout = 'field',
  presets = false,
}: {
  hours: string;
  onChange: (hours: string) => void;
  disabled?: boolean;
  error?: string;
  description?: string;
  layout?: 'field' | 'inline';
  presets?: boolean;
}) {
  const id = useId();
  const choices = INTERVAL_PRESETS.map((value) => (
    <ChipToggle key={value} pressed={hours === String(value)} onPressedChange={() => onChange(String(value))}>
      {value} 小时
    </ChipToggle>
  ));

  if (layout === 'inline') {
    return (
      <fieldset disabled={disabled}>
        <Sentence>
          {choices}
          <span className="text-fg-4" aria-hidden>
            /
          </span>
          <span>每</span>
          <InlineInput
            inputMode="decimal"
            value={hours}
            onChange={(e) => onChange(e.target.value)}
            aria-label="自动更新间隔（小时）"
            aria-invalid={Boolean(error) || undefined}
            className="w-16 text-center"
            disabled={disabled}
          />
          <span>小时更新一次</span>
        </Sentence>
      </fieldset>
    );
  }

  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2.5">
      {presets && <div className="flex flex-wrap items-center gap-1.5">{choices}</div>}
      <FormField label="自动更新间隔（小时）" htmlFor={id} description={description} error={error}>
        <Input
          id={id}
          type="number"
          min={AUTO_UPDATE_MIN_HOURS}
          step={1}
          value={hours}
          disabled={disabled}
          aria-invalid={Boolean(error) || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </FormField>
    </fieldset>
  );
}
