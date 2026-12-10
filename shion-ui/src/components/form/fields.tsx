import { Input as BaseInput } from '@base-ui/react/input';
import { CopyIcon as Copy, RefreshCwIcon as RefreshCw, XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ComponentProps, type KeyboardEvent, type ReactNode, useState } from 'react';
import { IconButton } from '@/components/ui/button';
import { fieldClass } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { copyText } from '@/utils/clipboard';

/** Field look without width or type size, so callers can set both without class conflicts. */
const inputBase = cn(
  fieldClass.replace('w-full', '').replace('text-13', ''),
  'read-only:text-fg-3 aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose),0_0_0_3px_var(--data-rose-soft)]',
);

type TextInputProps = Omit<ComponentProps<'input'>, 'className'> & { className?: string; mono?: boolean };

/** Settings text field; full width unless `className` sets a width. */
export function TextInput({ className, mono, ...props }: TextInputProps) {
  return (
    <BaseInput
      autoComplete="off"
      spellCheck={false}
      className={cn(
        inputBase,
        'h-8 px-2.5',
        mono ? 'font-mono text-12' : 'text-13',
        !/(^|\s)w-/.test(className ?? '') && 'w-full',
        className,
      )}
      {...props}
    />
  );
}

/** Monospace multi-line field for links, YAML and PEM blocks. */
export function CodeTextarea({ className, rows = 6, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      rows={rows}
      spellCheck={false}
      className={cn(inputBase, 'w-full resize-y px-3 py-2 font-mono text-12 leading-relaxed break-all', className)}
      {...props}
    />
  );
}

export function NumberInput({
  value,
  onChange,
  className,
  ...props
}: Omit<TextInputProps, 'value' | 'onChange' | 'type'> & {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <TextInput
      inputMode="numeric"
      value={value !== null && Number.isFinite(value) ? String(value) : ''}
      onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
      className={cn('tnum', className)}
      {...props}
    />
  );
}

/** Unit suffix next to a number field. */
export function Unit({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-12 text-fg-3">{children}</span>;
}

/** Credential field: monospace, with regenerate and copy buttons. */
export function SecretInput({
  value,
  onChange,
  onGenerate,
  label,
  invalid,
  readOnly,
}: {
  value: string;
  onChange?: (value: string) => void;
  onGenerate?: () => void;
  label: string;
  invalid?: boolean;
  readOnly?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <TextInput
        mono
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange?.(event.target.value)}
        aria-label={label}
        aria-invalid={invalid || undefined}
        className={cn('min-w-0 flex-1', readOnly && 'text-fg-3')}
      />
      {onGenerate && (
        <IconButton label={`重新生成${label}`} title="重新生成" onClick={onGenerate}>
          <HugeiconsIcon aria-hidden="true" icon={RefreshCw} strokeWidth={1.5} />
        </IconButton>
      )}
      <IconButton label={`复制${label}`} title="复制" disabled={!value} onClick={() => void copyText(value, label)}>
        <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.5} />
      </IconButton>
    </div>
  );
}

/** List input: Enter, comma or space adds; Backspace removes the last value; suggestions add on click. */
export function TokenInput({
  value,
  onChange,
  placeholder,
  suggestions = [],
  label,
  mono = true,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  label: string;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const add = (text: string) => {
    const items = text
      .split(/[\s,，]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (items.length) onChange([...new Set([...value, ...items])]);
    setDraft('');
  };
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
      if (!draft.trim()) return;
      event.preventDefault();
      add(draft);
    } else if (event.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  }
  const remaining = suggestions.filter((item) => !value.includes(item));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div
        className={cn(
          fieldClass,
          'flex min-h-8 flex-wrap items-center gap-1 px-1.5 py-1 focus-within:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)]',
        )}
      >
        {value.map((item) => (
          <span
            key={item}
            className={cn(
              'inline-flex h-5.5 max-w-full items-center gap-1 rounded-xs bg-raised pr-0.5 pl-1.5 text-12 text-fg shadow-[inset_0_0_0_1px_var(--line)]',
              mono && 'font-mono text-11',
            )}
          >
            <span className="truncate">{item}</span>
            <button
              type="button"
              aria-label={`移除 ${item}`}
              onClick={() => onChange(value.filter((entry) => entry !== item))}
              className="flex size-4 items-center justify-center rounded-xs text-fg-3 outline-none hover:bg-hover hover:text-fg"
            >
              <HugeiconsIcon aria-hidden="true" icon={X} className="size-3" />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => draft.trim() && add(draft)}
          placeholder={value.length ? '' : placeholder}
          aria-label={label}
          spellCheck={false}
          className={cn(
            'h-6 min-w-24 flex-1 bg-transparent px-1 text-13 text-fg outline-none placeholder:text-fg-3',
            mono && 'font-mono text-12',
          )}
        />
      </div>
      {remaining.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {remaining.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => onChange([...value, item])}
              className="h-5.5 rounded-xs px-1.5 font-mono text-11 text-fg-3 shadow-[inset_0_0_0_1px_var(--line)] outline-none hover:bg-hover hover:text-fg"
            >
              + {item}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
