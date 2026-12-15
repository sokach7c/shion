import { useEffect, useEffectEvent, useState } from 'react';
import { useRetained } from '@/hooks/use-dialog-content';
import { isEditableTarget } from '@/utils/dom';

/**
 * Detail panel state for a management table: remembers the open row by id (so it
 * follows data refreshes) and, while open, J / K or ↓ / ↑ step through `rows`
 * in display order and Esc closes. Pause the table's own hotkeys while it's open.
 */
export function useDetailPanel<T>(rows: readonly T[], rowId: (row: T) => string, allRows?: readonly T[]) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const index = selectedId === null ? -1 : rows.findIndex((row) => rowId(row) === selectedId);
  const matched = index >= 0 && selectedId !== null ? { id: selectedId, row: rows[index] } : null;
  const kept = useRetained(matched);
  // A row hidden by search or a collapsed group stays open with its last data.
  const existing = allRows?.find((row) => rowId(row) === selectedId);
  if (selectedId !== null && allRows && !existing) setSelectedId(null);
  const selected = allRows
    ? (existing ?? null)
    : matched
      ? matched.row
      : kept && kept.id === selectedId
        ? kept.row
        : null;
  const isOpen = selected !== null;
  const open = (id: string) => setSelectedId(id);
  const close = () => setSelectedId(null);
  const move = (delta: number) => {
    if (!rows.length) return;
    const next = index < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, index + delta));
    setSelectedId(rowId(rows[next]));
  };
  const onMove = useEffectEvent(move);
  useEffect(() => {
    if (!isOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      // Dialogs and menus opened from the panel own the keyboard.
      if (document.querySelector('[role="dialog"][data-open], [role="alertdialog"], [role="menu"]')) return;
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        onMove(1);
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        onMove(-1);
      } else if (event.key === 'Escape') setSelectedId(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);
  return {
    selectedId: selected ? selectedId : null,
    selected,
    index,
    total: rows.length,
    open,
    close,
    move,
  };
}
