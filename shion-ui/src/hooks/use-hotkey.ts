import { useEffect, useLayoutEffect, useRef } from 'react';
import { isEditableTarget } from '@/utils/dom';

export interface HotkeyOptions {
  /** Fire even when focus is inside an input. */
  allowInInputs?: boolean;
  enabled?: boolean;
}

/**
 * Global keyboard shortcut. `combo` is e.g. "k", "meta+k", "shift+?".
 * Plain-letter combos are ignored while typing in a field unless `allowInInputs`.
 */
export function useHotkey(combo: string, handler: (e: KeyboardEvent) => void, options: HotkeyOptions = {}) {
  const saved = useRef(handler);
  useLayoutEffect(() => {
    saved.current = handler;
  });
  const { allowInInputs = false, enabled = true } = options;
  useEffect(() => {
    if (!enabled) return;
    const parts = combo.toLowerCase().split('+');
    const key = parts[parts.length - 1];
    const wantMeta = parts.includes('meta') || parts.includes('mod');
    const wantShift = parts.includes('shift');
    const wantAlt = parts.includes('alt');
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const metaDown = e.metaKey || e.ctrlKey;
      if (wantMeta !== metaDown) return;
      if (wantShift !== e.shiftKey) return;
      if (wantAlt !== e.altKey) return;
      if (e.key.toLowerCase() !== key) return;
      if (!allowInInputs && !wantMeta && isEditableTarget(e.target)) return;
      saved.current(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [combo, allowInInputs, enabled]);
}
