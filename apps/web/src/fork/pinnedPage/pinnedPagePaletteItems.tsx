import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { PinIcon, PinOffIcon, PanelTopIcon } from "lucide-react";

import {
  type CommandPaletteActionItem,
  ITEM_ICON_CLASS,
} from "../../components/CommandPalette.logic";
import { toastManager } from "../../components/ui/toast";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadPreviewState } from "../../previewStateStore";
import { rightPanelHostRef } from "../../rightPanelStore";
import { serverEnvironment } from "../../state/server";
import {
  activeBrowserUrl,
  PINNED_PAGE_STORAGE_KEY,
  PinnedPageUrl,
  resolvePinnedPageUrl,
  setPinnedPageUrl,
} from "./pinnedPage";
import { usePinnedPageOpener } from "./PinnedPageShortcutHost";

// No thread on screen reads no environment's default.
const environmentDefaultAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    environmentId === null
      ? undefined
      : get(serverEnvironment.settingsValueAtom(environmentId))?.forkPinnedPageUrl,
  ),
);

/** Fork-only: open, pin and unpin the pinned page from the command palette. */
export function usePinnedPagePaletteItems(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const open = usePinnedPageOpener();
  const [localUrl] = useLocalStorage(PINNED_PAGE_STORAGE_KEY, null, PinnedPageUrl);
  const environmentDefault = useAtomValue(environmentDefaultAtom(threadRef?.environmentId ?? null));
  const pinnedUrl = resolvePinnedPageUrl(localUrl, environmentDefault);
  // Subscribes to the thread's tabs so the pin action follows the page on show.
  useThreadPreviewState(threadRef === null ? null : rightPanelHostRef(threadRef));
  const browserUrl = threadRef === null ? null : activeBrowserUrl(threadRef);
  const searchTerms = ["pinned", "pin", "page", "browser", "bookmark", "status", "progress"];

  const items: CommandPaletteActionItem[] = [];
  if (pinnedUrl !== null) {
    items.push({
      kind: "action",
      value: "action:fork-pinned-page-open",
      searchTerms,
      title: gt`Open pinned page`,
      description: pinnedUrl,
      icon: <PanelTopIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pinnedPage.open",
      run: async () => open(threadRef),
    });
  }
  if (browserUrl !== null && browserUrl !== pinnedUrl) {
    items.push({
      kind: "action",
      value: "action:fork-pinned-page-pin",
      searchTerms,
      title: gt`Pin this browser page`,
      description: browserUrl,
      icon: <PinIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        setPinnedPageUrl(browserUrl);
        toastManager.add({ type: "success", title: gt`Page pinned`, description: browserUrl });
      },
    });
  }
  if (pinnedUrl !== null) {
    items.push({
      kind: "action",
      value: "action:fork-pinned-page-unpin",
      searchTerms,
      title: gt`Unpin page`,
      description: pinnedUrl,
      icon: <PinOffIcon className={ITEM_ICON_CLASS} />,
      run: async () => setPinnedPageUrl(null),
    });
  }
  return items;
}
