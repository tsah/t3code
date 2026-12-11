import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import type { LineageSource } from "./lineageTree";

/**
 * Fork-only: whether the lineage view is open, and what it builds the tree from. The source is
 * kept per device; `G` in the view switches it.
 */
export const useLineageViewStore = create<{
  readonly open: boolean;
  readonly source: LineageSource;
  readonly setOpen: (open: boolean) => void;
  readonly toggleSource: () => void;
}>()(
  persist(
    (set) => ({
      open: false,
      source: "groups",
      setOpen: (open) => set({ open }),
      toggleSource: () =>
        set((state) => ({ source: state.source === "groups" ? "links" : "groups" })),
    }),
    {
      name: "t3code:fork-lineage-view:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ source }) => ({ source }),
      merge: (persisted, current) => ({
        ...current,
        source: (persisted as { source?: unknown } | null)?.source === "links" ? "links" : "groups",
      }),
    },
  ),
);

export function toggleLineageView(): void {
  const { open, setOpen } = useLineageViewStore.getState();
  setOpen(!open);
}
