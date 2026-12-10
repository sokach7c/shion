import {
  ArrowDown01Icon as ArrowDown,
  ArrowUp01Icon as ArrowUp,
  ChevronRightIcon as ChevronRight,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { LoadingBlock } from '@/components/feedback/loading';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

/**
 * Building blocks for the management tables (People, Users…). Cells paint
 * their row tint through `--tint`, so hover/active/selected states only set
 * that variable on the `<tr>`.
 */
export type SortDir = 'asc' | 'desc';
export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

export const tableCell = {
  head: 'sticky top-0 z-[2] h-9 bg-surface px-3 text-left align-middle text-12 font-normal text-fg-3 shadow-[inset_0_-1px_0_var(--line)] [background-image:linear-gradient(var(--tint),var(--tint))]',
  body: 'h-10 bg-surface px-3 align-middle shadow-[inset_0_-1px_0_var(--line-subtle)] [background-image:linear-gradient(var(--tint),var(--tint))]',
  foot: 'sticky bottom-0 z-[2] h-10 bg-surface px-3 align-middle text-12 text-fg-3 shadow-[inset_0_1px_0_var(--line)] [background-image:linear-gradient(var(--tint),var(--tint))]',
  /** First column: pinned left, with a divider once the grid scrolls sideways. */
  stickyLeft:
    'sticky left-0 pl-6 after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-line after:opacity-0 after:transition-opacity after:duration-150 group-data-[scrolled-x=true]/grid:after:opacity-100',
};

/** Row tint: hover, keyboard-active, open and selected states. */
export function rowClass(selected: boolean) {
  return cn(
    'group/row relative cursor-default scroll-mt-9 scroll-mb-10 outline-none data-[active]:[--tint:var(--bg-active)] data-[dragging]:[--tint:var(--bg-active)] data-[open]:[--tint:var(--bg-selected)]',
    selected ? '[--tint:var(--row-selected)]' : '[--tint:transparent] hover:[--tint:var(--bg-hover)]',
  );
}

/** Accent bar on the left edge of the active or open row. */
export function ActiveBar() {
  return (
    <span
      aria-hidden="true"
      className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-accent opacity-0 group-data-[active]/row:opacity-100 group-data-[open]/row:opacity-100"
    />
  );
}

interface SortHeaderProps<K extends string> {
  label: string;
  title?: string;
  /** Leave out for columns that cannot be sorted. */
  sortKey?: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
}

/** Column header label; sortable columns toggle direction on click. */
export function SortHeader<K extends string>({ label, title, sortKey, sort, onSort }: SortHeaderProps<K>) {
  const sorted = sortKey !== undefined && sort.key === sortKey;
  const inner = (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      {sorted &&
        (sort.dir === 'desc' ? (
          <HugeiconsIcon aria-hidden="true" icon={ArrowDown} className="size-3 text-fg-2" strokeWidth={2} />
        ) : (
          <HugeiconsIcon aria-hidden="true" icon={ArrowUp} className="size-3 text-fg-2" strokeWidth={2} />
        ))}
    </span>
  );
  if (sortKey === undefined) return <span title={title}>{inner}</span>;
  return (
    <button
      type="button"
      title={title}
      onClick={() => onSort(sortKey)}
      className={cn(
        '-mx-1 inline-flex h-6 items-center rounded-xs px-1 transition-colors duration-100 outline-none hover:bg-hover hover:text-fg',
        sorted && 'text-fg',
      )}
    >
      {inner}
    </button>
  );
}

export function ariaSort<K extends string>(sort: SortState<K>, key: K | undefined) {
  if (key === undefined || sort.key !== key) return undefined;
  return sort.dir === 'desc' ? 'descending' : 'ascending';
}

/** Leading mark of a row in a table without multi-select; empty in the header to keep columns aligned. */
export function RowMark({ children }: { children?: ReactNode }) {
  return (
    <span aria-hidden={children ? undefined : true} className="inline-flex size-5 shrink-0 items-center justify-center">
      {children}
    </span>
  );
}

/** Header checkbox that selects every row; visible on hover or while anything is selected. */
export function SelectAllCheckbox({
  label,
  disabled,
  allSelected,
  someSelected,
  selectionMode,
  onToggle,
}: {
  label: string;
  disabled?: boolean;
  allSelected: boolean;
  someSelected: boolean;
  selectionMode: boolean;
  onToggle: () => void;
}) {
  return (
    <span className="inline-flex size-5 shrink-0 items-center justify-center">
      <Checkbox
        aria-label={label}
        disabled={disabled}
        checked={allSelected}
        indeterminate={someSelected}
        onCheckedChange={onToggle}
        className={cn(
          'transition-opacity duration-100',
          selectionMode
            ? 'opacity-100'
            : 'opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
        )}
      />
    </span>
  );
}

/**
 * Avatar that turns into a checkbox on row hover, or while anything is
 * selected. Shift-click selects a range.
 */
export function SelectAvatar({
  avatar,
  label,
  selected,
  selectionMode,
  onToggle,
}: {
  avatar: ReactNode;
  label: string;
  selected: boolean;
  selectionMode: boolean;
  onToggle: (options: { range: boolean }) => void;
}) {
  const showBox = selected || selectionMode;
  return (
    <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <span
        className={cn(
          'inline-flex transition-opacity duration-100',
          showBox ? 'opacity-0' : 'group-hover/row:opacity-0 [@media(hover:none)]:opacity-0',
        )}
      >
        {avatar}
      </span>
      <span
        className={cn(
          'absolute inset-0 inline-flex items-center justify-center transition-opacity duration-100',
          showBox ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100',
        )}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Checkbox
          tabIndex={-1}
          aria-label={label}
          checked={selected}
          onCheckedChange={(_, details) => {
            const event = details.event as Partial<MouseEvent>;
            onToggle({ range: Boolean(event.shiftKey) });
          }}
        />
      </span>
    </span>
  );
}

/** Collapsible group header button, placed in the group row's first cell. */
export function GroupToggle({
  collapsed,
  onToggle,
  label,
  count,
}: {
  collapsed?: boolean;
  onToggle?: () => void;
  label: ReactNode;
  count: number;
}) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      onClick={onToggle}
      className="-ml-1.5 flex h-7 max-w-full items-center gap-2.5 rounded-control pr-2 pl-1.5 outline-none hover:bg-active"
    >
      <span className="flex w-4 shrink-0 justify-center">
        <HugeiconsIcon
          aria-hidden="true"
          icon={ChevronRight}
          className={cn('size-3.5 text-fg-3 transition-transform duration-150 ease-out', !collapsed && 'rotate-90')}
          strokeWidth={2}
        />
      </span>
      <span className="inline-flex min-w-0 items-center gap-2 text-13 font-medium text-fg">{label}</span>
      <span className="text-12 text-fg-3 tnum">{count}</span>
    </button>
  );
}

