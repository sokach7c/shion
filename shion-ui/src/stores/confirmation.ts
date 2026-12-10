import type { ReactNode } from 'react';
import { create } from 'zustand';

export type ConfirmationVariant = 'default' | 'warning' | 'destructive';
export type ConfirmOptions = {
  title: ReactNode;
  description?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: ConfirmationVariant;
};

type Request = ConfirmOptions & { id: number; resolve: (ok: boolean) => void };
type ConfirmationState = {
  active: Request | null;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  settle: (id: number, ok: boolean) => void;
};

let nextId = 1;

/** One confirmation at a time: a new request cancels (resolves `false`) the one still open. */
export const useConfirmationStore = create<ConfirmationState>((set, get) => ({
  active: null,
  confirm: (options) =>
    new Promise((resolve) => {
      get().active?.resolve(false);
      set({ active: { ...options, id: nextId++, resolve } });
    }),
  settle: (id, ok) => {
    const { active } = get();
    if (!active || active.id !== id) return;
    set({ active: null });
    active.resolve(ok);
  },
}));

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return useConfirmationStore.getState().confirm(options);
}
