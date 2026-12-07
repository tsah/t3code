import { create } from "zustand";

/** Fork-only: whether the lineage view is open. */
export const useLineageViewStore = create<{
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function toggleLineageView(): void {
  const { open, setOpen } = useLineageViewStore.getState();
  setOpen(!open);
}
