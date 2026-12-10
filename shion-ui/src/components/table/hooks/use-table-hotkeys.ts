import type { RefObject } from 'react';
import { useHotkey } from '@/hooks/use-hotkey';
import { isEditableTarget } from '@/utils/dom';
import type { RowSelection } from './use-row-selection';

interface Options<T> {
  /** Rows in display order (expanded groups only). */
  rows: readonly T[];
  rowId: (row: T) => string;
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  /** Enter on the active row. */
  onOpen?: (row: T) => void;
  /** Omit for tables without multi-select: X and ⌘A are then left alone. */
  selection?: RowSelection;
  searchRef?: RefObject<HTMLInputElement | null>;
  /** Pause while a dialog owns the keyboard. */
  enabled?: boolean;
}

/**
 * Table keyboard model shared by management pages: J/K or ↑/↓ move, ↵ opens,
 * X selects, ⌘A selects all, / searches, Esc clears selection then the cursor.
 */
export function useTableHotkeys<T>({
  rows,
  rowId,
  activeId,
  setActiveId,
  onOpen,
  selection,
  searchRef,
  enabled = true,
}: Options<T>) {
  const move = (delta: 1 | -1) => {
    if (!rows.length) return;
    const base = rows.findIndex((r) => rowId(r) === activeId);
    const next =
      base === -1 ? (delta === 1 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, base + delta));
    setActiveId(rowId(rows[next]));
  };
  const keys = {
    enabled,
  };
  useHotkey('j', () => move(1), keys);
  useHotkey('k', () => move(-1), keys);
  useHotkey(
    'arrowdown',
    (e) => {
      e.preventDefault();
      move(1);
    },
    keys,
  );
  useHotkey(
    'arrowup',
    (e) => {
      e.preventDefault();
      move(-1);
    },
    keys,
  );
  useHotkey(
    'enter',
    (e) => {
      // Enter on a focused control keeps its own meaning.
      if ((e.target as Element | null)?.closest?.('button, a, input, [role="menuitem"], [role="tab"]')) return;
      const row = rows.find((r) => rowId(r) === activeId);
      if (!row || !onOpen) return;
      e.preventDefault();
      onOpen(row);
    },
    keys,
  );
  useHotkey(
    'escape',
    () => {
      if (selection?.active) selection.clear();
      else if (activeId) setActiveId(null);
    },
    {
      allowInInputs: true,
      enabled,
    },
  );
  useHotkey(
    'x',
    (e) => {
      if (!activeId || !selection) return;
      e.preventDefault();
      selection.toggle(activeId);
    },
    keys,
  );
  useHotkey(
    'mod+a',
    (e) => {
      if (isEditableTarget(e.target) || !rows.length || !selection) return;
      e.preventDefault();
      selection.selectAll();
    },
    keys,
  );
  useHotkey(
    '/',
    (e) => {
      if (!searchRef?.current) return;
      e.preventDefault();
      searchRef.current.focus();
    },
    keys,
  );
}
