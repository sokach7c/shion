import { useRef, useState } from 'react';
export interface RowSelection {
  /** Selected ids, in the order of `visibleIds`. */
  selectedIds: string[];
  count: number;
  /** At least one row is selected. */
  active: boolean;
  allSelected: boolean;
  someSelected: boolean;
  isSelected: (id: string) => boolean;
  /** Flip one row. With `range`, select everything between the last toggled row and this one. */
  toggle: (
    id: string,
    options?: {
      range?: boolean;
    },
  ) => void;
  toggleAll: () => void;
  selectAll: () => void;
  deselect: (ids: string[]) => void;
  clear: () => void;
}

/**
 * Multi-select state for a list of rows. Rows that leave `visibleIds`
 * (filtered out, removed) are dropped from the selection.
 */
export function useRowSelection(visibleIds: readonly string[]): RowSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const visible = new Set(visibleIds);
  if ([...selected].some((id) => !visible.has(id))) {
    setSelected(new Set([...selected].filter((id) => visible.has(id))));
  }
  const selectedIds = visibleIds.filter((id) => selected.has(id));
  const count = selectedIds.length;
  const allSelected = visibleIds.length > 0 && count === visibleIds.length;
  const isSelected = (id: string) => selected.has(id);
  const toggle = (
    id: string,
    options?: {
      range?: boolean;
    },
  ) => {
    const anchor = anchorRef.current;
    if (options?.range && anchor && anchor !== id) {
      const from = visibleIds.indexOf(anchor);
      const to = visibleIds.indexOf(id);
      if (from !== -1 && to !== -1) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelected((prev) => new Set([...prev, ...visibleIds.slice(start, end + 1)]));
        anchorRef.current = id;
        return;
      }
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchorRef.current = id;
  };
  const selectAll = () => setSelected(new Set(visibleIds));
  const clear = () => {
    setSelected(new Set());
    anchorRef.current = null;
  };
  const toggleAll = () => (allSelected ? clear() : selectAll());
  return {
    selectedIds,
    count,
    active: count > 0,
    allSelected,
    someSelected: count > 0 && !allSelected,
    isSelected,
    toggle,
    toggleAll,
    selectAll,
    deselect: (ids) =>
      setSelected((previous) => {
        const next = new Set(previous);
        for (const id of ids) next.delete(id);
        return next;
      }),
    clear,
  };
}
