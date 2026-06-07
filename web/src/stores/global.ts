import { create } from 'zustand';

interface GlobalState {
  collapsed: boolean;
  toggleCollapsed: () => void;
  currentNamespace: string;
  setNamespace: (ns: string) => void;
}

export const useGlobalStore = create<GlobalState>((set) => ({
  collapsed: false,
  toggleCollapsed: () => set((s) => ({ collapsed: !s.collapsed })),
  currentNamespace: '',
  setNamespace: (ns) => set({ currentNamespace: ns }),
}));
