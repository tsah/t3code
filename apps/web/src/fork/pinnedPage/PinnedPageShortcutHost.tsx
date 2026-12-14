import { AuthPreviewOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { toastManager } from "../../components/ui/toast";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { openPinnedPage, readPinnedPageUrl } from "./pinnedPage";

/** Opens the pinned page in `threadRef`'s browser, or says why it cannot. */
export function usePinnedPageOpener(): (threadRef: ScopedThreadRef | null) => void {
  const gt = useGT();
  return (threadRef) => {
    const url = readPinnedPageUrl(threadRef?.environmentId ?? null);
    if (url === null) {
      toastManager.add({
        type: "info",
        title: gt`No pinned page`,
        description: gt`Open the page in a thread's browser, then choose Pin this browser page in the command palette.`,
      });
      return;
    }
    if (threadRef === null) {
      toastManager.add({ type: "info", title: gt`Open a thread to show the pinned page` });
      return;
    }
    if (
      !isPreviewAvailableFor(threadRef.environmentId) ||
      !readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope)
    ) {
      toastManager.add({ type: "info", title: gt`The browser is not available in this thread` });
      return;
    }
    void openPinnedPage({
      threadRef,
      url,
      openPreview: (value) =>
        runAtomCommand(appAtomRegistry, previewEnvironment.open, value, {
          label: "Open pinned page",
        }),
    });
  };
}

/** Fork-only: `pinnedPage.open` shows the pinned page in the open thread's browser. */
export function PinnedPageShortcutHost() {
  const router = useRouter();
  const open = usePinnedPageOpener();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shortcut with the app keydown dispatcher while mounted
  useEffect(
    () =>
      registerCommands({
        "pinnedPage.open": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
          open(target?.kind === "server" ? target.threadRef : null);
        },
      }),
    [router, open],
  );
  return null;
}
