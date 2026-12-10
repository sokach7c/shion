import { Search01Icon as Search, XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode, Ref } from 'react';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

/** Outlined chip used for Filter / Sort / Group / Fields triggers. */
export const toolbarChipClass =
  'pressable inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 text-12 outline-none shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:shadow-[inset_0_0_0_1px_var(--line-strong)] data-popup-open:bg-active';

interface TableSearchProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  inputRef?: Ref<HTMLInputElement>;
  clearLabel?: string;
  /** Width override, e.g. `w-full sm:w-72`. Defaults to `w-56` (`w-40` on phones). */
  className?: string;
  /** Hide the `/` hint on pages without the shortcut. */
  shortcut?: boolean;
}

/** Search field with a `/` hint. Escape clears it, then leaves it. */
export function TableSearch({
  value,
  onChange,
  label,
  placeholder,
  inputRef,
  clearLabel = '清除搜索',
  className,
  shortcut = true,
}: TableSearchProps) {
  return (
    <span className={cn('relative flex shrink-0 items-center', className ?? 'w-56 max-sm:w-40')}>
      <HugeiconsIcon
        aria-hidden="true"
        icon={Search}
        className="pointer-events-none absolute left-2.5 size-4 text-fg-3"
        strokeWidth={1.5}
      />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (value) onChange('');
            else e.currentTarget.blur();
          }
        }}
        className="h-7 w-full rounded-control bg-inset pr-8 pl-8 text-13 text-fg shadow-[inset_0_0_0_1px_var(--line)] transition-shadow duration-150 outline-none placeholder:text-fg-3 hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)] [&::-webkit-search-cancel-button]:hidden"
      />
      <span className="pointer-events-none absolute right-2 inline-flex items-center">
        {value || !shortcut ? null : <Kbd>/</Kbd>}
      </span>
      {value && (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={() => onChange('')}
          className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-xs text-fg-3 hover:bg-hover hover:text-fg"
        >
          <HugeiconsIcon aria-hidden="true" icon={X} className="size-3.5" strokeWidth={1.75} />
        </button>
      )}
    </span>
  );
}

export interface ActiveFilter {
  key: string;
  label: ReactNode;
  clear: () => void;
}

/** Removable chips for the filters currently applied; scrolls sideways when crowded. */
export function ActiveFilters({
  filters,
  removeLabel = 'Remove filter',
  className,
}: {
  filters: ActiveFilter[];
  removeLabel?: string;
  className?: string;
}) {
  return (
    <div className={cn('no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto', className)}>
      {filters.map((c) => (
        <span
          key={c.key}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control bg-active pr-1 pl-2 text-12 text-fg-2"
        >
          {c.label}
          <button
            type="button"
            aria-label={removeLabel}
            onClick={c.clear}
            className="inline-flex size-5 items-center justify-center rounded-xs text-fg-3 hover:bg-hover hover:text-fg"
          >
            <HugeiconsIcon aria-hidden="true" icon={X} className="size-3" strokeWidth={2} />
          </button>
        </span>
      ))}
    </div>
  );
}