/** Trailing sticky cell whose actions fade in on hover, focus or keyboard activity. */
export function RowActionsCell({ children }: { children: ReactNode }) {
  return (
    <td className="sticky right-0 z-[1] w-0 p-0">
      <div className="absolute inset-y-0 right-0 flex items-center gap-0.5 bg-surface [background-image:linear-gradient(var(--tint),var(--tint))] [mask-image:linear-gradient(to_right,transparent,#000_32px)] pr-3 pl-10 opacity-0 transition-opacity duration-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 group-data-[active]/row:opacity-100 [@media(hover:none)]:opacity-100">
        {children}
      </div>
    </td>
  );
}

/** Square icon button for `RowActionsCell`; clicks never reach the row. */
export function RowActionButton({
  label,
  onClick,
  disabled,
  tone = 'default',
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger';
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        'inline-flex size-7 pressable items-center justify-center rounded-control text-fg-3 outline-none hover:bg-active disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4',
        tone === 'danger' ? 'hover:text-rose' : 'hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

/** Full-width message row for empty, filtered-out and error states; holds an unframed `EmptyState`. */
export function TableMessageRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr className="[--tint:transparent]">
      <td colSpan={colSpan} className="h-64 bg-surface p-0 text-center">
        {children}
      </td>
    </tr>
  );
}

/** Loading row while the first page of data loads: a centered loader across the table body. */
export function LoadingRows({ columns, label = '正在加载…' }: { columns: number; label?: string }) {
  return (
    <tr className="[--tint:transparent]">
      <td colSpan={columns + 1} className="h-48 bg-surface px-6">
        <LoadingBlock label={label} />
      </td>
    </tr>
  );
}

/**
 * Sizes a `table-layout: fixed` table from its visible columns. Fixed columns
 * keep their width; the flexible one fills the rest of the scroll port.
 * The scroll container needs the `data-grid` class (a size container).
 */
export function gridTableStyle(widths: number[], flexMin?: number) {
  const fixed = widths.reduce((n, w) => n + w, 0);
  return { width: `max(${fixed + (flexMin ?? 0)}px, 100cqw)` };
}
