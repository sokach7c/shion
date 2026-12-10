import { useEffect, useState } from 'react';
export interface ColumnSpec<Id extends string = string> {
  id: Id;
  label: string;
  /** Pinned columns always come first, in declaration order, and cannot be hidden or moved. */
  locked?: boolean;
  /** Starts hidden; "Reset" hides it again. */
  hidden?: boolean;
}
interface StoredSettings {
  order: string[];
  hidden: string[];
}
export interface ColumnSettings<Id extends string = string> {
  /** Columns to render, pinned ones first. */
  visible: ColumnSpec<Id>[];
  /** Pinned columns, in declaration order. */
  locked: ColumnSpec<Id>[];
  /** Movable columns in their current order, hidden ones included. */
  movable: ColumnSpec<Id>[];
  isHidden: (id: Id) => boolean;
  hiddenCount: number;
  /** Settings match the defaults. */
  isDefault: boolean;
  toggle: (id: Id) => void;
  /** Moves a column one slot up (-1) or down (1). */
  move: (id: Id, delta: 1 | -1) => void;
  /** Drops `activeId` onto the slot of `overId`. */
  reorder: (activeId: Id, overId: Id) => void;
  showAll: () => void;
  reset: () => void;
}
function readStored(key: string): StoredSettings | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    if (!Array.isArray(parsed.order) || !Array.isArray(parsed.hidden)) return null;
    return {
      order: parsed.order.map(String),
      hidden: parsed.hidden.map(String),
    };
  } catch {
    return null;
  }
}

/**
 * Column order and visibility for a table, remembered per browser under
 * `storageKey`. Columns added or removed in code are reconciled on load.
 */
export function useColumnSettings<Id extends string>(
  storageKey: string,
  columns: readonly ColumnSpec<Id>[],
): ColumnSettings<Id> {
  const byId = new Map(columns.map((c) => [c.id as string, c]));
  const defaultOrder = columns.filter((c) => !c.locked).map((c) => c.id as string);
  const defaultHidden = columns.filter((c) => !c.locked && c.hidden).map((c) => c.id as string);
  const [state, setState] = useState<StoredSettings>(() => {
    const stored = readStored(storageKey);
    if (!stored)
      return {
        order: defaultOrder,
        hidden: defaultHidden,
      };
    const known = stored.order.filter((id) => defaultOrder.includes(id));
    const added = defaultOrder.filter((id) => !known.includes(id));
    const hidden = stored.hidden.filter((id) => defaultOrder.includes(id));
    // Columns new since the settings were saved start in their default state.
    return {
      order: [...known, ...added],
      hidden: [...hidden, ...added.filter((id) => defaultHidden.includes(id))],
    };
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      /* Storage can be unavailable (private mode, blocked); settings then last for the session. */
    }
  }, [storageKey, state]);
  const locked = columns.filter((c) => c.locked);
  const movable = state.order.map((id) => byId.get(id)).filter((c): c is ColumnSpec<Id> => Boolean(c));
  const hidden = new Set(state.hidden);
  const visible = [...locked, ...movable.filter((c) => !hidden.has(c.id))];
  const isDefault =
    state.hidden.length === defaultHidden.length &&
    defaultHidden.every((id) => state.hidden.includes(id)) &&
    state.order.every((id, i) => id === defaultOrder[i]);
  const toggle = (id: Id) =>
    setState((s) => ({
      ...s,
      hidden: s.hidden.includes(id) ? s.hidden.filter((x) => x !== id) : [...s.hidden, id],
    }));
  const move = (id: Id, delta: 1 | -1) =>
    setState((s) => {
      const target = s.order[s.order.indexOf(id) + delta];
      return target
        ? {
            ...s,
            order: moveId(s.order, id, target),
          }
        : s;
    });
  const reorder = (activeId: Id, overId: Id) =>
    setState((s) => ({
      ...s,
      order: moveId(s.order, activeId, overId),
    }));
  const showAll = () =>
    setState((s) => ({
      ...s,
      hidden: [],
    }));
  const reset = () =>
    setState({
      order: defaultOrder,
      hidden: defaultHidden,
    });
  return {
    visible,
    locked,
    movable,
    isHidden: (id: Id) => hidden.has(id),
    hiddenCount: state.hidden.length,
    isDefault,
    toggle,
    move,
    reorder,
    showAll,
    reset,
  };
}

/**
 * Moves `activeId` to the slot of `overId`. Moving down lands after the
 * target, moving up lands before it, matching drag-and-drop expectations.
 */
function moveId(order: readonly string[], activeId: string, overId: string): string[] {
  const from = order.indexOf(activeId);
  const to = order.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, activeId);
  return next;
}
