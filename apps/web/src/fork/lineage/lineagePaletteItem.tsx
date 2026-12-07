import type { useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";

import {
  type CommandPaletteActionItem,
  ITEM_ICON_CLASS,
} from "../../components/CommandPalette.logic";
import { useLineageViewStore } from "./lineageViewStore";

/** Fork-only: the command palette entry that opens the lineage view. */
export function lineagePaletteItem(gt: ReturnType<typeof useGT>): CommandPaletteActionItem {
  return {
    kind: "action",
    value: "action:fork-lineage",
    searchTerms: ["lineage", "tree", "threads", "subagents", "launched", "fork", "successor"],
    title: gt`Open thread lineage`,
    icon: <NetworkIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "lineage.toggle",
    run: async () => {
      useLineageViewStore.getState().setOpen(true);
    },
  };
}
