import { lazy, Suspense, useEffect } from "react";

import { registerCommands } from "../../shortcuts/dispatcher";
import { toggleLineageView, useLineageViewStore } from "./lineageViewStore";

const LineageView = lazy(() =>
  import("./LineageView").then((module) => ({ default: module.LineageView })),
);

/** Fork-only: owns the `lineage.toggle` shortcut and mounts the view while it is open. */
export function LineageViewHost() {
  const open = useLineageViewStore((store) => store.open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shortcut with the app keydown dispatcher while mounted
  useEffect(
    () =>
      registerCommands({
        "lineage.toggle": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleLineageView();
        },
      }),
    [],
  );
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LineageView />
    </Suspense>
  );
}
