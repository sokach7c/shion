import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

interface LayoutState {
  palette: { open: boolean; query?: string };
  navOpen: boolean;
  /** Incremented to ask the layout's client-create host to open the「接入服务器」dialog. */
  clientCreate: number;
  requestClientCreate: () => void;
  openPalette: (initialQuery?: string) => void;
  closePalette: () => void;
  togglePalette: () => void;
  openNav: () => void;
  closeNav: () => void;
  reset: () => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  palette: { open: false },
  navOpen: false,
  clientCreate: 0,
  requestClientCreate: () => set((state) => ({ clientCreate: state.clientCreate + 1 })),
  openPalette: (query) => set({ palette: { open: true, query } }),
  closePalette: () => set((state) => ({ palette: { ...state.palette, open: false } })),
  togglePalette: () => set((state) => ({ palette: { open: !state.palette.open } })),
  openNav: () => set({ navOpen: true }),
  closeNav: () => set({ navOpen: false }),
  reset: () => set({ palette: { open: false }, navOpen: false, clientCreate: 0 }),
}));

export function useLayoutActions() {
  return useLayoutStore(
    useShallow((state) => ({
      openPalette: state.openPalette,
      openNav: state.openNav,
      requestClientCreate: state.requestClientCreate,
    })),
  );
}
